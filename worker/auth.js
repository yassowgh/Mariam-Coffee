// Password hashing (PBKDF2-SHA256) and session cookies for the staff accounts.

const ITER = 100000; // the Workers runtime limit for PBKDF2
const enc = new TextEncoder();
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export async function hashPassword(password, saltB64) {
  const salt = saltB64 ? unb64(saltB64) : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ITER }, key, 256);
  return `pbkdf2$${ITER}$${b64(salt)}$${b64(bits)}`;
}

export async function verifyPassword(password, stored) {
  if (!stored || !password) return false;
  const [, , salt, want] = stored.split('$');
  const got = (await hashPassword(password, salt)).split('$')[3];
  return safeEqual(got, want);
}

export function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function sha256Hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', enc.encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function newToken() {
  return [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export const COOKIE = 'mc_session';
export const SESSION_DAYS = 30;

export function readCookie(request, name) {
  const raw = request.headers.get('cookie') || '';
  for (const part of raw.split(/;\s*/)) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i) === name) return decodeURIComponent(part.slice(i + 1));
  }
  return null;
}

/** The sign-in cookie. On mariamcoffeeshop.com it is shared with www.mariamcoffeeshop.com (before, opening the other
 *  address looked like being signed out). */
export function sessionCookie(token, maxAgeSec, host = '') {
  const domain = /(^|\.)mariamcoffeeshop\.com$/i.test(host) ? '; Domain=mariamcoffeeshop.com' : '';
  return `${COOKIE}=${token}; Path=/${domain}; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeSec}`;
}
