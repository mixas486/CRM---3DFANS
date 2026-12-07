// Attaches the signed-in user's Firebase ID token to every call to our own `/api/*` backend.
//
// Installed once from main.tsx. Patching fetch + the default axios instance covers every
// existing call site, so individual pages don't need to know about auth.
import axios from 'axios';
import { onIdTokenChanged } from 'firebase/auth';
import { auth } from './firebase';

// Last token seen, for places that need it synchronously (e.g. <img src> URLs).
// Firebase refreshes the token about hourly and fires onIdTokenChanged each time.
let cachedToken: string | null = null;
onIdTokenChanged(auth, async (user) => {
  cachedToken = user ? await user.getIdToken() : null;
});

const isOwnApi = (url: string): boolean => {
  if (url.startsWith('/api/')) return true;
  try {
    const u = new URL(url, window.location.origin);
    return u.origin === window.location.origin && u.pathname.startsWith('/api/');
  } catch {
    return false;
  }
};

const currentToken = async (): Promise<string | null> =>
  auth.currentUser ? auth.currentUser.getIdToken() : null;

/** Appends the cached token as a query param — only for GET URLs used directly in <img>/<audio>/<video>. */
export const withAccessToken = (url: string): string =>
  cachedToken ? `${url}${url.includes('?') ? '&' : '?'}access_token=${encodeURIComponent(cachedToken)}` : url;

let installed = false;

export function installApiAuth(): void {
  if (installed) return;
  installed = true;

  const nativeFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!isOwnApi(url)) return nativeFetch(input, init);

    const token = await currentToken();
    if (!token) return nativeFetch(input, init);

    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    headers.set('Authorization', `Bearer ${token}`);
    return nativeFetch(input, { ...init, headers });
  };

  axios.interceptors.request.use(async (config) => {
    if (config.url && isOwnApi(config.url) && !config.baseURL) {
      const token = await currentToken();
      if (token) config.headers.set('Authorization', `Bearer ${token}`);
    }
    return config;
  });
}
