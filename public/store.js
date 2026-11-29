// Keeps your lists on the phone, sends edits to the server, and picks up edits made on your other devices.
import { applyOp, newDoc } from '/ops.js';
import { live } from '/common.js';

const ABC = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const read = (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage full or off */ } };

function newKey() {
  return [...crypto.getRandomValues(new Uint8Array(20))].map((b) => ABC[b % 32]).join('');
}
/** Accept a code however it was typed: spaces, dashes, lower case, O for 0. */
export function readCode(text) {
  const key = text.toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  return /^[0-9A-HJKMNP-TV-Z]{20}$/.test(key) ? key : null;
}
export const showCode = (key) => key.match(/.{5}/g).join('-');

export const store = {
  key: null, doc: newDoc(), synced: true, error: '',
  onchange: () => {}, onproblem: () => {}, onchat: () => {},
};
let base = newDoc();   // last copy the server confirmed
let rev = 0;
let queue = [];        // edits the server hasn't confirmed
let sending = null;
let timer = null;
let tries = 0;
let stopLive = null;

function rebuild() {
  store.doc = structuredClone(base);
  for (const op of queue) applyOp(store.doc, op);
  store.synced = queue.length === 0;
  write('nd_state', { key: store.key, base, rev, queue });
  store.onchange();
}

async function call(path, options = {}) {
  const res = await fetch(path, { ...options, headers: { 'X-Key': store.key, ...options.headers } });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

export async function start() {
  const saved = read('nd_state');
  if (saved?.key && saved.base) {
    ({ base, rev, queue } = saved);
    store.key = saved.key;
    rebuild();
    pull();
  } else {
    // Nothing on this phone. Safari may have cleared it, so ask the server who we are first.
    const res = await fetch('/api/me');
    if (res.status === 200) {
      const me = await res.json();
      store.key = me.key; base = me.doc; rev = me.rev;
    } else if (res.status === 404) {
      store.key = newKey();
    } else throw new Error('server');
    rebuild();
  }
  if (rev) connect();
  if (queue.length) flush();
  addEventListener('online', () => { tries = 0; flush(); });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) flush(); else { tries = 0; flush(); pull(); }
  });
  // Another tab of the app on this same phone.
  addEventListener('storage', (e) => {
    if (e.key !== 'nd_state') return;
    const other = read('nd_state');
    if (other && other.key !== store.key) location.reload();
    else pull();
  });
}

function connect() {
  stopLive?.();
  stopLive = live('/api/live', (msg) => {
    if (msg.chat) store.onchat(msg.chat);
    else if (msg.rev > rev && !sending) pull();
  });
}

/** Talk to the server as this phone's account. */
export async function api(path, body) {
  let out;
  try {
    out = await call(path, body ? { method: 'POST', body: JSON.stringify(body) } : { cache: 'no-store' });
  } catch { throw new Error('No connection. Try again.'); }
  if (out.status === 200) return out.body;
  const err = new Error({ 'slow down': 'That’s a lot at once. Wait a minute and try again.', full: 'This chat is full.', closed: 'This chat is closed.' }[out.body.error] || 'That didn’t work. Try again.');
  err.status = out.status;
  throw err;
}

/** Make sure the server has an account for this phone (it makes one at the first edit). */
export async function ensureAccount() {
  if (rev === 0) edit({ t: 'name', name: store.doc.name });
  return flush();
}

async function pull() {
  const key = store.key;
  try {
    const { status, body } = await call('/api/me', { cache: 'no-store' });
    if (status === 200 && key === store.key && body.rev > rev) { base = body.doc; rev = body.rev; rebuild(); }
  } catch { /* offline: keep showing what we have */ }
}

/** Make an edit. Shows at once, saves in the background. */
export function edit(...ops) {
  queue.push(...ops);
  rebuild();
  clearTimeout(timer);
  timer = setTimeout(flush, 350);
}

export async function flush() {
  clearTimeout(timer);
  if (sending) { await sending; }
  if (!queue.length) return true;
  if (sending) return sending;
  sending = send();
  const ok = await sending;
  sending = null;
  if (ok && queue.length) return flush();
  return ok;
}

async function send() {
  const batch = queue.slice(0, 400);
  try {
    const { status, body } = await call('/api/ops', {
      method: 'POST', keepalive: true, body: JSON.stringify({ ops: batch }),
    });
    if (status === 200) {
      const first = rev === 0;
      queue.splice(0, batch.length);
      base = body.doc; rev = body.rev; tries = 0;
      store.error = '';
      rebuild();
      if (first) connect(); // the server now knows this phone
      return true;
    }
    if (status === 400 || status === 413) {
      queue.splice(0, batch.length);
      rebuild();
      store.onproblem('That change couldn’t be saved.');
      return false;
    }
    throw new Error('status ' + status);
  } catch {
    store.error = 'Not saved to the server yet. Will keep trying.';
    store.onchange();
    timer = setTimeout(flush, Math.min(30_000, 2000 * 2 ** tries++));
    return false;
  }
}

/** Switch this phone to another code. Returns an error message or ''. */
export async function useCode(text) {
  const key = readCode(text);
  if (!key) return 'That code doesn’t look right. It has 20 letters and numbers.';
  if (key === store.key) return 'This phone already uses that code.';
  if (!(await flush())) return 'Couldn’t save this phone’s lists first. Check your connection.';
  let res;
  try { res = await fetch('/api/me', { headers: { 'X-Key': key } }); } catch { return 'No connection. Try again.'; }
  if (res.status === 404) return 'No lists found for that code.';
  if (!res.ok) return 'The server had a problem. Try again.';
  const me = await res.json();
  store.key = me.key; base = me.doc; rev = me.rev; queue = [];
  rebuild();
  connect();
  return '';
}

export const newListId = () =>
  [...crypto.getRandomValues(new Uint8Array(12))].map((b) => 'abcdefghijklmnopqrstuvwxyz234567'[b % 32]).join('');
