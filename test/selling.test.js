// Run the dev server first (npm run dev), then: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

const BASE = process.env.BASE || 'http://localhost:8799';
const ABC = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const key = () => [...randomBytes(20)].map((b) => ABC[b % 32]).join('');
const cid = () => randomBytes(8).toString('hex');
let ip = 0;
async function call(path, headers, body) {
  const res = await fetch(BASE + path, { method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body) });
  return { status: res.status, headers: res.headers, body: await res.json() };
}
const owner = (k) => (path, body) => call('/api' + path, { 'X-Key': k }, body);
const guest = (g, share, extra = {}) => (path, body) => call(`/api/share/${share}${path}`, { 'X-Guest': g, ...extra }, body);
const CUBE = 'nice-cube.pink';

async function shop(...more) {
  const k = key();
  const o = owner(k);
  const { body } = await o('/ops', { ops: [
    { t: 'mklist', list: 'sale', name: 'For sale' },
    { t: 'set', list: 'sale', item: CUBE, qty: 3, price: 550 },
    { t: 'set', list: 'sale', item: 'gumdrop.blue', qty: 1 },
    ...more, { t: 'share', list: 'sale' }] });
  return { k, o, share: body.doc.lists[2].share };
}

test('price and status reach the shared page; only the owner can change them', async () => {
  const { o, share } = await shop();
  const g = guest(key(), share);
  assert.deepEqual((await g('')).body.items[CUBE], { q: 3, p: 550 });
  for (const what of ['/ops', '/set', '/chats', '/push']) {
    assert.notEqual((await g(what, { ops: [{ t: 'set', list: 'sale', item: CUBE, qty: 9, price: 1 }] })).status, 200);
  }
  await o('/ops', { ops: [{ t: 'set', list: 'sale', item: CUBE, qty: 2, status: 'pending' }] });
  assert.deepEqual((await g('')).body.items[CUBE], { q: 2, p: 550, s: 'pending' });
  const { body } = await o('/ops', { ops: [
    { t: 'set', list: 'sale', item: CUBE, qty: 2, price: -5 }, { t: 'set', list: 'wish', item: CUBE, qty: 1, price: 100, status: 'sold' }] });
  assert.deepEqual(body.doc.lists[1].items[CUBE], { q: 1 });
  await o('/ops', { ops: [{ t: 'set', list: 'sale', item: CUBE, qty: 2, price: null, status: null }] });
  assert.deepEqual((await g('')).body.items[CUBE], { q: 2 });
});

test('"I want it" opens one chat, and both sides can talk', async () => {
  const { k, o, share } = await shop();
  const gk = key();
  const g = guest(gk, share);
  assert.equal((await g('/want', { item: CUBE })).status, 400, 'needs a name');
  const first = await g('/want', { item: CUBE, name: 'Sam' });
  assert.equal(first.status, 200);
  assert.match(first.headers.get('set-cookie'), /^nd_guest=.*HttpOnly/);
  assert.match(first.body.chat.messages[0].text, /Nice Cube, Pink, \$5\.50/);
  assert.equal((await g('/want', { item: CUBE })).body.chat.messages.length, 1, 'asking twice');
  assert.equal((await g('/want', { item: 'gumdrop.blue' })).status, 409, 'no price');
  assert.equal((await g('/want', { item: '__proto__' })).status, 409);

  const { chats } = (await o('/chats')).body;
  assert.equal(chats.length, 1);
  assert.deepEqual([chats[0].name, chats[0].unread, chats[0].wants], ['Sam', 1, [CUBE]]);
  const id = chats[0].id;
  const c = cid();
  await o(`/chats/${id}/msg`, { text: 'Noon?', cid: c });
  const again = await o(`/chats/${id}/msg`, { text: 'Noon?', cid: c });
  assert.equal(again.body.chat.messages.length, 2, 'a retry posts once');

  let mine = (await g('/chat')).body.chat;
  assert.equal(mine.unread, 1);
  assert.deepEqual(mine.messages.map((m) => m.mine), [true, false]);
  await g('/read', { upTo: mine.messages[1].id });
  mine = (await g('/msg', { text: ' ok ', cid: cid() })).body.chat;
  assert.equal(mine.unread, 0);
  assert.equal((await o('/chats')).body.chats[0].last.text, 'ok');

  // The owner's own phone can't ask for its own things.
  const self = guest(key(), share, { Cookie: 'nd_key=' + k });
  assert.equal((await self('/want', { item: CUBE, name: 'Me' })).status, 403);
  // Chats are found again after a page reload that only has the cookie, but the cookie alone can't write.
  assert.equal((await call(`/api/share/${share}/chat`, { Cookie: 'nd_guest=' + gk })).body.chat.messages.length, 3);
  assert.equal((await call(`/api/share/${share}/msg`, { Cookie: 'nd_guest=' + gk }, { text: 'x', cid: cid() })).status, 404);
});

test('one chat per person, across every list and link', async () => {
  const { o, share } = await shop();
  const { body } = await o('/ops', { ops: [{ t: 'set', list: 'have', item: CUBE, qty: 1, price: 700 }, { t: 'share', list: 'have' }] });
  const second = body.doc.lists[0].share;
  const gk = key();
  const a = guest(gk, share);
  const b = guest(gk, second);
  await a('/want', { item: CUBE, name: 'Sam' });
  assert.equal((await b('/want', { item: CUBE })).body.chat.messages.length, 2, 'no name needed, same chat, other list');
  const { chats } = (await o('/chats')).body;
  assert.equal(chats.length, 1);
  const full = (await o('/chats/' + chats[0].id)).body.chat.messages;
  assert.deepEqual(full.map((m) => [m.list, m.price]), [['sale', 550], ['have', 700]]);
  assert.deepEqual((await b('/chat')).body.chat.messages.map((m) => [m.here, 'list' in m, 'price' in m]), [[false, false, false], [true, false, false]]);

  // A new link to the same list still leads to the same chat; the old link keeps it too.
  const again = (await o('/ops', { ops: [{ t: 'unshare', list: 'sale' }, { t: 'share', list: 'sale' }] })).body.doc.lists[2].share;
  assert.equal((await guest(gk, again)('/want', { item: CUBE })).body.chat.messages.length, 2);
  assert.equal((await a('/chat')).body.chat.messages.length, 2);
  assert.equal((await guest(key(), share)('/chat')).body.chat, null, 'dead link, stranger');
  assert.equal((await guest(key(), again)('/chat')).body.chat, null);

  // Somebody else's shop is a different chat.
  const other = await shop();
  assert.equal((await guest(gk, other.share)('/chat')).body.chat, null);

  // Blocking counts on every list.
  await o(`/chats/${chats[0].id}/delete`, { block: true });
  assert.equal((await b('/msg', { text: 'x', cid: cid() })).status, 403);
  assert.equal((await guest(gk, again)('/want', { item: CUBE })).status, 403);
});

test('marking sold from a chat lands in Sold', async () => {
  const { o, share } = await shop();
  const g = guest(key(), share);
  await g('/want', { item: CUBE, name: 'Sam' });
  const id = (await o('/chats')).body.chats[0].id;
  const { doc } = (await o('/ops', { ops: [{ t: 'sale', id: 'sale1', list: 'sale', item: CUBE, qty: 3, to: 'Sam', price: 550, at: 1, chat: id }] })).body;
  assert.deepEqual([doc.sales[0].chat, doc.sales[0].to], [id, 'Sam']);
  assert.equal((await g('')).body.items[CUBE].s, 'sold');
  assert.ok(!JSON.stringify((await g('/chat')).body).includes('sale1'));
});

test('nobody else can read a chat', async () => {
  const { o, share } = await shop();
  await guest(key(), share)('/want', { item: CUBE, name: 'Ann' });
  const id = (await o('/chats')).body.chats[0].id;
  const other = guest(key(), share);
  assert.equal((await other('/chat')).body.chat, null);
  assert.equal((await other('/msg', { text: 'hi', cid: cid() })).status, 404);
  const { o: stranger } = await shop();
  assert.equal((await stranger('/chats')).body.chats.length, 0);
  assert.equal((await stranger('/chats/' + id)).status, 404);
  assert.equal((await stranger(`/chats/${id}/msg`, { text: 'hi', cid: cid() })).status, 404);
  assert.equal((await stranger(`/chats/${id}/delete`, { block: true })).status, 404);
  assert.equal((await fetch(`${BASE}/api/chats/${id}`)).status, 404);
});

test('new messages arrive live on both sides', async () => {
  const { k, share } = await shop();
  const gk = key();
  await guest(gk, share)('/want', { item: CUBE, name: 'Lee' });
  const open = (path, cookie) => new Promise((ok) => {
    const ws = new WebSocket(BASE.replace('http', 'ws') + path, { headers: { Cookie: cookie } });
    const got = [];
    ws.onmessage = (e) => got.push(JSON.parse(e.data));
    ws.onopen = () => ok({ ws, got });
  });
  const seller = await open('/api/live', 'nd_key=' + k);
  const buyer = await open(`/api/share/${share}/live`, 'nd_guest=' + gk);
  const other = await open(`/api/share/${share}/live`, 'nd_guest=' + key());
  await guest(gk, share)('/msg', { text: 'hello', cid: cid() });
  await new Promise((r) => setTimeout(r, 400));
  assert.ok(seller.got.some((m) => m.chat));
  assert.ok(buyer.got.some((m) => m.chat === true));
  assert.ok(!other.got.some((m) => m.chat));
  for (const s of [seller, buyer, other]) s.ws.close();
});

test('block stops messages and hides the chat', async () => {
  const { o, share } = await shop({ t: 'set', list: 'sale', item: 'gumdrop.orange', qty: 1, price: 100 });
  const g = guest(key(), share);
  await g('/want', { item: CUBE, name: 'Max' });
  const id = (await o('/chats')).body.chats[0].id;
  await o(`/chats/${id}/delete`, { block: true });
  assert.equal((await g('/msg', { text: 'hey', cid: cid() })).status, 403);
  assert.equal((await g('/want', { item: 'gumdrop.orange' })).status, 403);
  assert.equal((await g('/chat')).body.chat.messages.length, 0);
  assert.equal((await o('/chats')).body.chats.length, 0);
});

test('sales are recorded, take stock off the list, and stay private', async () => {
  const { o, share } = await shop();
  const g = guest(key(), share);
  const sale = { t: 'sale', id: 'sale1', list: 'sale', item: CUBE, qty: 2, to: 'Secret Buyer', price: 500, at: 1 };
  let { doc } = (await o('/ops', { ops: [sale, sale] })).body;
  assert.equal(doc.sales.length, 1, 'a retry records once');
  assert.deepEqual(doc.sales[0], { id: 'sale1', item: CUBE, list: 'sale', to: 'Secret Buyer', qty: 2, at: 1, paid: false, up: false, p: 500 });
  assert.deepEqual(doc.lists[2].items[CUBE], { q: 1, p: 550 });
  ({ doc } = (await o('/ops', { ops: [{ ...sale, id: 'sale2', qty: 9, to: '' }, { t: 'saleset', id: 'sale1', paid: true }] })).body);
  assert.equal(doc.sales[1].qty, 1);
  assert.deepEqual([doc.sales[0].paid, doc.sales[0].up], [true, false]);
  assert.equal(doc.lists[2].items[CUBE].s, 'sold');
  assert.equal((await g('/want', { item: CUBE, name: 'Late' })).status, 409);
  const page = JSON.stringify((await g('')).body) + await (await fetch(`${BASE}/s/${share}`)).text();
  assert.ok(!page.includes('Secret Buyer') && !page.includes('sale1') && !page.includes('paid'));
  ({ doc } = (await o('/ops', { ops: [{ t: 'rmsale', id: 'sale2', restock: true }] })).body);
  assert.deepEqual(doc.lists[2].items[CUBE], { p: 550, q: 1 });
  ({ doc } = (await o('/ops', { ops: [{ t: 'rmsale', id: 'sale1' }] })).body);
  assert.equal(doc.sales.length, 0);
  assert.equal(doc.lists[2].items[CUBE].q, 1);
});

test('notification settings are checked', async () => {
  const { o } = await shop();
  assert.equal(Buffer.from((await o('/push')).body.key, 'base64url').length, 65);
  const ok = { endpoint: 'https://web.push.apple.com/test', p256dh: Buffer.concat([Buffer.from([4]), randomBytes(64)]).toString('base64url'), auth: randomBytes(16).toString('base64url') };
  assert.equal((await o('/push', { ...ok, endpoint: 'https://localhost/x' })).status, 400);
  assert.equal((await o('/push', { ...ok, auth: 'x' })).status, 400);
  assert.equal((await o('/push', ok)).status, 200);
  assert.equal((await o('/push', { endpoint: ok.endpoint, off: true })).status, 200);
});
