import { h, icon, swatch, photo, loadCatalog, groupItems, live } from '/common.js';
import { countItems, forSale, money } from '/ops.js';
import { openChat } from '/chat.js';
import { describe } from '/changes.js';

const $ = (id) => document.getElementById(id);
const shareId = location.pathname.split('/')[2] || '';
const base = `/api/share/${shareId}`;
let list = null;
let gone = false;
let chat = null;       // this person's chat about this list, once they've asked for something
let chatWindow = null;
let stopLive = null;
let guest = null;
let newest = 0;         // ignore chat answers that arrive out of order
try { guest = localStorage.getItem('nd_guest'); } catch { /* private mode */ }
const openedFromNote = location.hash === '#chat';
// Opened from the Home Screen: pick up the key Safari handed over.
const handed = /^#k=([0-9A-HJKMNP-TV-Z]{20})$/.exec(location.hash)?.[1];
if (handed && !guest) keepGuest(handed);
if (location.hash) history.replaceState(null, '', location.pathname);
let news = { upTo: 0, changes: [], nudge: 0 };
let newsTurn = 0;
let pushOn = false;

const canPush = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const installed = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
const isPhone = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Mac/.test(navigator.platform));
// iPhones only allow notifications from a Home Screen page, and only Safari-style browsers can make one.
const needsHome = isPhone && !installed;
const inApp = needsHome && !/Safari\//.test(navigator.userAgent);
const canAsk = needsHome || canPush;
const blocked = () => !needsHome && canPush && Notification.permission === 'denied';
const ABC = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
function keepGuest(key) {
  guest = key;
  try { localStorage.setItem('nd_guest', key); } catch { /* private mode: the cookie still works */ }
}

const catalog = await loadCatalog().catch(() => null);
$('search').addEventListener('input', render);
$('chat').append(icon('chat'));
$('chat').onclick = showChat;

if (!catalog || !shareId) {
  $('view').replaceChildren(h('p.empty', null, catalog ? 'This link isn’t complete. Ask for it again.' : 'Couldn’t load. Check your connection and reload.'));
} else {
  await loadChat();
  if (!guest) {
    // First time here. The cookie had nothing either, so make a key and save it on the server's cookie.
    keepGuest([...crypto.getRandomValues(new Uint8Array(20))].map((b) => ABC[b % 32]).join(''));
    await loadChat();
  }
  // Only now does the Home Screen icon know which key to carry.
  const tag = document.querySelector('link[rel="manifest"]');
  if (tag) { const fresh = tag.cloneNode(); fresh.href = base + '/manifest'; tag.replaceWith(fresh); }
  connect();
  loadNews();
  drawNotify();
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { loadChat(); loadNews(); } });
  if (openedFromNote) showChat();
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', async (e) => { if (e.data?.chat) { await loadChat(); showChat(); } });
    navigator.serviceWorker.register('/sw.js').then(() => syncPush(false)).then(drawNotify).catch(() => {}).finally(() => setTimeout(offerNotify, 1200));
  } else setTimeout(offerNotify, 1200);
}

function connect() {
  stopLive?.();
  stopLive = live(`${base}/live`, (msg) => {
    if (msg.nudge) { loadNews(); return; }
    if (msg.chat) { loadChat(); return; }
    const changed = list !== null;
    if (msg.gone) { gone = true; list = null; news.changes = []; news.nudge = 0; } else { gone = false; list = msg; }
    if (changed && list) loadNews();
    render();
  }, (on) => {
    $('status').textContent = gone ? '' : on ? 'Live' : 'Reconnecting…';
    $('status').classList.toggle('on', on && !gone);
  });
}

// ---------- what changed ----------

async function loadNews() {
  const turn = ++newsTurn;
  try {
    const next = await call('/news');
    if (turn === newsTurn) { news = next; drawNews(); }
  } catch { /* shown next time */ }
}
function drawNews() {
  if ((!news.changes.length && !news.nudge) || gone) { $('news').replaceChildren(); return; }
  const nameOf = (id) => {
    const known = catalog.items.get(id);
    return known ? [known.type.name, known.style.name].filter(Boolean).join(', ') : id.replace(/[.-]/g, ' ');
  };
  const n = news.changes.length;
  $('news').replaceChildren(h('section.notice', null,
    news.nudge > 0 && h('p.nudge', null, icon('bell'), h('strong', null, list?.kind === 'wish' ? 'Check the updated wish list!' : 'Check the new inventory!')),
    n > 0 && h('h2', null, `This list was updated (${n} change${n === 1 ? '' : 's'})`),
    n > 0 && h('ul.news', null, news.changes.map((c) => h('li', null,
      c.item && h('strong', null, nameOf(c.item)),
      describe(c).map((line) => h('span', null, line))))),
    h('button.button.main', { onclick: () => {
      call('/seen', { upTo: news.upTo, nudge: news.nudge || 0 }).catch(() => {});
      newsTurn++;
      news = { upTo: news.upTo, changes: [], nudge: 0 };
      drawNews();
    } }, 'Got it')));
}

// ---------- notifications ----------

function drawNotify() {
  const show = (...kids) => $('notify').replaceChildren(...kids);
  if (gone || !canAsk) return show();
  if (pushOn) {
    return show(h('div.notify-on', null, icon('bell'), h('p.grow', null, 'Pop-ups are on for this list.'),
      h('button.chip', { onclick: async (e) => {
        const button = e.currentTarget;
        button.disabled = true;
        try { await stopPush(); drawNotify(); } catch (err) { button.disabled = false; alertSheet(err.message); }
      } }, 'Turn off')));
  }
  if (blocked()) return show(h('p.sub.notify-off', null, 'Notifications are blocked for this page. Allow them in your phone’s settings to get pop-ups when this list changes.'));
  show(h('button.button.main', { onclick: askNotify }, icon('bell'), 'Get a pop-up when this list changes'));
}

/** Once per list, offer pop-ups without being asked. Home Screen pages have their own memory, so they ask again. */
function offerNotify() {
  if (gone || !list || !canAsk || pushOn || blocked() || chatWindow || document.querySelector('dialog[open]')) return;
  const seen = 'nd_offer_' + shareId;
  try {
    if (localStorage.getItem(seen)) return;
    localStorage.setItem(seen, '1');
  } catch { return; /* can't remember the answer, so don't nag */ }
  askNotify();
}
function askNotify() {
  if (needsHome) {
    smallSheet('Get a pop-up when this list changes',
      h('p', null, 'iPhones only allow pop-ups from the Home Screen. It takes a few taps:'),
      h('ol.steps', null,
        inApp && h('li', null, 'Open this page in Safari.'),
        h('li', null, 'Tap the Share button. If you don’t see it, tap ••• first.'),
        h('li', null, 'Tap “Add to Home Screen”, then “Add”.'),
        h('li', null, 'Open the list from your Home Screen.'),
        h('li', null, 'Tap “Turn on pop-ups” and allow notifications.')));
    return;
  }
  const problem = h('p.sub', { role: 'alert' });
  const dlg = smallSheet('Get a pop-up when this list changes?', h('div.stack', null,
    h('p', null, 'Your phone will tell you what changed, even when this page is closed.'),
    h('button.button.main', { onclick: async (e) => {
      const button = e.currentTarget;
      button.disabled = true;
      problem.textContent = '';
      try {
        const answer = await Notification.requestPermission();
        if (answer === 'granted') {
          await syncPush(true);
          const reg = await navigator.serviceWorker.ready;
          reg.showNotification('Pop-ups are on', { body: `You’ll hear when ${list?.name || 'this list'} changes.`, icon: '/icon-180.png', tag: 'list-' + shareId, data: { url: location.pathname } }).catch(() => {});
        }
        if (answer === 'default') { button.disabled = false; return; }
        drawNotify();
        dlg.remove();
      } catch { problem.textContent = 'Couldn’t turn on pop-ups. Try again.'; button.disabled = false; }
    } }, 'Turn on pop-ups'),
    h('button.button', { onclick: () => dlg.remove() }, 'Not now'), problem));
}
async function stopPush() {
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  if (sub) await call('/push', { endpoint: sub.endpoint, off: true });
  try { localStorage.removeItem('nd_watch_' + shareId); } catch { /* private mode */ }
  pushOn = false;
}
async function syncPush(make) {
  if (!canPush || Notification.permission !== 'granted') return;
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  // Permission covers the whole site, so only watch lists this person asked to watch.
  let watching = false;
  try { watching = localStorage.getItem('nd_watch_' + shareId) === '1'; } catch { /* private mode */ }
  if (!make && !watching) return;
  if (!sub) {
    const { key } = await call('/push');
    sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  }
  const { endpoint, keys } = sub.toJSON();
  await call('/push', { endpoint, p256dh: keys.p256dh, auth: keys.auth });
  try { localStorage.setItem('nd_watch_' + shareId, '1'); } catch { /* private mode */ }
  pushOn = true;
}

// ---------- chat ----------

async function call(path, body) {
  let res;
  try {
    res = await fetch(base + path, {
      method: body ? 'POST' : 'GET', cache: 'no-store',
      headers: guest ? { 'X-Guest': guest } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch { throw new Error('No connection. Try again.'); }
  const data = await res.json().catch(() => ({}));
  if (res.ok) return data;
  throw new Error({
    unavailable: 'Sorry, this isn’t available anymore.',
    'own list': 'This is your own list. Open it on another phone to try this button.',
    closed: 'This chat is closed.',
    'slow down': 'That’s a lot at once. Wait a minute and try again.',
    full: 'This chat is full.',
  }[data.error] || 'That didn’t work. Try again.');
}

async function loadChat() {
  const turn = ++newest;
  try {
    const data = await call('/chat');
    if (turn !== newest) return; // a newer answer is on its way
    if (data.key) keepGuest(data.key);
    setChat(data.chat);
  } catch { /* try again on the next change */ }
}
function setChat(next) {
  chat = next;
  $('chat').hidden = !chat;
  $('chat').classList.toggle('unread', Boolean(chat?.unread) && !chatWindow);
  $('chat').setAttribute('aria-label', chat?.unread ? `Chat, ${chat.unread} new` : 'Chat');
  if (chatWindow) { if (chat) chatWindow.update(chat); else chatWindow.close(); }
  render();
}
function showChat() {
  if (!chat || chatWindow) return;
  chatWindow = openChat(chat, {
    title: list?.owner || chat.list,
    send: async (text, cid) => { newest++; const d = await call('/msg', { text, cid }); setChat(d.chat); return d.chat; },
    item: (m) => {
      const s = m.here && list?.items[m.item]?.s;
      return s ? { label: s === 'sold' ? 'Sold out' : 'Pending' } : null;
    },
    read: (upTo) => call('/read', { upTo }).catch(() => {}),
    onclose: () => { chatWindow = null; loadChat(); },
  });
  $('chat').classList.remove('unread');
}

async function want(item, button) {
  if (!chat) return askName(item);
  button.disabled = true;
  try { await sendWant(item); } catch (err) { alertSheet(err.message); }
  button.disabled = false;
}
async function sendWant(item, name) {
  const first = !chat;
  newest++;
  const data = await call('/want', { item, name });
  setChat(data.chat);
  if (first) connect(); // so new messages arrive live
  showChat();
}

function smallSheet(title, ...body) {
  const dlg = h('dialog', { 'aria-label': title },
    h('div.sheet-head', null, h('div.grow', null, h('h2', null, title)),
      h('button.round', { 'aria-label': 'Close', onclick: () => dlg.remove() }, icon('close'))),
    h('div.sheet-body', null, ...body));
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
  return dlg;
}
const alertSheet = (text) => smallSheet(text);

function askName(item) {
  const name = h('input.field', { id: 'name', maxlength: 30, autocomplete: 'given-name', placeholder: 'Your first name' });
  const problem = h('p.sub', { role: 'alert' });
  const button = h('button.button.main', null, 'I want it');
  const dlg = smallSheet('Who’s asking?', h('form.stack', {
    onsubmit: async (e) => {
      e.preventDefault();
      if (!name.value.trim()) { problem.textContent = 'Type your name first.'; name.focus(); return; }
      button.disabled = true;
      problem.textContent = '';
      try {
        await sendWant(item, name.value.trim());
        dlg.remove();
      } catch (err) { problem.textContent = err.message; button.disabled = false; }
    },
  },
    h('p.sub', null, 'This opens a chat so you can work out the details. Use this same phone to come back to it.'),
    h('div', null, h('label.label', { for: 'name' }, 'Your name'), name), problem, button));
  name.focus();
}

// ---------- list ----------

function render() {
  chatWindow?.refresh();
  if (gone) {
    drawNews();
    drawNotify();
    $('title').textContent = 'Not shared anymore';
    document.title = 'NeeDoh list';
    $('count').textContent = '';
    $('status').textContent = '';
    $('status').classList.remove('on');
    $('search').hidden = true;
    $('view').replaceChildren(h('p.empty', null, chat ? 'This list isn’t shared anymore. Your chat is still here.' : 'The owner stopped sharing this list.'));
    return;
  }
  if (!list) return;
  const title = list.owner ? `${list.owner}: ${list.name}` : list.name;
  $('title').textContent = title;
  document.title = title;
  const n = countItems(list);
  $('count').textContent = `${n} NeeDoh${n === 1 ? '' : 's'}`;
  $('search').hidden = Object.keys(list.items).length < 8;
  const query = $('search').hidden ? '' : $('search').value.trim();
  const groups = groupItems(catalog, list.items, query);
  if (!groups.length) {
    $('view').replaceChildren(h('p.empty', null, query ? `Nothing matches “${query}”.` : 'Nothing on this list yet.'));
    return;
  }
  const asked = new Set((chat?.messages || []).filter((m) => m.kind === 'want' && m.here).map((m) => m.item));
  $('view').replaceChildren(...groups.map(({ type, rows }) =>
    h('section.group', null,
      h('div.group-head', null, photo(type), h('div', null, h('h2', null, type.name), type.season && h('p.sub', null, type.season))),
      rows.map((r) => h(r.s === 'sold' ? 'div.row.sold' : 'div.row', null,
        swatch(r.name),
        h('div.grow', null,
          h('span.row-name', null, r.name || 'One style'),
          r.n && h('p.sub', null, r.n),
          (r.p !== undefined || r.s) && h('p.price-line', null,
            r.p !== undefined && h('span.price', null, money(r.p)),
            r.s === 'pending' && h('span.tag.pending', null, 'Pending'),
            r.s === 'sold' && h('span.tag', null, 'Sold out'))),
        r.s !== 'sold' && h('span.qty', null, `×${r.q}`),
        forSale(r) && !chat?.closed && (asked.has(r.id)
          ? h('button.want.asked', { onclick: showChat }, 'Chat')
          : h('button.want', { 'aria-label': `I want it: ${type.name} ${r.name}`, onclick: (e) => want(r.id, e.currentTarget) }, 'I want it')))))));
}
