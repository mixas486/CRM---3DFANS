import type { Request, Response, NextFunction } from 'express';
import { timingSafeEqual } from 'node:crypto';
import { adminAuth, adminDb } from './firebase-admin';

// Super admins: always allowed. Comma-separated in ADMIN_EMAILS; keep in sync with firestore.rules and AuthContext.
const superAdminEmails = new Set(
  (process.env.ADMIN_EMAILS || 'michelskapp@gmail.com')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean),
);

// Other users are granted on the Permissions page: system/users/allowed/{email} = { role: 'admin' | 'viewer' }.
// Cached briefly so each API call doesn't cost a Firestore read; revocations apply within a minute.
const ALLOW_CACHE_MS = 60_000;
const allowCache = new Map<string, { allowed: boolean; at: number }>();

async function isAllowedEmail(email: string): Promise<boolean> {
  if (superAdminEmails.has(email)) return true;
  const hit = allowCache.get(email);
  if (hit && Date.now() - hit.at < ALLOW_CACHE_MS) return hit.allowed;
  const snap = await adminDb.collection('system').doc('users').collection('allowed').doc(email).get();
  allowCache.set(email, { allowed: snap.exists, at: Date.now() });
  return snap.exists;
}

// Paths under /api that must stay reachable without a user session.
// Webhook paths are guarded separately by requireWebhookSecret.
const PUBLIC_API_PATHS: RegExp[] = [
  /^\/health$/,
  /^\/track\/[^/]+$/, // tracking links clicked by leads
  /^\/webhook\/evolution$/,
  /^\/evolution\/webhook$/,
];

const bearerToken = (req: Request): string | null => {
  const header = req.headers.authorization;
  if (header?.startsWith('Bearer ')) return header.slice(7);
  // <img>/<audio> tags can't send headers; allow the token as a query param on GETs only.
  if (req.method === 'GET' && typeof req.query.access_token === 'string') return req.query.access_token;
  return null;
};

/** Mounted on /api: every route needs a signed-in, allow-listed Firebase user unless listed as public. */
export async function requireApiAuth(req: Request, res: Response, next: NextFunction) {
  if (PUBLIC_API_PATHS.some((re) => re.test(req.path))) return next();

  const token = bearerToken(req);
  if (!token) return res.status(401).json({ error: 'Não autenticado' });

  try {
    const decoded = await adminAuth.verifyIdToken(token);
    const email = decoded.email?.toLowerCase();
    if (!email || !decoded.email_verified || !(await isAllowedEmail(email))) {
      return res.status(403).json({ error: 'Acesso negado' });
    }
    (req as any).user = decoded;
    return next();
  } catch {
    return res.status(401).json({ error: 'Sessão inválida ou expirada' });
  }
}

const safeEqual = (a: string, b: string): boolean => {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
};

let warnedNoSecret = false;

/**
 * Evolution webhook guard. The secret travels in the webhook URL (?token=...), which
 * /api/evolution/set-webhook writes into Evolution. Until WEBHOOK_SECRET is configured the
 * webhook stays open (with a warning) so production keeps receiving messages during rollout.
 */
export function requireWebhookSecret(req: Request, res: Response, next: NextFunction) {
  const secret = process.env.WEBHOOK_SECRET;
  if (!secret) {
    if (!warnedNoSecret) {
      console.warn('[SECURITY] WEBHOOK_SECRET not set — Evolution webhook is accepting unauthenticated requests.');
      warnedNoSecret = true;
    }
    return next();
  }

  const provided =
    (typeof req.query.token === 'string' && req.query.token) ||
    (typeof req.headers['x-webhook-token'] === 'string' && req.headers['x-webhook-token']) ||
    '';

  if (!provided || !safeEqual(provided, secret)) {
    console.warn('[SECURITY] Webhook rejected: missing or invalid token', { ip: req.ip, path: req.path });
    return res.status(401).send('Unauthorized');
  }
  return next();
}

/** Webhook URL to register in Evolution, carrying the secret when one is configured. */
export const webhookUrlFor = (baseUrl: string): string => {
  const secret = process.env.WEBHOOK_SECRET;
  const url = `${baseUrl}/api/webhook/evolution`;
  return secret ? `${url}?token=${encodeURIComponent(secret)}` : url;
};
