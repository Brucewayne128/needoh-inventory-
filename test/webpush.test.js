import test from 'node:test';
import assert from 'node:assert/strict';
import { createPublicKey, verify } from 'node:crypto';
import { allowedEndpoint, b64, unb64, encrypt, newVapid, vapidHeader } from '../src/webpush.js';

test('encryption matches the example in RFC 8291', async () => {
  const pub = 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8';
  const raw = unb64(pub);
  const jwk = { kty: 'EC', crv: 'P-256', x: b64(raw.slice(1, 33)), y: b64(raw.slice(33)) };
  const ec = { name: 'ECDH', namedCurve: 'P-256' };
  const pair = {
    publicKey: await crypto.subtle.importKey('jwk', jwk, ec, true, []),
    privateKey: await crypto.subtle.importKey('jwk', { ...jwk, d: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw' }, ec, true, ['deriveBits']),
  };
  const out = await encrypt('When I grow up, I want to be a watermelon',
    'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', 'BTBZMqHH6r4Tts7J_aSIgg',
    { pair, salt: unb64('DGv6ra1nlYgDCS1FRnbzlw') });
  assert.equal(b64(out), 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
});

test('the signature checks out', async () => {
  const vapid = await newVapid();
  const header = await vapidHeader(vapid, 'https://web.push.apple.com/abc', 'https://example.com');
  const [, head, body, sig, k] = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(header);
  assert.equal(k, vapid.pub);
  assert.equal(JSON.parse(Buffer.from(body, 'base64url')).aud, 'https://web.push.apple.com');
  const key = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: vapid.jwk.x, y: vapid.jwk.y }, format: 'jwk' });
  assert.ok(verify('sha256', Buffer.from(`${head}.${body}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url')));
});

test('only real push services are called', () => {
  assert.ok(allowedEndpoint('https://web.push.apple.com/QK1'));
  assert.ok(allowedEndpoint('https://fcm.googleapis.com/fcm/send/x'));
  for (const bad of ['http://web.push.apple.com/x', 'https://localhost/x', 'https://evil.com/web.push.apple.com', 'https://web.push.apple.com.evil.com/', 'https://u@web.push.apple.com/', 'https://web.push.apple.com:444/', 'x']) assert.ok(!allowedEndpoint(bad), bad);
});
