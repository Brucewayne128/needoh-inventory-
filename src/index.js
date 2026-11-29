import { DurableObject } from 'cloudflare:workers';
import { applyOp, newDoc, publicView, countItems } from '../public/ops.js';

const KEY = /^[0-9A-HJKMNP-TV-Z]{20}$/;
const SHARE = /^[A-Za-z0-9]{22}$/;
const MAX_BODY = 200_000;
const MAX_DOC = 1_500_000;

const SECURITY = {
  'Content-Security-Policy':
    "default-src 'self'; img-src 'self' data:; connect-src 'self' wss: ws:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};
const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...SECURITY, ...headers },
  });

const cookieKey = (req) => /(?:^|;\s*)nd_key=([0-9A-Z]{20})(?:;|$)/.exec(req.headers.get('Cookie') || '')?.[1];
// Safari can wipe a site's saved data after a week unused; this cookie brings the lists back.
const keyCookie = (key) => ({
  'Set-Cookie': `nd_key=${key}; Path=/api; Max-Age=34560000; HttpOnly; Secure; SameSite=Lax`,
});

function randomId(len) {
  const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let out = '';
  while (out.length < len) {
    for (const b of crypto.getRandomValues(new Uint8Array(len))) {
      if (b < 248 && out.length < len) out += abc[b % 62];
    }
  }
  return out;
}

async function accountId(key) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('needoh:' + key));
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const hub = env.HUB.get(env.HUB.idFromName('main'));
    if (url.pathname.startsWith('/api/')) return hub.fetch(req);
    if (url.pathname.startsWith('/s/')) return sharePage(url, env, hub);
    return env.ASSETS.fetch(req);
  },
};

// The page a friend opens. The title and picture here are what shows in the text message.
async function sharePage(url, env, hub) {
  const id = url.pathname.slice(3);
  const view = SHARE.test(id) ? await hub.view(id) : null;
  const page = await env.ASSETS.fetch(new Request(new URL('/viewer', url)));
  const title = view ? (view.owner ? `${view.owner}: ${view.name}` : view.name) : 'NeeDoh list';
  const n = view ? countItems(view) : 0;
  const desc = view ? `${n} NeeDoh${n === 1 ? '' : 's'}. This list updates live.` : 'This list is not being shared.';
  const set = (value) => ({ element: (e) => { e.setAttribute('content', value); } });
  const res = new HTMLRewriter()
    .on('title', { element: (e) => { e.setInnerContent(title); } })
    .on('meta[property="og:title"]', set(title))
    .on('meta[property="og:description"]', set(desc))
    .on('meta[property="og:image"]', set(new URL('/icon-512.png', url).href))
    .transform(page);
  return new Response(res.body, {
    status: view ? 200 : 404,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', ...SECURITY },
  });
}

export class Hub extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.hits = new Map();
    this.windowStart = 0;
    this.sql.exec('CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY, doc TEXT NOT NULL, rev INTEGER NOT NULL)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS shares (id TEXT PRIMARY KEY, account TEXT NOT NULL, list TEXT NOT NULL)');
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  load(id) {
    const row = this.sql.exec('SELECT doc, rev FROM accounts WHERE id = ?', id).toArray()[0];
    return row && { doc: JSON.parse(row.doc), rev: row.rev };
  }

  view(shareId) {
    const row = this.sql.exec('SELECT account, list FROM shares WHERE id = ?', shareId).toArray()[0];
    const doc = row && this.load(row.account)?.doc;
    const list = doc?.lists.find((l) => l.id === row.list && l.share === shareId);
    return list ? publicView(doc, list) : null;
  }

  tooFast(req) {
    const now = Date.now();
    if (now - this.windowStart > 60_000) { this.windowStart = now; this.hits.clear(); }
    const ip = req.headers.get('CF-Connecting-IP') || 'local';
    const n = (this.hits.get(ip) || 0) + 1;
    this.hits.set(ip, n);
    return n > 400;
  }

  async fetch(req) {
    if (this.tooFast(req)) return json({ error: 'slow down' }, 429);
    const url = new URL(req.url);
    const parts = url.pathname.split('/').slice(2);
    const socket = req.headers.get('Upgrade') === 'websocket';

    if (parts[0] === 'share' && SHARE.test(parts[1] || '') && req.method === 'GET') {
      const view = this.view(parts[1]);
      if (parts[2] === 'live' && socket) return this.accept('s:' + parts[1], view || { gone: true });
      return view ? json(view) : json({ gone: true }, 404);
    }

    const key = socket ? cookieKey(req) : req.headers.get('X-Key') || cookieKey(req);
    if (!key || !KEY.test(key)) return json({ error: 'no key' }, 404);
    const id = await accountId(key);

    if (parts[0] === 'live' && socket) {
      const origin = req.headers.get('Origin');
      if (origin && new URL(origin).host !== url.host) return json({ error: 'origin' }, 403);
      return this.accept('a:' + id, { rev: this.load(id)?.rev || 0 });
    }
    if (parts[0] === 'me' && req.method === 'GET') {
      const acct = this.load(id);
      return acct ? json({ key, ...acct }, 200, keyCookie(key)) : json({ error: 'unknown' }, 404);
    }
    // Edits need the key in a header, which other websites can't send for you.
    if (parts[0] === 'ops' && req.method === 'POST' && req.headers.get('X-Key') === key) {
      const text = await req.text();
      if (text.length > MAX_BODY) return json({ error: 'too big' }, 413);
      let ops;
      try { ops = JSON.parse(text).ops; } catch { /* handled below */ }
      if (!Array.isArray(ops) || ops.length > 500) return json({ error: 'bad request' }, 400);
      return this.edit(id, key, ops);
    }
    return json({ error: 'not found' }, 404);
  }

  // No awaits in here: an edit is all-or-nothing and edits never interleave.
  edit(id, key, ops) {
    const acct = this.load(id) || { doc: newDoc(), rev: 0 };
    const viewText = (l) => JSON.stringify(publicView(acct.doc, l));
    const before = new Map(acct.doc.lists.filter((l) => l.share).map((l) => [l.share, viewText(l)]));
    for (const op of ops) applyOp(acct.doc, op, () => randomId(22));
    const text = JSON.stringify(acct.doc);
    if (text.length > MAX_DOC) return json({ error: 'full' }, 413);
    const rev = acct.rev + 1;
    const after = acct.doc.lists.filter((l) => l.share);
    const ended = [...before.keys()].filter((s) => !after.some((l) => l.share === s));

    this.ctx.storage.transactionSync(() => {
      this.sql.exec(
        'INSERT INTO accounts (id, doc, rev) VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET doc = excluded.doc, rev = excluded.rev',
        id, text, rev);
      for (const l of after) {
        if (!before.has(l.share)) this.sql.exec('INSERT INTO shares (id, account, list) VALUES (?, ?, ?)', l.share, id, l.id);
      }
      for (const s of ended) this.sql.exec('DELETE FROM shares WHERE id = ?', s);
    });

    for (const l of after) {
      const now = viewText(l);
      if (before.get(l.share) !== now) this.tell('s:' + l.share, now);
    }
    for (const s of ended) this.tell('s:' + s, '{"gone":true}');
    this.tell('a:' + id, JSON.stringify({ rev }));
    return json({ doc: acct.doc, rev }, 200, keyCookie(key));
  }

  accept(tag, first) {
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server, [tag]);
    server.send(JSON.stringify(first));
    return new Response(null, { status: 101, webSocket: client });
  }

  tell(tag, text) {
    for (const ws of this.ctx.getWebSockets(tag)) {
      try { ws.send(text); } catch { /* already gone */ }
    }
  }

  webSocketMessage() { /* viewers can only listen */ }
  webSocketClose(ws) { try { ws.close(); } catch { /* already closed */ } }
}
