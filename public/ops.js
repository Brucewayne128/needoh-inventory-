// The list rules. Used by the phone (instant updates) and by the server (the real copy),
// so both always agree on what an edit does.

const ITEM = /^[a-z0-9.-]{1,160}$/;
const LIST = /^[a-z0-9]{4,32}$/;
export const MAX_LISTS = 60;
export const MAX_ITEMS = 2000;
export const MAX_SALES = 2000;
export const MAX_PRICE = 1_000_000; // $10,000

export const clean = (s, max) =>
  String(s ?? '').replace(/\p{Cc}/gu, ' ').trim().slice(0, max);

export function newDoc() {
  return {
    name: '',
    sales: [], // private: never part of a shared list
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

  if (op.t === 'saleset' || op.t === 'rmsale') {
    const sale = doc.sales?.find((s) => s.id === op.id);
    if (!sale) return false;
    if (op.t === 'saleset') {
      if (op.to !== undefined) sale.to = clean(op.to, 40);
      if (op.paid !== undefined) sale.paid = Boolean(op.paid);
      if (op.up !== undefined) sale.up = Boolean(op.up);
      return true;
    }
    doc.sales.splice(doc.sales.indexOf(sale), 1);
    const back = op.restock && doc.lists.find((l) => l.id === sale.list);
    if (back) {
      const old = Object.hasOwn(back.items, sale.item) ? back.items[sale.item] : null;
      if (old || Object.keys(back.items).length < MAX_ITEMS) {
        const q = Math.min(999, sale.qty + (old && old.s !== 'sold' ? old.q : 0));
        back.items[sale.item] = { p: sale.p, ...old, q };
        if (back.items[sale.item].p === undefined) delete back.items[sale.item].p;
        if (old?.s === 'sold') delete back.items[sale.item].s;
      }
    }
    return true;
  }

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
      const next = { q };
      const note = op.note === undefined ? old?.n || '' : clean(op.note, 140);
      if (note) next.n = note;
      // Price is in cents. No price means it isn't being sold. A wish list is never for sale.
      if (list.kind !== 'wish') {
        const price = op.price === undefined ? old?.p : op.price;
        if (Number.isInteger(price) && price >= 0 && price <= MAX_PRICE) next.p = price;
        const status = op.status === undefined ? old?.s : op.status;
        if (status === 'pending' || status === 'sold') next.s = status;
      }
      list.items[op.item] = next;
      return true;
    }
    case 'sale': {
      // Record who it went to and take it off the list, in one step.
      const old = typeof op.item === 'string' && Object.hasOwn(list.items, op.item) ? list.items[op.item] : null;
      doc.sales ??= [];
      if (!old || old.s === 'sold' || list.kind === 'wish' || doc.sales.length >= MAX_SALES) return false;
      if (typeof op.id !== 'string' || !LIST.test(op.id) || doc.sales.some((s) => s.id === op.id)) return false;
      const want = Math.floor(Number(op.qty));
      if (!(want >= 1)) return false;
      const qty = Math.min(want, old.q);
      const sale = { id: op.id, item: op.item, list: list.id, to: clean(op.to, 40), qty, at: Number.isSafeInteger(op.at) ? op.at : 0, paid: false, up: false };
      if (Number.isInteger(op.price) && op.price >= 0 && op.price <= MAX_PRICE) sale.p = op.price;
      if (typeof op.chat === 'string' && /^[A-Za-z0-9]{16}$/.test(op.chat)) sale.chat = op.chat;
      doc.sales.push(sale);
      if (qty < old.q) { old.q -= qty; if (old.s === 'pending') delete old.s; } else old.s = 'sold';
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

/** Can somebody press "I want it" on this? */
export const forSale = (item) => Boolean(item) && item.p !== undefined && item.s !== 'sold';

export const money = (cents) => (cents === 0 ? 'Free' : `$${(cents / 100).toFixed(2)}`);

export const countItems = (list) =>
  Object.values(list.items).reduce((n, i) => n + (i.s === 'sold' ? 0 : i.q), 0);
