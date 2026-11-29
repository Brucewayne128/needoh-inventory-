// Shared by the app and by the page friends see.

/** h('button.big', {onclick}, 'text', child) -> element. Text is never treated as HTML. */
export function h(tag, props, ...kids) {
  const [name, ...classes] = tag.split('.');
  const el = document.createElement(name);
  if (classes.length) el.className = classes.join(' ');
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value' || k === 'disabled') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat(3).filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

const ICONS = {
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  back: 'M15 5l-7 7 7 7',
  next: 'M9 5l7 7-7 7',
  close: 'M6 6l12 12M18 6L6 18',
  check: 'M5 13l4.5 4.5L19 7',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  share: 'M12 15V3M8 7l4-4 4 4M6 11H5v10h14V11h-1',
  grid: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
  box: 'M4 8l8-4 8 4v9l-8 4-8-4zM4 8l8 4 8-4M12 12v9',
  heart: 'M12 20C5 15 3 12 3 8.5A4.5 4.5 0 0 1 12 7a4.5 4.5 0 0 1 9 1.5C21 12 19 15 12 20z',
  lists: 'M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01',
  chat: 'M4 5h16v11H10l-5 4v-4H4z',
  send: 'M12 19V5M6 11l6-6 6 6',
  bell: 'M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 21h4',
  tag: 'M3 12V4h8l10 10-7 7zM7.5 8h.01',
  gear: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 4.5v5M9 14.5v5',
};
export function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}

const COLORS = {
  blue: '#2f8cff', green: '#35c759', orange: '#ff8a1f', pink: '#ff4fa3', purple: '#9250f0',
  yellow: '#ffd52e', red: '#f2383f', teal: '#1fc7c1', turquoise: '#1fc7c1', aqua: '#4fd8e8', black: '#26242b',
  white: '#ffffff', gold: '#d9a92c', silver: '#b9bec7', clear: '#e6f2f7', glow: '#c9f7a0',
  magenta: '#e5249b', lavender: '#c3a3ff', rainbow: 'rainbow', brown: '#8a5a38', gray: '#8f8f98', grey: '#8f8f98',
};
/** A color dot made from the color words in a style name, or null when there are none. */
export function swatch(name) {
  const found = [...new Set((name.toLowerCase().match(/[a-z]+/g) || []).map((w) => Object.hasOwn(COLORS, w) ? COLORS[w] : null).filter(Boolean))];
  if (!found.length) return null;
  const dot = h('span.dot', { 'aria-hidden': 'true' });
  if (found.includes('rainbow')) dot.style.background = 'conic-gradient(#f2383f,#ffd52e,#35c759,#2f8cff,#9250f0,#f2383f)';
  else if (found.length === 1) dot.style.background = found[0];
  else {
    const step = 100 / found.length;
    dot.style.background = `linear-gradient(135deg, ${found.map((c, i) => `${c} ${i * step}% ${(i + 1) * step}%`).join(', ')})`;
  }
  return dot;
}

export function photo(type) {
  return type.photo
    ? h('span.photo', null, h('img', { src: type.photo, alt: '', loading: 'lazy', decoding: 'async' }))
    : h('span.photo.none', { 'aria-hidden': 'true' }, h('span', null, 'No photo'));
}

export async function loadCatalog() {
  const res = await fetch('/catalog.json');
  if (!res.ok) throw new Error('catalog');
  const { types } = await res.json();
  const items = new Map();
  for (const type of types) {
    for (const style of type.styles) items.set(style.id, { type, style });
    type.text = [type.name, type.note, type.season, ...type.styles.map((s) => s.name)].join(' ').toLowerCase();
  }
  return { types, items };
}

export const matches = (text, query) =>
  query.toLowerCase().split(/\s+/).every((w) => text.includes(w));

/** Turn {itemId: {q,n}} into catalog-ordered groups: [{type, rows: [{id, name, q, n}]}] */
export function groupItems(catalog, items, query = '') {
  const groups = [];
  const left = new Set(Object.keys(items));
  for (const type of catalog.types) {
    const rows = [];
    for (const s of type.styles) {
      if (!left.delete(s.id)) continue;
      const it = items[s.id];
      const text = `${type.name} ${type.season} ${s.name} ${it.n || ''}`.toLowerCase();
      if (!query || matches(text, query)) rows.push({ id: s.id, name: s.name, ...it });
    }
    if (rows.length) groups.push({ type, rows });
  }
  // Renamed or removed from the spreadsheet since it was added: still show it.
  for (const id of left) {
    const [t, s = ''] = id.split('.');
    const nice = (x) => x.replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase());
    if (!query || matches(`${nice(t)} ${nice(s)}`.toLowerCase(), query)) {
      groups.push({ type: { id: t, name: nice(t), styles: [] }, rows: [{ id, name: s === 'one' ? '' : nice(s), ...items[id] }] });
    }
  }
  return groups;
}

/** A web socket that keeps reconnecting while the page is visible. */
export function live(path, onMessage, onStatus = () => {}) {
  let ws = null, timer = null, beat = null, tries = 0, stopped = false;
  const open = () => {
    clearTimeout(timer);
    if (stopped || document.hidden || (ws && ws.readyState < 2)) return;
    const sock = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${path}`);
    ws = sock;
    let alive = true;
    sock.onopen = () => {
      tries = 0;
      onStatus(true);
      clearInterval(beat);
      beat = setInterval(() => {
        if (!alive) { sock.close(); drop(); return; }
        alive = false;
        sock.send('ping');
      }, 20_000);
    };
    sock.onmessage = (e) => {
      alive = true;
      if (e.data !== 'pong') onMessage(JSON.parse(e.data));
    };
    const drop = () => {
      if (ws !== sock) return;
      ws = null;
      clearInterval(beat);
      onStatus(false);
      if (!stopped) timer = setTimeout(open, Math.min(15_000, 500 * 2 ** tries++));
    };
    sock.onclose = drop;
  };
  const wake = () => {
    if (document.hidden) return;
    // iOS freezes sockets in the background without saying so: start a fresh one.
    const old = ws;
    ws = null;
    clearInterval(beat);
    old?.close();
    tries = 0;
    open();
  };
  document.addEventListener('visibilitychange', wake);
  addEventListener('online', wake);
  open();
  return () => {
    stopped = true;
    clearTimeout(timer);
    clearInterval(beat);
    document.removeEventListener('visibilitychange', wake);
    removeEventListener('online', wake);
    ws?.close();
  };
}
