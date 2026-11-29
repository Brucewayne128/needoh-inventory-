// Run the dev server first (npm run dev), then: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createDecipheriv, createECDH, hkdfSync, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, netChanges } from '../public/changes.js';
import { makeIndex, search, sortStyles } from '../public/search.js';

const BASE = process.env.BASE || 'http://localhost:8799';
const ABC = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const key = () => [...randomBytes(20)].map((b) => ABC[b % 32]).join('');
const cid = () => randomBytes(8).toString('hex');
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
async function call(path, headers, body) {
  const res = await fetch(BASE + path, { method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
}
const CUBE = 'nice-cube.pink';
async function shop() {
  const k = key();
  const ops = async (...list) => (await call('/api/ops', { 'X-Key': k }, { ops: list })).body.doc;
  const doc = await ops({ t: 'name', name: 'Pat' }, { t: 'mklist', list: 'sale', name: 'For sale' }, { t: 'set', list: 'sale', item: CUBE, qty: 3, price: 500 }, { t: 'share', list: 'sale' });
  const share = doc.lists[2].share;
  const guest = (g) => (path, body) => call(`/api/share/${share}${path}`, { 'X-Guest': g }, body);
  return { k, ops, share, guest };
}

/** A pretend phone: receives pushes and unlocks them. */
async function phone(t) {
  const got = [];
  const ecdh = createECDH('prime256v1');
  const pub = ecdh.generateKeys();
  const auth = randomBytes(16);
  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const salt = body.subarray(0, 16);
      const theirs = body.subarray(21, 86);
      const ikm = hkdfSync('sha256', ecdh.computeSecret(theirs), auth, Buffer.concat([Buffer.from('WebPush: info\0'), pub, theirs]), 32);
      const cek = hkdfSync('sha256', ikm, salt, 'Content-Encoding: aes128gcm\0', 16);
      const nonce = hkdfSync('sha256', ikm, salt, 'Content-Encoding: nonce\0', 12);
      const d = createDecipheriv('aes-128-gcm', Buffer.from(cek), Buffer.from(nonce));
      d.setAuthTag(body.subarray(-16));
      const plain = Buffer.concat([d.update(body.subarray(86, -16)), d.final()]);
      got.push({ to: req.url, auth: req.headers.authorization, ...JSON.parse(plain.subarray(0, -1)) });
      res.writeHead(201).end();
    });
  });
  await new Promise((ok) => server.listen(8798, '127.0.0.1', ok));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const sub = (name) => ({ endpoint: 'http://127.0.0.1:8798/' + name, p256dh: pub.toString('base64url'), auth: auth.toString('base64url') });
  const wait = async (n) => { for (let i = 0; i < 80 && got.length < n; i++) await pause(100); return got; };
  return { got, sub, wait };
}

test('opening a list shows exactly what changed since last time', async () => {
  const { ops, guest } = await shop();
  const g = guest(key());
  assert.deepEqual((await g('/news')).body.changes, [], 'nothing on the first visit');
  await ops({ t: 'set', list: 'sale', item: CUBE, qty: 2, price: 450 });
  await ops({ t: 'set', list: 'sale', item: CUBE, qty: 2, status: 'pending' }, { t: 'set', list: 'sale', item: 'gumdrop.blue', qty: 1, price: 0 });
  await ops({ t: 'set', list: 'have', item: 'gumdrop.orange', qty: 1 }, { t: 'rename', list: 'sale', name: 'Big sale' });
  const { body } = await g('/news');
  assert.deepEqual(body.changes.map((c) => [c.item, ...describe(c)]), [
    [CUBE, 'Now pending', 'Price changed from $5.00 to $4.50', 'Quantity changed from 3 to 2'],
    ['gumdrop.blue', 'Added: ×1, Free'],
    ['', 'List name changed from “For sale” to “Big sale”'],
  ]);
  assert.equal((await g('/news')).body.changes.length, 3, 'stays until they say got it');
  await g('/seen', { upTo: body.upTo });
  assert.deepEqual((await g('/news')).body.changes, []);
  await ops({ t: 'set', list: 'sale', item: CUBE, qty: 0 });
  assert.deepEqual((await g('/news')).body.changes.flatMap(describe), ['Removed from the list']);
  await ops({ t: 'set', list: 'sale', item: CUBE, qty: 2, price: 450, status: 'pending' });
  assert.deepEqual((await g('/news')).body.changes, [], 'undone edits are not news');
  assert.deepEqual((await guest(key())('/news')).body.changes, [], 'a new person starts fresh');
});

test('every kind of change has words', () => {
  const said = (before, after) => describe(netChanges([{ item: 'x', before, after }])[0]).join('; ');
  assert.equal(said({ q: 1 }, { q: 1, p: 100 }), 'Price set to $1.00');
  assert.equal(said({ q: 1, p: 100 }, { q: 1 }), 'Price removed (was $1.00)');
  assert.equal(said({ q: 1, s: 'sold' }, { q: 1 }), 'Available again');
  assert.equal(said({ q: 1 }, { q: 1, s: 'sold' }), 'Now sold out');
  assert.equal(said({ q: 1 }, { q: 1, n: 'a' }), 'Note added: “a”');
  assert.equal(said({ q: 1, n: 'a' }, { q: 1, n: 'b' }), 'Note changed to “b”');
  assert.equal(said({ q: 1, n: 'a' }, { q: 1 }), 'Note removed');
});

test('notifications really arrive, grouped, and only to the right people', async (t) => {
  const { got, sub, wait } = await phone(t);
  const { k, ops, guest, share } = await shop();
  const gk = key();
  const g = guest(gk);
  const quiet = guest(key());
  await g('/news');
  await quiet('/news');
  assert.equal((await g('/push', sub('buyer'))).status, 200);
  assert.equal((await call('/api/push', { 'X-Key': k }, sub('seller'))).status, 200);

  // Several quick edits make one notification.
  for (const price of [510, 520, 530]) await ops({ t: 'set', list: 'sale', item: CUBE, qty: 3, price });
  await ops({ t: 'set', list: 'sale', item: 'gumdrop.blue', qty: 1 });
  await wait(1);
  await pause(1500);
  assert.equal(got.length, 1);
  assert.deepEqual([got[0].to, got[0].title, got[0].body, got[0].url], ['/buyer', 'For sale was updated', 'Gumdrop, Blue: Added: ×1\nNice Cube, Pink: Price changed from $5.00 to $5.30', '/s/' + share]);
  assert.match(got[0].auth, /^vapid t=.+, k=.+/);

  // Edits to another list are nobody's business.
  await ops({ t: 'set', list: 'have', item: CUBE, qty: 1 });
  await pause(1500);
  assert.equal(got.length, 1);

  // "I want it" tells the owner; a reply tells the person who asked.
  await g('/want', { item: CUBE, name: 'Sam' });
  await wait(2);
  assert.deepEqual([got[1].to, got[1].title, got[1].body], ['/seller', 'Sam wants one', 'Nice Cube, Pink, $5.30']);
  const id = (await call('/api/chats', { 'X-Key': k })).body.chats[0].id;
  assert.equal(got[1].url, '/?chat=' + id);
  await call(`/api/chats/${id}/msg`, { 'X-Key': k }, { text: 'Noon?', cid: cid() });
  await wait(3);
  assert.deepEqual([got[2].to, got[2].title, got[2].body, got[2].url], ['/buyer', 'Pat', 'Noon?', `/s/${share}#chat`]);

  // Recording a sale never sends the name.
  await ops({ t: 'sale', id: 'sale1', list: 'sale', item: CUBE, qty: 3, to: 'Secret', price: 530, at: 1 });
  await wait(4);
  assert.ok(!JSON.stringify(got[3]).includes('Secret'));
  assert.ok(!JSON.stringify((await g('/news')).body).includes('Secret'));

  // Off means off.
  await g('/push', { endpoint: sub('buyer').endpoint, off: true });
  await ops({ t: 'set', list: 'sale', item: 'gumdrop.blue', qty: 5 });
  await pause(1500);
  assert.equal(got.length, 4);
});

test('the bell tells everyone with the link to come and look', async (t) => {
  const { got, sub, wait } = await phone(t);
  const { k, ops, guest, share } = await shop();
  const g = guest(key());
  const late = guest(key());
  await g('/news');
  await late('/news');
  await g('/push', sub('buyer'));
  const nudge = (who, body) => call('/api/nudge/sale', { 'X-Key': who }, body);
  assert.deepEqual((await nudge(k)).body, { people: 1, wait: 0 });
  // Only the owner, and only for a shared list.
  assert.equal((await nudge(key(), {})).status, 404);
  assert.equal((await call('/api/nudge/sale', { 'X-Guest': key() }, {})).status, 404);
  assert.equal((await call('/api/nudge/have', { 'X-Key': k }, {})).status, 404);

  assert.deepEqual((await nudge(k, {})).body, { people: 1, failed: 0 });
  await wait(1);
  assert.deepEqual([got[0].to, got[0].title, got[0].body, got[0].url], ['/buyer', 'Check the new inventory', 'Pat: For sale', '/s/' + share]);
  // No spamming.
  const again = await nudge(k, {});
  assert.equal(again.status, 429);
  assert.ok(again.body.wait > 0);
  await pause(300);
  assert.equal(got.length, 1);

  // People without pop-ups see it on the page until they say got it. Newcomers don't.
  const { nudge: at } = (await late('/news')).body;
  assert.ok(at > 0);
  assert.equal((await guest(key())('/news')).body.nudge, 0);
  await late('/seen', { upTo: 0, nudge: at });
  assert.equal((await late('/news')).body.nudge, 0);
  assert.equal((await g('/news')).body.nudge, at, 'each person on their own');
  await ops({ t: 'unshare', list: 'sale' });
  assert.equal((await nudge(k, {})).status, 404);
});

test('the Home Screen page opens the same list as the same person', async () => {
  const { share } = await shop();
  const gk = key();
  const m = (await call(`/api/share/${share}/manifest`, { Cookie: 'nd_guest=' + gk })).body;
  assert.deepEqual([m.start_url, m.scope, m.display, m.name], [`/s/${share}#k=${gk}`, '/s/' + share, 'standalone', 'For sale']);
  assert.equal((await call(`/api/share/${share}/manifest`)).body.start_url, '/s/' + share);
});

test('search puts the closest name first', () => {
  const { types } = JSON.parse(readFileSync(new URL('../public/catalog.json', import.meta.url), 'utf8'));
  const index = makeIndex(types);
  const top = (q) => search(index, q)[0]?.name;
  for (const [typed, name] of [
    ['nice cube', 'Nice Cube'], ['nicecube', 'Nice Cube'], ['nice cub', 'Nice Cube'], ['nise cube', 'Nice Cube'], ['ncie cube', 'Nice Cube'],
    ['cube swirl', 'Nice Cube Swirl'], ['gumdorp', 'Gumdrop'], ['dream', 'Dream Drop'], ['dreamdrop', 'Dream Drop'], ['cool cat', 'Cool Cats'],
    ['panic', 'Panic Pete'], ['dig it', "Dig' It Pig"], ['ramen', 'Ramen Noodlies'], ['pink nice cube', 'Nice Cube'], ['jack', 'Jack-Glow-Lantern (US)'],
  ]) assert.equal(top(typed), name, typed);
  assert.equal(search(index, '').length, types.length);
  assert.equal(search(index, 'zzzzzz').length, 0);
  const cube = types.find((x) => x.name === 'Cool Cats');
  assert.equal(sortStyles(cube.styles, 'cool cat purple')[0].name, 'Purple');
});
