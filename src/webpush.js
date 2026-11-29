// Sends phone notifications (Web Push, RFC 8291 + RFC 8292) with nothing but built-in crypto.

const enc = new TextEncoder();
export const b64 = (bytes) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const unb64 = (text) =>
  Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const join = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};

// Only real push services, so a made-up address can't make the server call other sites.
export function allowedEndpoint(text, testOrigin) {
  let url;
  try { url = new URL(text); } catch { return false; }
  if (testOrigin && url.origin === testOrigin) return true; // set only by `npm run dev`
  return url.protocol === 'https:' && !url.port && !url.username && text.length < 1000 &&
    /^(web\.push\.apple\.com|fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|[a-z0-9.-]+\.(push\.apple\.com|notify\.windows\.com))$/.test(url.hostname);
}
export function validKeys(p256dh, auth) {
  try { return unb64(p256dh).length === 65 && unb64(p256dh)[0] === 4 && unb64(auth).length === 16; } catch { return false; }
}

async function hkdf(salt, secret, info, length) {
  const key = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8));
}

/** Encrypt text so only the phone that subscribed can read it. `fixed` is for tests. */
export async function encrypt(text, p256dh, auth, fixed = {}) {
  const phone = unb64(p256dh);
  const ec = { name: 'ECDH', namedCurve: 'P-256' };
  const pair = fixed.pair || await crypto.subtle.generateKey(ec, true, ['deriveBits']);
  const mine = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const theirs = await crypto.subtle.importKey('raw', phone, ec, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: theirs }, pair.privateKey, 256));
  const salt = fixed.salt || crypto.getRandomValues(new Uint8Array(16));
  const ikm = await hkdf(unb64(auth), shared, join(enc.encode('WebPush: info\0'), phone, mine), 32);
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const body = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, join(enc.encode(text), new Uint8Array([2])));
  return join(salt, new Uint8Array([0, 0, 16, 0, mine.length]), mine, new Uint8Array(body));
}

export async function newVapid() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
  return {
    jwk: await crypto.subtle.exportKey('jwk', pair.privateKey),
    pub: b64(await crypto.subtle.exportKey('raw', pair.publicKey)),
  };
}

export async function vapidHeader(vapid, endpoint, subject, now = Date.now()) {
  const part = (o) => b64(enc.encode(JSON.stringify(o)));
  const head = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject })}`;
  const { kty, crv, x, y, d } = vapid.jwk;
  const key = await crypto.subtle.importKey('jwk', { kty, crv, x, y, d }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(head));
  return `vapid t=${head}.${b64(sig)}, k=${vapid.pub}`;
}

/** Returns 'sent', 'refused', or 'gone' when the phone has turned notifications off and should be forgotten. */
export async function push(vapid, subject, sub, message) {
  const res = await fetch(sub.endpoint, {
    method: 'POST',
    redirect: 'manual',
    headers: {
      Authorization: await vapidHeader(vapid, sub.endpoint, subject),
      'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '86400', Urgency: 'high',
    },
    body: await encrypt(JSON.stringify(message), sub.p256dh, sub.auth),
  });
  if (!res.ok) console.warn('push refused', res.status, new URL(sub.endpoint).hostname);
  if (res.ok) return 'sent';
  return res.status === 404 || res.status === 410 ? 'gone' : 'refused';
}
