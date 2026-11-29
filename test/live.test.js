// Run the dev server first (npm run dev), then: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

const BASE = process.env.BASE || 'http://localhost:8799';
const ABC = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const key = () => [...randomBytes(20)].map((b) => ABC[b % 32]).join('');
const ops = (k, ...list) => fetch(BASE + '/api/ops', { method: 'POST', headers: { 'X-Key': k }, body: JSON.stringify({ ops: list }) });
const me = async (k) => (await fetch(BASE + '/api/me', { headers: { 'X-Key': k } })).json();

function listen(path) {
  const ws = new WebSocket(BASE.replace('http', 'ws') + path);
  const inbox = [];
  const waiting = [];
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (waiting.length) waiting.shift()(m); else inbox.push(m);
  };
  return {
    next: () => new Promise((ok, no) => {
      if (inbox.length) return ok(inbox.shift());
      waiting.push(ok);
      setTimeout(() => no(new Error('no live update')), 3000).unref();
    }),
    count: () => inbox.length, send: (t) => ws.send(t), close: () => ws.close(),
  };
}

test('a shared list is live, read-only, and only that one list', async () => {
  const k = key();
  let { doc } = await (await ops(k,
    { t: 'mklist', list: 'secret', name: 'Not for sale' },
    { t: 'set', list: 'secret', item: 'nice-cube.pink', qty: 7, note: 'private' },
    { t: 'set', list: 'wish', item: 'gumdrop.blue', qty: 1 },
    { t: 'share', list: 'wish' })).json();
  const share = doc.lists.find((l) => l.id === 'wish').share;
  assert.match(share, /^[A-Za-z0-9]{22}$/);

  const res = await fetch(`${BASE}/api/share/${share}`);
  const text = await res.text();
  assert.equal(res.headers.get('set-cookie'), null);
  assert.deepEqual(Object.keys(JSON.parse(text)).sort(), ['items', 'kind', 'name', 'owner']);
  for (const leak of [k, 'secret', 'Not for sale', 'private']) assert.ok(!text.includes(leak));

  const ws = listen(`/api/share/${share}/live`);
  assert.equal((await ws.next()).items['gumdrop.blue'].q, 1);
  await ops(k, { t: 'set', list: 'wish', item: 'gumdrop.blue', qty: 4 });
  assert.equal((await ws.next()).items['gumdrop.blue'].q, 4);

  // Other lists never reach the viewer, and the viewer can't write.
  await ops(k, { t: 'set', list: 'secret', item: 'gumdrop.green', qty: 1 });
  ws.send(JSON.stringify({ t: 'set', list: 'wish', item: 'gumdrop.blue', qty: 99 }));
  for (const method of ['POST', 'PUT', 'DELETE']) assert.equal((await fetch(`${BASE}/api/share/${share}`, { method })).status, 404);
  assert.notEqual((await ops(share, { t: 'set', list: 'wish', item: 'gumdrop.blue', qty: 99 })).status, 200);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(ws.count(), 0);
  assert.equal((await me(k)).doc.lists[1].items['gumdrop.blue'].q, 4);

  await ops(k, { t: 'unshare', list: 'wish' });
  assert.deepEqual(await ws.next(), { gone: true });
  assert.equal((await fetch(`${BASE}/api/share/${share}`)).status, 404);
  assert.equal((await fetch(`${BASE}/s/${share}`)).status, 404);

  // Sharing again makes a different link; the old one stays dead.
  ({ doc } = await (await ops(k, { t: 'share', list: 'wish' })).json());
  assert.notEqual(doc.lists[1].share, share);
  ws.close();
});

test('deleting a shared list ends its link', async () => {
  const k = key();
  const { doc } = await (await ops(k, { t: 'mklist', list: 'xmas', name: 'Xmas' }, { t: 'share', list: 'xmas' })).json();
  const share = doc.lists[2].share;
  assert.equal((await fetch(`${BASE}/api/share/${share}`)).status, 200);
  await ops(k, { t: 'rmlist', list: 'xmas' });
  assert.equal((await fetch(`${BASE}/api/share/${share}`)).status, 404);
});

test('names cannot inject html into the shared page', async () => {
  const k = key();
  const { doc } = await (await ops(k, { t: 'name', name: '"><script>x</script>' }, { t: 'mklist', list: 'evil', name: '</title><b>' }, { t: 'share', list: 'evil' })).json();
  const html = await (await fetch(`${BASE}/s/${doc.lists[2].share}`)).text();
  assert.ok(!html.includes('"><script>'), 'quote not escaped');
  assert.ok(html.includes("&lt;script&gt;"));
  assert.equal(html.match(/<title>(.*?)<.title>/)[1].includes('<'), false);
});

test('bad edits are ignored', async () => {
  const k = key();
  const { doc } = await (await ops(k,
    { t: 'set', list: 'have', item: '__proto__', qty: 1 }, { t: 'set', list: 'have', item: 'a.b', qty: 'x' },
    { t: 'set', list: 'have', item: 'constructor', qty: 1 }, { t: 'rmlist', list: 'have' }, { t: 'set', list: 'nope', item: 'a.b', qty: 1 }, null, 5)).json();
  assert.equal(doc.lists.length, 2);
  assert.deepEqual(doc.lists[0].items, { constructor: { q: 1 } });
  assert.equal((await ops('short', { t: 'name', name: 'x' })).status, 404);
  assert.equal((await fetch(BASE + '/api/ops', { method: 'POST', headers: { Cookie: 'nd_key=' + k }, body: '{"ops":[]}' })).status, 404);
});

test('two phones with the same code see each other', async () => {
  const k = key();
  await ops(k, { t: 'set', list: 'have', item: 'a.b', qty: 1 });
  await ops(k, { t: 'set', list: 'have', item: 'a.c', qty: 2 });
  assert.equal(Object.keys((await me(k)).doc.lists[0].items).length, 2);
  assert.equal((await fetch(BASE + '/api/me', { headers: { 'X-Key': key() } })).status, 404);
});
