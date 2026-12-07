import admin from 'firebase-admin';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { getAuth } from 'firebase-admin/auth';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const require = createRequire(import.meta.url);

let app: admin.app.App;

// Locate credentials relative to this file — avoids env var / dotenv load-order issues
// (firebase-admin.ts is imported as a transitive dep before dotenv/config runs in server.ts).
// Without the key file, falls back to Application Default Credentials (gcloud auth / Cloud Run).
const KEY_PATH = path.join(__dirname, '..', '..', 'credentials', 'firebase-key.json');
const credentialExists = fs.existsSync(KEY_PATH);

if (!admin.apps.length) {
  const credential = credentialExists
    ? admin.credential.cert(KEY_PATH)
    : admin.credential.applicationDefault();

  app = admin.initializeApp({
    credential,
    // Explicit so local runs don't depend on the environment advertising a project.
    projectId: 'dfans-site',
    storageBucket: 'dfans-site.firebasestorage.app',
  });
} else {
  app = admin.apps[0]!;
}

// Use @google-cloud/firestore directly with credentials object (parsed JSON) so that
// google-gax's GoogleAuth receives jsonContent and skips applicationDefault() entirely.
// ignoreUndefinedProperties mirrors the old client-SDK behaviour: `undefined` fields are dropped, not rejected.
function createAdminDb(): Firestore {
  if (credentialExists) {
    const { Firestore } = require('@google-cloud/firestore');
    const serviceAccount = JSON.parse(fs.readFileSync(KEY_PATH, 'utf-8'));
    return new Firestore({
      projectId: 'dfans-site',
      databaseId: 'crm-3dfans',
      credentials: serviceAccount,
      ignoreUndefinedProperties: true,
    });
  }
  const db = getFirestore(app, 'crm-3dfans');
  db.settings({ ignoreUndefinedProperties: true });
  return db;
}

export const adminDb = createAdminDb();
export const adminStorage = getStorage(app);
export const bucket = adminStorage.bucket();
export const adminAuth = getAuth(app);

console.log(`[Firebase Admin] Initialized with database crm-3dfans (${credentialExists ? 'service account key' : 'application default credentials'})`);
