// ─── Google service account → OAuth access token ─────────────────
// Signs a JWT (RS256) with WebCrypto from the service account key stored in
// the GOOGLE_SA_JSON secret, exchanges it for an access token and keeps the
// token in memory (per isolate) until one minute before it expires.
// No Node library: runs as-is in Cloudflare Pages Functions.

export const GOOGLE_CALENDAR_SCOPE = 'https://www.googleapis.com/auth/calendar';
const DEFAULT_TOKEN_URI = 'https://oauth2.googleapis.com/token';
const EXPIRY_MARGIN_MS = 60 * 1000;

const tokenCache = new Map(); // client_email|scope → { token, expiresAt }
const keyCache = new Map();   // client_email → CryptoKey

export function parseServiceAccount(raw) {
  let sa;
  try { sa = typeof raw === 'string' ? JSON.parse(raw) : raw; }
  catch { throw new Error('GOOGLE_SA_JSON is not valid JSON'); }
  if (!sa || typeof sa.client_email !== 'string' || typeof sa.private_key !== 'string') {
    throw new Error('GOOGLE_SA_JSON lacks client_email or private_key');
  }
  return sa;
}

function base64UrlFromBytes(bytes) {
  let bin = '';
  const arr = new Uint8Array(bytes);
  for (let i = 0; i < arr.length; i++) bin += String.fromCharCode(arr[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlFromString(str) {
  return base64UrlFromBytes(new TextEncoder().encode(str));
}

function pemToDer(pem) {
  const body = String(pem)
    .replace(/-----BEGIN [^-]+-----/, '')
    .replace(/-----END [^-]+-----/, '')
    .replace(/\\n/g, '')
    .replace(/\s+/g, '');
  const bin = atob(body);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

async function importSigningKey(sa) {
  let key = keyCache.get(sa.client_email);
  if (!key) {
    key = await crypto.subtle.importKey(
      'pkcs8', pemToDer(sa.private_key),
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false, ['sign'],
    );
    keyCache.set(sa.client_email, key);
  }
  return key;
}

export async function signServiceAccountJwt(sa, { scope = GOOGLE_CALENDAR_SCOPE, now = Date.now() } = {}) {
  const iat = Math.floor(now / 1000);
  const header = { alg: 'RS256', typ: 'JWT' };
  if (sa.private_key_id) header.kid = sa.private_key_id;
  const claims = {
    iss: sa.client_email,
    scope,
    aud: sa.token_uri || DEFAULT_TOKEN_URI,
    iat,
    exp: iat + 3600,
  };
  const input = base64UrlFromString(JSON.stringify(header)) + '.' + base64UrlFromString(JSON.stringify(claims));
  const key = await importSigningKey(sa);
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(input));
  return input + '.' + base64UrlFromBytes(sig);
}

// Returns a valid access token, from the cache when possible.
export async function getAccessToken(env, { fetchImpl = fetch, now = () => Date.now(), scope = GOOGLE_CALENDAR_SCOPE } = {}) {
  const sa = parseServiceAccount(env.GOOGLE_SA_JSON);
  const cacheKey = sa.client_email + '|' + scope;
  const cached = tokenCache.get(cacheKey);
  if (cached && cached.expiresAt - EXPIRY_MARGIN_MS > now()) return cached.token;

  const assertion = await signServiceAccountJwt(sa, { scope, now: now() });
  const res = await fetchImpl(sa.token_uri || DEFAULT_TOKEN_URI, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=' + encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer')
      + '&assertion=' + encodeURIComponent(assertion),
  });
  if (!res.ok) throw new Error('google_token_http_' + res.status);
  const data = await res.json();
  if (!data || typeof data.access_token !== 'string') throw new Error('google_token_missing');
  const ttlMs = (Number(data.expires_in) || 3600) * 1000;
  tokenCache.set(cacheKey, { token: data.access_token, expiresAt: now() + ttlMs });
  return data.access_token;
}

// Test helper: forget cached tokens and keys.
export function clearGoogleAuthCache() {
  tokenCache.clear();
  keyCache.clear();
}
