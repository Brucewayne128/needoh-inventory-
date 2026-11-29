// The list rules. Used by the phone (instant updates) and by the server (the real copy),
// so both always agree on what an edit does.

const ITEM = /^[a-z0-9.-]{1,160}$/;
const LIST = /^[a-z0-9]{4,32}$/;
export const MAX_LISTS = 60;
export const MAX_ITEMS = 2000;

export const clean = (s, max) =>
  String(s ?? '').replace(/\p{Cc}/gu, ' ').trim().slice(0, max);

export function newDoc() {
  return {
    name: '',
    lists: [
      { id: 'have', kind: 'have', name: 'My inventory', share: null, items: {} },
      { id: 'wish', kind: 'wish', name: 'Wish list', share: null, items: {} },
    ],
  };
}

/** Apply one edit in place. Returns false when the edit makes no sense and was ignored. */
export function applyOp(doc, op, newShareId) {
  if (!op || typeof op !== 'object') return false;
  if (op.t === 'name') { doc.name = clean(op.name, 30); return true; }

  if (op.t === 'mklist') {
    const name = clean(op.name, 40);
    if (typeof op.list !== 'string' || !LIST.test(op.list) || !name) return false;
    if (doc.lists.length >= MAX_LISTS || doc.lists.some((l) => l.id === op.list)) return false;
    doc.lists.push({ id: op.list, kind: 'custom', name, share: null, items: {} });
    return true;
  }

  const list = doc.lists.find((l) => l.id === op.list);
  if (!list) return false;

  switch (op.t) {
    case 'set': {
      if (typeof op.item !== 'string' || !ITEM.test(op.item)) return false;
      const q = Math.floor(Number(op.qty));
      if (!Number.isFinite(q) || q > 999) return false;
      if (q <= 0) { delete list.items[op.item]; return true; }
      const old = Object.hasOwn(list.items, op.item) ? list.items[op.item] : null;
      if (!old && Object.keys(list.items).length >= MAX_ITEMS) return false;
      const note = op.note === undefined ? old?.n || '' : clean(op.note, 140);
      list.items[op.item] = note ? { q, n: note } : { q };
      return true;
    }
    case 'rename': {
      const name = clean(op.name, 40);
      if (list.kind !== 'custom' || !name) return false;
      list.name = name;
      return true;
    }
    case 'rmlist':
      if (list.kind !== 'custom') return false;
      doc.lists.splice(doc.lists.indexOf(list), 1);
      return true;
    case 'share':
      if (!newShareId) return true; // the phone waits for the server to make the link
      if (!list.share) list.share = newShareId();
      return true;
    case 'unshare':
      list.share = null;
      return true;
  }
  return false;
}

/** What somebody with a share link may see: one list, nothing else. */
export const publicView = (doc, list) => ({
  owner: doc.name, name: list.name, kind: list.kind, items: list.items,
});

export const countItems = (list) =>
  Object.values(list.items).reduce((n, i) => n + i.q, 0);
