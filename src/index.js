import { DurableObject } from 'cloudflare:workers';
import { applyOp, newDoc, publicView, countItems, clean, forSale, money } from '../public/ops.js';
import { describe, netChanges, sameItem } from '../public/changes.js';
import { allowedEndpoint, validKeys, newVapid, push } from './webpush.js';
import catalog from '../public/catalog.json';

const ITEM_NAMES = new Map(catalog.types.flatMap((t) => t.styles.map((s) => [s.id, s.name ? `${t.name}, ${s.name}` : t.name])));
/** The words in a "list was updated" notification: the first few changes, newest first. */
function changeText(changes) {
  const lines = [...changes].reverse().map((c) => [c.item && (ITEM_NAMES.get(c.item) || c.item.replace(/[.-]/g, ' ')), describe(c).join('. ')].filter(Boolean).join(': ').slice(0, 90));
  const more = lines.length - 3;
  return [...lines.slice(0, 3), more > 0 && `and ${more} more`].filter(Boolean).join('\n');
}
const MAX_CHATS = 500;
const MAX_MESSAGES = 1000;
const MAX_CHANGES = 1000;     // kept per shared list
const NUDGE_WAIT = 5 * 60_000; // between "check the new inventory" notifications for one list
const MAX_WATCHERS = 300;     // phones notified per shared list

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
// People who open a shared list get their own key the first time they ask for something.
// It only opens their own chats.
const cookieGuest = (req) => /(?:^|;\s*)nd_guest=([0-9A-Z]{20})(?:;|$)/.exec(req.headers.get('Cookie') || '')?.[1];
const guestCookie = (key) => ({
  'Set-Cookie': `nd_guest=${key}; Path=/api; Max-Age=34560000; HttpOnly; Secure; SameSite=Lax`,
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

function sameSite(req) {
  const origin = req.headers.get('Origin');
  return !origin || new URL(origin).host === new URL(req.url).host;
}
async function readBody(req) {
  const text = await req.text();
  if (text.length > 8000) return null;
  try {
    const body = JSON.parse(text);
    return body && typeof body === 'object' ? body : null;
  } catch { return null; }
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
    .on('link[rel="manifest"]', { element: (e) => { e.setAttribute('href', `/api/share/${SHARE.test(id) ? id : 'x'}/manifest`); } })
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
    this.sql.exec(`CREATE TABLE IF NOT EXISTS chats (
      id TEXT PRIMARY KEY, account TEXT NOT NULL, share TEXT NOT NULL, list_name TEXT NOT NULL,
      guest TEXT NOT NULL, guest_name TEXT NOT NULL, updated INTEGER NOT NULL,
      read_owner INTEGER NOT NULL DEFAULT 0, read_guest INTEGER NOT NULL DEFAULT 0,
      blocked INTEGER NOT NULL DEFAULT 0, UNIQUE (share, guest))`);
    this.sql.exec('CREATE INDEX IF NOT EXISTS chats_account ON chats (account)');
    this.sql.exec(`CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT, chat TEXT NOT NULL, who TEXT NOT NULL, kind TEXT NOT NULL,
      text TEXT NOT NULL, item TEXT, price INTEGER, at INTEGER NOT NULL, cid TEXT NOT NULL, UNIQUE (chat, cid))`);
    this.sql.exec('CREATE TABLE IF NOT EXISTS subs (endpoint TEXT PRIMARY KEY, account TEXT NOT NULL, p256dh TEXT NOT NULL, auth TEXT NOT NULL)');
    // What changed on each shared list, who has seen how much of it, and which phones to tell.
    this.sql.exec('CREATE TABLE IF NOT EXISTS changes (id INTEGER PRIMARY KEY AUTOINCREMENT, share TEXT NOT NULL, item TEXT NOT NULL, before TEXT, after TEXT, at INTEGER NOT NULL)');
    this.sql.exec('CREATE INDEX IF NOT EXISTS changes_share ON changes (share, id)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS visits (share TEXT NOT NULL, guest TEXT NOT NULL, seen INTEGER NOT NULL, PRIMARY KEY (share, guest))');
    this.sql.exec(`CREATE TABLE IF NOT EXISTS watchers (
      endpoint TEXT NOT NULL, share TEXT NOT NULL, guest TEXT NOT NULL, p256dh TEXT NOT NULL, auth TEXT NOT NULL,
      told INTEGER NOT NULL, PRIMARY KEY (endpoint, share))`);
    this.sql.exec('CREATE INDEX IF NOT EXISTS watchers_share ON watchers (share, guest)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS dirty (share TEXT PRIMARY KEY, first INTEGER NOT NULL, due INTEGER NOT NULL, host TEXT NOT NULL)');
    // "Check the new inventory": when it was last sent, and who has seen it.
    this.sql.exec('CREATE TABLE IF NOT EXISTS nudges (share TEXT PRIMARY KEY, at INTEGER NOT NULL)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS nudges_seen (share TEXT NOT NULL, guest TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (share, guest))');
    this.sql.exec('CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)');
    this.upgrade();
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  /** One-time change to older data: chats used to be one per link, now there's one per person. */
  upgrade() {
    this.sql.exec('CREATE TABLE IF NOT EXISTS chat_links (share TEXT NOT NULL, guest TEXT NOT NULL, chat TEXT NOT NULL, PRIMARY KEY (share, guest))');
    if (this.sql.exec("SELECT 1 FROM meta WHERE k = 'one_chat'").toArray().length) return;
    this.ctx.storage.transactionSync(() => {
      this.sql.exec('ALTER TABLE messages ADD COLUMN list TEXT');
      this.sql.exec('CREATE INDEX IF NOT EXISTS chats_guest ON chats (account, guest)');
      this.sql.exec(`UPDATE messages SET list = (SELECT s.list FROM shares s JOIN chats c ON c.share = s.id WHERE c.id = messages.chat) WHERE kind = 'want'`);
      this.sql.exec('INSERT INTO chat_links (share, guest, chat) SELECT share, guest, id FROM chats');
      const kept = new Map();
      for (const c of this.sql.exec('SELECT * FROM chats WHERE blocked = 0 ORDER BY updated').toArray()) {
        const who = c.account + c.guest;
        const keep = kept.get(who);
        if (!keep) { kept.set(who, c); continue; }
        this.sql.exec('UPDATE messages SET chat = ? WHERE chat = ?', keep.id, c.id);
        this.sql.exec('UPDATE chat_links SET chat = ? WHERE chat = ?', keep.id, c.id);
        this.sql.exec('UPDATE chats SET updated = ?, list_name = ?, read_owner = MIN(read_owner, ?), read_guest = MIN(read_guest, ?) WHERE id = ?',
          c.updated, c.list_name, c.read_owner, c.read_guest, keep.id);
        this.sql.exec('DELETE FROM chats WHERE id = ?', c.id);
      }
      this.sql.exec("INSERT INTO meta (k, v) VALUES ('one_chat', '1')");
    });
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

  tooFast(req, kind = '', limit = 400) {
    const now = Date.now();
    if (now - this.windowStart > 60_000) { this.windowStart = now; this.hits.clear(); }
    const who = kind + (req.headers.get('CF-Connecting-IP') || 'local');
    const n = (this.hits.get(who) || 0) + 1;
    this.hits.set(who, n);
    return n > limit;
  }

  async fetch(req) {
    if (this.tooFast(req)) return json({ error: 'slow down' }, 429);
    const url = new URL(req.url);
    const parts = url.pathname.split('/').slice(2);
    const socket = req.headers.get('Upgrade') === 'websocket';

    if (parts[0] === 'share' && SHARE.test(parts[1] || '')) return this.shared(req, parts[1], parts[2], socket);

    const key = socket ? cookieKey(req) : req.headers.get('X-Key') || cookieKey(req);
    if (!key || !KEY.test(key)) return json({ error: 'no key' }, 404);
    const id = await accountId(key);

    if (parts[0] === 'live' && socket) {
      if (!sameSite(req)) return json({ error: 'origin' }, 403);
      return this.accept(['a:' + id], { rev: this.load(id)?.rev || 0 });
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
      return this.edit(id, key, ops, url.host);
    }
    // Everything below also needs the key in the header.
    if (req.headers.get('X-Key') === key && this.load(id)) {
      if (parts[0] === 'chats') return this.ownerChats(req, id, parts[1], parts[2]);
      if (parts[0] === 'push') return this.pushSettings(req, id);
      if (parts[0] === 'nudge') return this.nudge(req, id, parts[1], url.host);
    }
    return json({ error: 'not found' }, 404);
  }

  // ---------- the shared page ----------

  async shared(req, share, what, socket) {
    const view = this.view(share);
    const given = req.headers.get('X-Guest');
    const key = given || cookieGuest(req);
    const guest = key && KEY.test(key) ? await accountId('guest:' + key) : null;

    if (what === 'live' && socket) {
      const tags = ['s:' + share];
      const account = guest && sameSite(req) && this.accountBehind(share, guest);
      if (account) tags.push(`g:${account}:${guest}`);
      return this.accept(tags, view || { gone: true });
    }
    if (!what && req.method === 'GET') return view ? json(view) : json({ gone: true }, 404);

    // Lets an iPhone put this one list on the Home Screen. The cookie's key goes along so the chat does too.
    if (what === 'manifest' && req.method === 'GET') {
      const start = `/s/${share}`;
      return json({
        id: start, name: view?.name || 'NeeDoh list', short_name: (view?.name || 'NeeDoh list').slice(0, 14),
        start_url: guest && sameSite(req) ? `${start}#k=${key}` : start, scope: start, display: 'standalone',
        background_color: '#fbf7ff', theme_color: '#fbf7ff',
        icons: [180, 512].map((n) => ({ src: `/icon-${n}.png`, sizes: `${n}x${n}`, type: 'image/png' })),
      }, 200, { 'Content-Type': 'application/manifest+json' });
    }
    if (what === 'chat' && req.method === 'GET') {
      const chat = guest && this.guestChat(share, guest);
      return json({ key: guest ? key : null, chat: chat ? this.chatFor(chat, 'g', share) : null }, 200, guest ? guestCookie(key) : {});
    }
    if (what === 'news' && req.method === 'GET' && guest && view) return json(this.news(req, share, guest));
    if (what === 'push' && req.method === 'GET') return json({ key: (await this.vapid()).pub });
    if (req.method !== 'POST' || !guest || given !== key) return json({ error: 'not found' }, 404);
    const body = await readBody(req);
    if (!body) return json({ error: 'bad request' }, 400);

    if (what === 'seen') {
      const upTo = Math.min(this.lastChange(share), Number.isInteger(body.upTo) ? body.upTo : 0);
      this.sql.exec('UPDATE visits SET seen = MAX(seen, ?) WHERE share = ? AND guest = ?', upTo, share, guest);
      const nudged = this.nudgedAt(share);
      if (Number.isInteger(body.nudge) && nudged && body.nudge <= nudged && this.sql.exec('SELECT 1 FROM visits WHERE share = ? AND guest = ?', share, guest).toArray().length) {
        this.sql.exec('INSERT INTO nudges_seen (share, guest, at) VALUES (?, ?, ?) ON CONFLICT (share, guest) DO UPDATE SET at = MAX(at, excluded.at)', share, guest, body.nudge);
      }
      return json({ ok: true });
    }
    if (what === 'push') {
      if (typeof body.endpoint !== 'string') return json({ error: 'bad request' }, 400);
      if (body.off) {
        this.sql.exec('DELETE FROM watchers WHERE endpoint = ? AND share = ?', body.endpoint, share);
        return json({ ok: true });
      }
      if (!view || !allowedEndpoint(body.endpoint, this.env.TEST_PUSH_ORIGIN) || !validKeys(body.p256dh, body.auth)) return json({ error: 'bad request' }, 400);
      const known = this.sql.exec('SELECT told FROM watchers WHERE endpoint = ? AND share = ?', body.endpoint, share).toArray()[0];
      const n = this.sql.exec('SELECT COUNT(*) AS n FROM watchers WHERE share = ?', share).one().n;
      if (!known && (n >= MAX_WATCHERS || this.tooFast(req, 'watch:', 10))) return json({ error: 'slow down' }, 429);
      this.sql.exec('INSERT OR REPLACE INTO watchers (endpoint, share, guest, p256dh, auth, told) VALUES (?, ?, ?, ?, ?, ?)',
        body.endpoint, share, guest, body.p256dh, body.auth, known ? known.told : this.lastChange(share));
      return json({ ok: true });
    }
    if (what === 'want') {
      const row = this.sql.exec('SELECT account, list FROM shares WHERE id = ?', share).toArray()[0];
      const item = view && typeof body.item === 'string' && Object.hasOwn(view.items, body.item) ? view.items[body.item] : null;
      if (!row || !forSale(item)) return json({ error: 'unavailable' }, 409);
      const owner = cookieKey(req);
      if (owner && (await accountId(owner)) === row.account) return json({ error: 'own list' }, 403);

      let chat = this.guestChat(share, guest);
      if (chat?.blocked) return json({ error: 'closed' }, 403);
      if (!chat) {
        const name = clean(body.name, 30);
        if (!name) return json({ error: 'name' }, 400);
        const n = this.sql.exec('SELECT COUNT(*) AS n FROM chats WHERE account = ?', row.account).one().n;
        if (n >= MAX_CHATS || this.tooFast(req, 'new:', 10)) return json({ error: 'slow down' }, 429);
        this.sql.exec('INSERT INTO chats (id, account, share, list_name, guest, guest_name, updated) VALUES (?, ?, ?, ?, ?, ?, ?)',
          randomId(16), row.account, share, view.name, guest, name, Date.now());
        chat = this.guestChat(share, guest);
      }
      this.sql.exec('INSERT OR REPLACE INTO chat_links (share, guest, chat) VALUES (?, ?, ?)', share, guest, chat.id);
      // Asking twice for the same thing just opens the chat again.
      const asked = this.sql.exec("SELECT id FROM messages WHERE chat = ? AND kind = 'want' AND item = ? AND list = ?", chat.id, body.item, row.list).toArray().length;
      if (!asked) {
        const name = ITEM_NAMES.get(body.item) || body.item.replace(/[.-]/g, ' ');
        const res = this.say(req, chat, 'g', 'want', `${name}, ${money(item.p)}`, randomId(12), { item: body.item, price: item.p, list: row.list });
        if (res) return res;
        this.sql.exec('UPDATE chats SET list_name = ? WHERE id = ?', view.name, chat.id);
      }
      return json({ chat: this.chatFor(this.guestChat(share, guest), 'g', share) }, 200, guestCookie(key));
    }

    const chat = this.guestChat(share, guest);
    if (!chat) return json({ error: 'not found' }, 404);
    return this.chatAction(req, chat, 'g', what, body, share);
  }

  guestChat(share, guest) {
    const row = this.sql.exec('SELECT account FROM shares WHERE id = ?', share).toArray()[0];
    // While the link works, find the chat with whoever owns it. A block counts on all their lists.
    if (row) return this.sql.exec('SELECT * FROM chats WHERE account = ? AND guest = ? ORDER BY blocked DESC LIMIT 1', row.account, guest).toArray()[0];
    // After sharing stops, only people who already chatted through this link can get back in.
    return this.sql.exec('SELECT c.* FROM chats c JOIN chat_links k ON k.chat = c.id WHERE k.share = ? AND k.guest = ?', share, guest).toArray()[0];
  }

  accountBehind(share, guest) {
    return (this.sql.exec('SELECT account FROM shares WHERE id = ?', share).toArray()[0] || this.guestChat(share, guest))?.account;
  }

  // ---------- what changed ----------

  lastChange(share) {
    return this.sql.exec('SELECT MAX(id) AS n FROM changes WHERE share = ?', share).one().n || 0;
  }

  changesSince(share, id) {
    const rows = this.sql.exec('SELECT item, before, after FROM changes WHERE share = ? AND id > ? ORDER BY id', share, id).toArray();
    return netChanges(rows.map((r) => ({ item: r.item, before: JSON.parse(r.before), after: JSON.parse(r.after) })));
  }

  logChanges(share, was, now, host) {
    const at = Date.now();
    const add = (item, before, after) => this.sql.exec('INSERT INTO changes (share, item, before, after, at) VALUES (?, ?, ?, ?, ?)',
      share, item, JSON.stringify(before ?? null), JSON.stringify(after ?? null), at);
    let changed = false;
    if (was.name !== now.name) { add('', { name: was.name }, { name: now.name }); changed = true; }
    for (const item of new Set([...Object.keys(was.items), ...Object.keys(now.items)])) {
      const a = Object.hasOwn(was.items, item) ? was.items[item] : null;
      const b = Object.hasOwn(now.items, item) ? now.items[item] : null;
      if (!sameItem(a, b)) { add(item, a, b); changed = true; }
    }
    if (!changed) return;
    this.sql.exec('DELETE FROM changes WHERE share = ? AND id <= (SELECT id FROM changes WHERE share = ? ORDER BY id DESC LIMIT 1 OFFSET ?)', share, share, MAX_CHANGES);
    if (!this.sql.exec('SELECT 1 FROM watchers WHERE share = ? LIMIT 1', share).toArray().length) return;
    // Wait for the editing to pause, so ten edits make one notification. Never longer than five waits.
    const wait = Number(this.env.NOTIFY_DELAY_MS) || 20_000;
    this.sql.exec(`INSERT INTO dirty (share, first, due, host) VALUES (?, ?, ?, ?)
      ON CONFLICT (share) DO UPDATE SET due = MIN(excluded.due, first + ?)`, share, at, at + wait, host, wait * 5);
  }

  /** What this person hasn't seen yet. Somebody new starts with nothing to catch up on. */
  news(req, share, guest) {
    const last = this.lastChange(share);
    const row = this.sql.exec('SELECT seen FROM visits WHERE share = ? AND guest = ?', share, guest).toArray()[0];
    const at = this.nudgedAt(share);
    if (row) {
      const read = this.sql.exec('SELECT at FROM nudges_seen WHERE share = ? AND guest = ?', share, guest).toArray()[0]?.at || 0;
      return { upTo: last, changes: this.changesSince(share, row.seen), nudge: at > read ? at : 0 };
    }
    if (!this.tooFast(req, 'visit:', 20)) {
      this.sql.exec('INSERT INTO visits (share, guest, seen) VALUES (?, ?, ?)', share, guest, last);
      if (at) this.sql.exec('INSERT OR REPLACE INTO nudges_seen (share, guest, at) VALUES (?, ?, ?)', share, guest, at);
    }
    return { upTo: last, changes: [], nudge: 0 };
  }

  nudgedAt(share) {
    return this.sql.exec('SELECT at FROM nudges WHERE share = ?', share).toArray()[0]?.at || 0;
  }

  /** The bell on a list: tell everyone with its link to come and look. GET says who it would reach. */
  async nudge(req, account, listId, host) {
    const list = this.load(account).doc.lists.find((l) => l.id === listId);
    if (!list?.share) return json({ error: 'not found' }, 404);
    const share = list.share;
    const wait = Math.max(0, this.nudgedAt(share) + NUDGE_WAIT - Date.now());
    const subs = this.sql.exec('SELECT * FROM watchers WHERE share = ?', share).toArray();
    if (req.method === 'GET') return json({ people: new Set(subs.map((s) => s.guest)).size, wait });
    if (req.method !== 'POST') return json({ error: 'not found' }, 404);
    if (wait) return json({ error: 'wait', wait }, 429);
    const at = Date.now();
    this.sql.exec('INSERT OR REPLACE INTO nudges (share, at) VALUES (?, ?)', share, at);
    // Pages that are open now. "chat" keeps older open pages from taking this for a list.
    this.tell('s:' + share, JSON.stringify({ chat: true, nudge: at }));
    const view = this.view(share);
    const sent = await this.notify(subs, 'watchers', host, {
      title: list.kind === 'wish' ? 'Check the updated wish list' : 'Check the new inventory',
      body: view.owner ? `${view.owner}: ${view.name}` : view.name, url: `/s/${share}`, tag: 'nudge-' + share,
    });
    const reached = new Set(subs.filter((s) => sent.has(s.endpoint)).map((s) => s.guest)).size;
    return json({ people: reached, failed: new Set(subs.map((s) => s.guest)).size - reached });
  }

  async nextAlarm() {
    const due = this.sql.exec('SELECT MIN(due) AS t FROM dirty').one().t;
    if (due) await this.ctx.storage.setAlarm(due);
  }

  async alarm() {
    const ready = this.sql.exec('SELECT * FROM dirty WHERE due <= ?', Date.now()).toArray();
    for (const d of ready) {
      this.sql.exec('DELETE FROM dirty WHERE share = ?', d.share);
      const view = this.view(d.share);
      if (!view) continue;
      const last = this.lastChange(d.share);
      const send = [];
      for (const w of this.sql.exec('SELECT * FROM watchers WHERE share = ?', d.share).toArray()) {
        const seen = this.sql.exec('SELECT seen FROM visits WHERE share = ? AND guest = ?', d.share, w.guest).toArray()[0]?.seen || 0;
        const changes = this.changesSince(d.share, Math.max(seen, w.told));
        this.sql.exec('UPDATE watchers SET told = ? WHERE endpoint = ? AND share = ?', last, w.endpoint, d.share);
        if (changes.length) send.push([w, changes]);
      }
      await Promise.all(send.map(([w, changes]) => this.notify([w], 'watchers', d.host, {
        title: `${view.name} was updated`, body: changeText(changes), url: `/s/${d.share}`, tag: 'list-' + d.share,
      })));
    }
    await this.nextAlarm();
  }

  // ---------- chats ----------

  async ownerChats(req, account, chatId, what) {
    if (!chatId) {
      if (req.method !== 'GET') return json({ error: 'not found' }, 404);
      const rows = this.sql.exec('SELECT * FROM chats WHERE account = ? AND blocked = 0 ORDER BY updated DESC', account).toArray();
      return json({ chats: rows.map((c) => this.summary(c)) });
    }
    const chat = this.sql.exec('SELECT * FROM chats WHERE id = ? AND account = ? AND blocked = 0', chatId, account).toArray()[0];
    if (!chat) return json({ error: 'not found' }, 404);
    if (!what && req.method === 'GET') return json({ chat: this.chatFor(chat, 'o') });
    if (req.method !== 'POST') return json({ error: 'not found' }, 404);
    const body = await readBody(req);
    if (!body) return json({ error: 'bad request' }, 400);
    if (what === 'delete') {
      this.sql.exec('DELETE FROM messages WHERE chat = ?', chat.id);
      if (body.block) this.sql.exec('UPDATE chats SET blocked = 1 WHERE id = ?', chat.id);
      else {
        this.sql.exec('DELETE FROM chat_links WHERE chat = ?', chat.id);
        this.sql.exec('DELETE FROM chats WHERE id = ?', chat.id);
      }
      this.tellChat(chat);
      return json({ ok: true });
    }
    return this.chatAction(req, chat, 'o', what, body);
  }

  chatAction(req, chat, who, what, body, share) {
    if (what === 'read') {
      const last = this.sql.exec('SELECT MAX(id) AS n FROM messages WHERE chat = ?', chat.id).one().n || 0;
      const upTo = Math.min(last, Number.isInteger(body.upTo) ? body.upTo : 0);
      const col = who === 'o' ? 'read_owner' : 'read_guest';
      this.sql.exec(`UPDATE chats SET ${col} = MAX(${col}, ?) WHERE id = ?`, upTo, chat.id);
      return json({ ok: true });
    }
    if (what === 'msg') {
      const text = String(body.text ?? '').replace(/\r/g, '').trim().slice(0, 1000);
      const cid = typeof body.cid === 'string' && /^[a-z0-9]{8,32}$/.test(body.cid) ? body.cid : null;
      if (!text || !cid) return json({ error: 'bad request' }, 400);
      if (chat.blocked) return json({ error: 'closed' }, 403);
      const res = this.say(req, chat, who, 'text', text, who + cid);
      if (res) return res;
      return json({ chat: this.chatFor(chat, who, share) });
    }
    return json({ error: 'not found' }, 404);
  }

  /** Add a message and let the other side know. Returns a response only when it was refused. */
  say(req, chat, who, kind, text, cid, { item = null, price = null, list = null } = {}) {
    // A retry after a dropped connection must not post twice.
    if (this.sql.exec('SELECT id FROM messages WHERE chat = ? AND cid = ?', chat.id, cid).toArray().length) return null;
    if (this.tooFast(req, 'msg:', 40)) return json({ error: 'slow down' }, 429);
    const n = this.sql.exec('SELECT COUNT(*) AS n FROM messages WHERE chat = ?', chat.id).one().n;
    if (n >= MAX_MESSAGES) return json({ error: 'full' }, 409);
    const now = Date.now();
    this.sql.exec('INSERT INTO messages (chat, who, kind, text, item, price, list, at, cid) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      chat.id, who, kind, text, item, price, list, now, cid);
    this.sql.exec('UPDATE chats SET updated = ? WHERE id = ?', now, chat.id);
    this.tellChat(chat);
    const host = new URL(req.url).host;
    if (who === 'g') {
      const title = kind === 'want' ? `${chat.guest_name} wants one` : chat.guest_name;
      const subs = this.sql.exec('SELECT * FROM subs WHERE account = ?', chat.account).toArray();
      this.ctx.waitUntil(this.notify(subs, 'subs', host, { title, body: text.slice(0, 300), chat: chat.id, url: '/?chat=' + chat.id, tag: 'chat-' + chat.id }));
    } else {
      // They may watch several of these lists on one phone: tell each phone once.
      const rows = this.sql.exec(`SELECT * FROM watchers WHERE guest = ? AND share IN
        (SELECT id FROM shares WHERE account = ? UNION SELECT share FROM chat_links WHERE chat = ?)`, chat.guest, chat.account, chat.id).toArray();
      const subs = [...new Map(rows.map((r) => [r.endpoint, r])).values()];
      const title = this.load(chat.account)?.doc.name || chat.list_name;
      this.ctx.waitUntil(Promise.all(subs.map((sub) => this.notify([sub], 'watchers', host, {
        title, body: text.slice(0, 300), chat: 'open', url: `/s/${sub.share}#chat`, tag: 'chat-' + chat.id,
      }))));
    }
    return null;
  }

  summary(c) {
    const last = this.sql.exec('SELECT who, kind, text, at FROM messages WHERE chat = ? ORDER BY id DESC LIMIT 1', c.id).toArray()[0] || null;
    const unread = this.sql.exec("SELECT COUNT(*) AS n FROM messages WHERE chat = ? AND who = 'g' AND id > ?", c.id, c.read_owner).one().n;
    const wants = this.sql.exec("SELECT item FROM messages WHERE chat = ? AND kind = 'want'", c.id).toArray().map((m) => m.item);
    return { id: c.id, name: c.guest_name, list: c.list_name, updated: c.updated, last, unread, wants };
  }

  /** One chat as one side sees it. Says "mine" instead of who is who. */
  chatFor(c, side, share) {
    // The owner gets the list each item was on. The other side is only told if it's the list they have open.
    const here = side === 'g' ? this.sql.exec('SELECT list FROM shares WHERE id = ?', share).toArray()[0]?.list : null;
    const rows = this.sql.exec('SELECT id, who, kind, text, item, price, list, at FROM messages WHERE chat = ? ORDER BY id', c.id).toArray();
    const read = side === 'o' ? c.read_owner : c.read_guest;
    return {
      id: c.id, name: c.guest_name, list: c.list_name, closed: Boolean(c.blocked),
      unread: rows.filter((m) => m.who !== side && m.id > read).length,
      messages: rows.map(({ who, list, price, ...m }) => ({
        ...m, mine: who === side,
        ...(m.kind !== 'want' ? {} : side === 'o' ? { list, price } : { here: Boolean(here) && list === here }),
      })),
    };
  }

  tellChat(c) {
    this.tell('a:' + c.account, JSON.stringify({ chat: c.id }));
    this.tell(`g:${c.account}:${c.guest}`, '{"chat":true}');
  }

  // ---------- phone notifications ----------

  /** The server makes its own signing key and keeps it in its storage, so no secret is ever in the code. */
  async vapid() {
    const read = () => this.sql.exec("SELECT v FROM meta WHERE k = 'vapid'").toArray()[0];
    if (!read()) {
      const made = JSON.stringify(await newVapid());
      this.sql.exec("INSERT OR IGNORE INTO meta (k, v) VALUES ('vapid', ?)", made);
    }
    return JSON.parse(read().v);
  }

  async pushSettings(req, account) {
    if (req.method === 'GET') return json({ key: (await this.vapid()).pub });
    const body = req.method === 'POST' && await readBody(req);
    if (!body || typeof body.endpoint !== 'string') return json({ error: 'bad request' }, 400);
    if (body.off) {
      this.sql.exec('DELETE FROM subs WHERE endpoint = ? AND account = ?', body.endpoint, account);
      return json({ ok: true });
    }
    if (!allowedEndpoint(body.endpoint, this.env.TEST_PUSH_ORIGIN) || !validKeys(body.p256dh, body.auth)) return json({ error: 'bad request' }, 400);
    this.sql.exec('INSERT OR REPLACE INTO subs (endpoint, account, p256dh, auth) VALUES (?, ?, ?, ?)', body.endpoint, account, body.p256dh, body.auth);
    // Keep the ten newest phones.
    this.sql.exec('DELETE FROM subs WHERE account = ? AND rowid NOT IN (SELECT rowid FROM subs WHERE account = ? ORDER BY rowid DESC LIMIT 10)', account, account);
    return json({ ok: true });
  }

  async notify(subs, table, host, message) {
    const sent = new Set(); // endpoints that took it
    if (!subs.length) return sent;
    const vapid = await this.vapid();
    await Promise.all(subs.map(async (sub) => {
      try {
        const result = await push(vapid, `https://${host}`, sub, message);
        if (result === 'sent') sent.add(sub.endpoint);
        else if (result === 'gone') this.sql.exec(`DELETE FROM ${table} WHERE endpoint = ?`, sub.endpoint);
      } catch (err) { console.warn('push failed', String(err)); }
    }));
    return sent;
  }

  // ---------- lists ----------

  // Nothing is awaited until the edit is saved: an edit is all-or-nothing and edits never interleave.
  async edit(id, key, ops, host) {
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
      for (const s of ended) {
        for (const table of ['changes', 'visits', 'dirty', 'nudges', 'nudges_seen']) this.sql.exec(`DELETE FROM ${table} WHERE share = ?`, s);
        this.sql.exec('DELETE FROM shares WHERE id = ?', s);
      }
      for (const l of after) if (before.has(l.share)) this.logChanges(l.share, JSON.parse(before.get(l.share)), publicView(acct.doc, l), host);
    });
    await this.nextAlarm();

    for (const l of after) {
      const now = viewText(l);
      if (before.get(l.share) !== now) this.tell('s:' + l.share, now);
    }
    for (const s of ended) this.tell('s:' + s, '{"gone":true}');
    this.tell('a:' + id, JSON.stringify({ rev }));
    return json({ doc: acct.doc, rev }, 200, keyCookie(key));
  }

  accept(tags, first) {
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server, tags);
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
