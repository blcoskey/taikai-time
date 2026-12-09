// Google sign-in without any Google script on the page:
//   /auth/login sends the browser to Google (OpenID Connect, response_type=id_token, form_post).
//   Google posts the signed ID token back to /auth/callback. The Worker checks its signature
//   against Google's public keys, the audience (our client ID), issuer, expiry and the nonce,
//   then sets its own signed session cookie. Roles always come from D1 on each request, so
//   removing someone takes effect at once.

const GOOGLE_AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_CERTS = 'https://www.googleapis.com/oauth2/v3/certs';
const ISSUERS = ['accounts.google.com', 'https://accounts.google.com'];
const SESSION_HOURS = 12;
export const SESSION_COOKIE = 'ke_session';
const NONCE_COOKIE = 'ke_nonce';

const enc = new TextEncoder();

export function b64url(bytes) {
  let s = '';
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function unb64url(s) {
  s = String(s).replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
const json64 = (s) => JSON.parse(new TextDecoder().decode(unb64url(s)));

export function randomToken(n = 24) {
  return b64url(crypto.getRandomValues(new Uint8Array(n)));
}

export function cookies(request) {
  const out = {};
  for (const part of (request.headers.get('Cookie') || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

function safeEqual(a, b) {
  a = String(a); b = String(b);
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

async function hmac(secret, data) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64url(await crypto.subtle.sign('HMAC', key, enc.encode(data)));
}

// ---------- Google's signing keys (cached for an hour in this isolate) ----------
let certCache = { at: 0, keys: null };
async function googleKeys(fetcher) {
  if (certCache.keys && Date.now() - certCache.at < 3600e3) return certCache.keys;
  const res = await fetcher(GOOGLE_CERTS);
  if (!res.ok) throw new Error('Could not fetch Google keys');
  const { keys } = await res.json();
  certCache = { at: Date.now(), keys };
  return keys;
}
export function resetKeyCache() { certCache = { at: 0, keys: null }; }

// Checks a Google ID token. Returns its claims, or throws.
export async function verifyGoogleIdToken(token, { clientId, nonce, fetcher = fetch, now = Date.now() }) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) throw new Error('Malformed token');
  const header = json64(parts[0]);
  const claims = json64(parts[1]);
  if (header.alg !== 'RS256') throw new Error('Unexpected algorithm');
  const jwk = (await googleKeys(fetcher)).find((k) => k.kid === header.kid);
  if (!jwk) throw new Error('Unknown signing key');
  const key = await crypto.subtle.importKey('jwk', { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: 'RS256', ext: true },
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, unb64url(parts[2]), enc.encode(parts[0] + '.' + parts[1]));
  if (!ok) throw new Error('Bad signature');
  const sec = Math.floor(now / 1000);
  if (!ISSUERS.includes(claims.iss)) throw new Error('Wrong issuer');
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!clientId || !aud.includes(clientId)) throw new Error('Wrong audience');
  if (!(claims.exp > sec - 60)) throw new Error('Token expired');
  if (claims.iat && claims.iat > sec + 300) throw new Error('Token from the future');
  if (!nonce || !safeEqual(claims.nonce || '', nonce)) throw new Error('Nonce mismatch');
  if (!claims.email || claims.email_verified === false || claims.email_verified === 'false') throw new Error('Email not verified');
  return claims;
}

// ---------- Session cookie: base64url(JSON).hmac ----------
export async function makeSession(secret, email, name, now = Date.now()) {
  const body = b64url(enc.encode(JSON.stringify({ email: email.toLowerCase(), name: name || '', exp: now + SESSION_HOURS * 3600e3 })));
  return body + '.' + (await hmac(secret, body));
}
export async function readSession(secret, value, now = Date.now()) {
  if (!secret || !value) return null;
  const [body, sig] = String(value).split('.');
  if (!body || !sig || !safeEqual(sig, await hmac(secret, body))) return null;
  try {
    const s = json64(body);
    return s.exp > now && s.email ? s : null;
  } catch { return null; }
}
export function sessionCookie(value, maxAge = SESSION_HOURS * 3600) {
  return `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}

// ---------- Login round trip ----------
export function loginRedirect(url, env) {
  const nonce = randomToken();
  const state = randomToken();
  let next = url.searchParams.get('next') || '/admin';
  if (!/^\/[A-Za-z0-9/_\-]*$/.test(next)) next = '/admin';
  const q = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID || '',
    redirect_uri: url.origin + '/auth/callback',
    response_type: 'id_token',
    response_mode: 'form_post',
    scope: 'openid email profile',
    nonce, state,
    prompt: 'select_account',
  });
  // Google posts back from its own site, so this cookie must be SameSite=None to come along.
  const cookie = `${NONCE_COOKIE}=${nonce}.${state}.${b64url(enc.encode(next))}; Path=/auth; HttpOnly; Secure; SameSite=None; Max-Age=600`;
  return new Response(null, { status: 302, headers: { Location: GOOGLE_AUTH + '?' + q, 'Set-Cookie': cookie } });
}

// Returns { claims, next } or throws.
export async function finishLogin(request, env, fetcher = fetch) {
  const form = await request.formData();
  const raw = cookies(request)[NONCE_COOKIE] || '';
  const [nonce, state, nextB64] = raw.split('.');
  if (!nonce || !state || !safeEqual(form.get('state') || '', state)) throw new Error('Sign-in expired, try again');
  const claims = await verifyGoogleIdToken(form.get('credential') || form.get('id_token'), { clientId: env.GOOGLE_CLIENT_ID, nonce, fetcher });
  let next = '/admin';
  try { next = new TextDecoder().decode(unb64url(nextB64)); } catch { /* default */ }
  if (!/^\/[A-Za-z0-9/_\-]*$/.test(next)) next = '/admin';
  return { claims, next };
}
export const clearNonceCookie = `${NONCE_COOKIE}=; Path=/auth; HttpOnly; Secure; SameSite=None; Max-Age=0`;
