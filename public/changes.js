// Works out what changed on a shared list and says it in words.
import { money } from './ops.js';

const parts = ['q', 'p', 's', 'n'];
export const sameItem = (a, b) => (!a || !b ? !a && !b : parts.every((k) => a[k] === b[k]));

/** Many small edits in, one before/after per item out. Edits that cancel out disappear. */
export function netChanges(rows) {
  const net = new Map();
  for (const r of rows) {
    const had = net.get(r.item);
    if (had) had.after = r.after;
    else net.set(r.item, { item: r.item, before: r.before, after: r.after });
  }
  return [...net.values()].filter((c) => (c.item ? !sameItem(c.before, c.after) : c.before?.name !== c.after?.name));
}

/** One change as a list of short sentences. Item '' is the list's own name. */
export function describe({ item, before, after }) {
  if (!item) return [`List name changed from “${before.name}” to “${after.name}”`];
  const extra = (i) => [`×${i.q}`, i.p !== undefined && money(i.p), i.s === 'pending' && 'pending', i.s === 'sold' && 'sold out'].filter(Boolean).join(', ');
  if (!before) return [`Added: ${extra(after)}`];
  if (!after) return ['Removed from the list'];
  const out = [];
  if (before.s !== after.s) out.push(after.s === 'sold' ? 'Now sold out' : after.s === 'pending' ? 'Now pending' : 'Available again');
  if (before.p !== after.p) {
    if (after.p === undefined) out.push(`Price removed (was ${money(before.p)})`);
    else out.push(before.p === undefined ? `Price set to ${money(after.p)}` : `Price changed from ${money(before.p)} to ${money(after.p)}`);
  }
  if (before.q !== after.q) out.push(`Quantity changed from ${before.q} to ${after.q}`);
  if (before.n !== after.n) out.push(after.n ? (before.n ? `Note changed to “${after.n}”` : `Note added: “${after.n}”`) : 'Note removed');
  return out;
}
