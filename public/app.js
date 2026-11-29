import { h, icon, swatch, photo, loadCatalog, groupItems } from '/common.js';
import { countItems, money, MAX_PRICE } from '/ops.js';
import { store, start, edit, flush, api, ensureAccount, useCode, showCode, newListId } from '/store.js';
import { openChat } from '/chat.js';
import { makeIndex, search, sortStyles } from '/search.js';

const $ = (id) => document.getElementById(id);
const view = $('view');
const toastBox = $('toast');
let catalog;
let index;                 // for searching every NeeDoh
let tab = 'browse';        // browse | have | wish | lists | chats | sold
let openList = null;       // a custom list opened from the Lists tab
let target = 'have';       // the list the Browse sheet adds to
let season = 'All';
let owned = 'all';         // all | have | missing
let refreshSheet = null;   // redraws the open sheet after an edit
let saleFilter = 'open';   // open | done | all
let chats = [];
let chatWindow = null;
const queries = { browse: '', list: '' };
const scrolls = {};

const getList = (id) => store.doc.lists.find((l) => l.id === id);
const itemOf = (list, item) => (list && Object.hasOwn(list.items, item) ? list.items[item] : null);
const qtyOf = (list, item) => { const it = itemOf(list, item); return it && it.s !== 'sold' ? it.q : 0; };
const itemName = (id) => {
  const known = catalog.items.get(id);
  return known ? [known.type.name, known.style.name].filter(Boolean).join(', ') : id.replace(/[.-]/g, ' ');
};
const unread = () => chats.reduce((n, c) => n + c.unread, 0);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

$('back').append(icon('back'));
$('settings').append(icon('gear'));
$('bell').append(icon('bell'));
$('back').onclick = () => go('lists');
$('settings').onclick = openSettings;
$('bell').onclick = openBell;

const TABS = [['browse', 'NeeDohs', 'grid'], ['have', 'Inventory', 'box'], ['wish', 'Wish list', 'heart'], ['lists', 'My lists', 'lists'], ['chats', 'Chats', 'chat'], ['sold', 'Sold', 'tag']];
$('tabs').append(...TABS.map(([id, label, ic]) => h('button', { 'data-tab': id, onclick: () => { if (id === 'browse' && tab !== 'browse') target = 'have'; go(id); } }, icon(ic), label)));

const place = () => `${tab}/${openList || ''}`;
function go(next, list = null) {
  scrolls[place()] = scrollY;
  const same = tab === next && openList === list;
  if (!same) queries.list = '';
  tab = next; openList = list;
  render(true);
  scrollTo(0, same ? 0 : scrolls[place()] || 0);
}

// ---------- pages ----------

function render(full) {
  if (!catalog) return;
  if (openList && !getList(openList)) { openList = null; full = true; }
  if (!getList(target)) target = 'have';
  for (const b of $('tabs').children) {
    if (b.dataset.tab === tab) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  }
  $('back').hidden = !openList;
  const list = openList ? getList(openList) : getList(tab);
  $('bell').hidden = !list;
  $('title').textContent = list ? list.name : { lists: 'My lists', chats: 'Chats', sold: 'Sold' }[tab] || 'All NeeDohs';
  const n = unread();
  const chatTab = $('tabs').querySelector('[data-tab=chats]');
  chatTab.toggleAttribute('data-unread', n > 0);
  chatTab.dataset.count = n > 99 ? '99+' : n;
  chatTab.setAttribute('aria-label', n ? `Chats, ${n} new` : 'Chats');
  if (tab === 'browse') drawBrowse(full);
  else if (tab === 'chats') drawChats();
  else if (tab === 'sold') drawSold();
  else if (list) drawList(list, full);
  else drawLists();
  refreshSheet?.();
  chatWindow?.refresh();
}

// The search box is kept between redraws so typing is never interrupted.
function searchBox(which, label, redraw) {
  return h('input.search', {
    type: 'search', placeholder: label, 'aria-label': label, value: queries[which], enterkeyhint: 'search',
    oninput: (e) => { queries[which] = e.target.value.trim(); redraw(); },
    onkeydown: (e) => { if (e.key === 'Enter') e.target.blur(); },
  });
}
function chips(options, current, pick) {
  return h('div.chips', null, options.map(([id, label]) =>
    h('button.chip', { 'aria-pressed': String(id === current), onclick: () => pick(id) }, label)));
}

function drawBrowse(full) {
  if (full || !$('browse-body')) {
    const box = searchBox('browse', 'Type a name to find it', drawBrowseBody);
    box.id = 'browse-search';
    box.setAttribute('autocorrect', 'off');
    view.replaceChildren(h('div.search-bar', null, box), h('div', { id: 'browse-body' }));
  }
  drawBrowseBody();
}
function drawBrowseBody() {
  const have = getList('have');
  const hasAny = (t) => t.styles.some((s) => qtyOf(have, s.id));
  const seasons = ['All', ...new Set(catalog.types.map((t) => t.season))];
  const types = search(index, queries.browse).filter((t) =>
    (season === 'All' || t.season === season) &&
    (owned === 'all' || (owned === 'have' ? hasAny(t) : t.styles.some((s) => !qtyOf(have, s.id)))));
  const got = [...catalog.items.keys()].filter((id) => qtyOf(have, id)).length;
  const row = (cls) => $('browse-body').querySelector(cls)?.scrollLeft || 0;
  const left = row('.chips');
  $('browse-body').replaceChildren(...[
    chips(seasons.map((s) => [s, s]), season, (s) => { season = s; drawBrowseBody(); }),
    chips([['all', 'Everything'], ['have', 'I have'], ['missing', 'I’m missing']], owned, (o) => { owned = o; drawBrowseBody(); }),
    target !== 'have' && h('p.adding', null, h('span', null, `Adding to ${getList(target).name}`), h('button.chip', { onclick: () => { const t = getList(target); if (t.kind === 'custom') go('lists', t.id); else go(t.id); } }, 'Done')),
    h('p.progress', null, `You have ${got} of ${catalog.items.size} colors and styles.`),
    types.length
      ? h('div.cards', null, types.map((t) => {
          const n = t.styles.filter((s) => qtyOf(have, s.id)).length;
          const total = t.styles.length;
          return h('button.card', { onclick: () => openType(t) },
            photo(t),
            h('span.card-text', null,
              h('span.card-name', null, t.name),
              h(n ? 'span.sub.have' : 'span.sub', null, total === 1 ? (n ? 'Have it' : '1 style') : n ? `${n} of ${total}` : `${total} styles`)));
        }))
      : h('p.empty', null, 'No NeeDohs match.'),
  ].filter(Boolean));
  $('browse-body').querySelector('.chips').scrollLeft = left;
}

function drawList(list, full) {
  const tag = 'list-' + list.id;
  if (full || view.firstElementChild?.id !== tag) {
    const body = h('div', { id: 'list-body' });
    const search = searchBox('list', 'Search this list', () => drawListBody(getList(list.id)));
    search.id = 'list-search';
    view.replaceChildren(h('div', { id: tag }, h('div', { id: 'list-top' }), search, body));
  }
  drawListBody(list);
}
function drawListBody(list) {
  const n = countItems(list);
  const kinds = Object.keys(list.items).length;
  $('list-top').replaceChildren(
    h('div.meta', null,
      h('span', null, kinds ? `${plural(n, 'NeeDoh')}, ${plural(kinds, 'style')}` : 'Empty'),
      h(list.share ? 'span.status.on' : 'span.status', null, list.share ? 'Shared' : '')),
    h('div.buttons', null,
      h('button.button.main', { onclick: () => {
        target = list.id;
        queries.browse = '';
        season = 'All'; owned = 'all';
        go('browse');
        scrollTo(0, 0);
        $('browse-search').focus(); // opens the keyboard so you can type the name right away
      } }, icon('plus'), 'Add'),
      h('button.button', { onclick: () => openShare(list.id) }, icon('share'), 'Share'),
      list.kind === 'custom' && h('button.round', { 'aria-label': 'List options', onclick: () => openListOptions(list.id) }, icon('more'))));
  const showSearch = kinds >= 8;
  $('list-search').hidden = !showSearch;
  const query = showSearch ? queries.list : '';
  const groups = groupItems(catalog, list.items, query);
  $('list-body').replaceChildren(...(groups.length ? groups.map(({ type, rows }) =>
    h('section.group', null,
      type.styles.length
        ? h('button.group-head', { onclick: () => { target = list.id; openType(type); } }, photo(type), h('div.grow', null, h('h2', null, type.name), h('p.sub', null, type.season)), icon('next'))
        : h('div.group-head', null, photo(type), h('h2', null, type.name)),
      rows.map((r) => h('div.row', null,
        swatch(r.name),
        h('div.grow', null, h('span.row-name', null, r.name || 'One style'), r.n && h('p.sub', null, r.n),
          list.kind !== 'wish' && h('button.price-line', { 'aria-label': `Price for ${type.name} ${r.name}`, onclick: () => openItem(list.id, r.id) },
            h(r.p === undefined ? 'span.price.unset' : 'span.price', null, r.p === undefined ? 'Set price' : money(r.p)),
            r.s === 'pending' && h('span.tag.pending', null, 'Pending'),
            r.s === 'sold' && h('span.tag', null, 'Sold out'))),
        r.s !== 'sold' && stepper(list.id, r.id, `${type.name} ${r.name}`),
        h('button.dots', { 'aria-label': `More for ${type.name} ${r.name}`, onclick: () => openItem(list.id, r.id) }, icon('more'))))))
    : [h('p.empty', null, query ? `Nothing matches “${query}”.` : 'Nothing here yet. Tap Add to pick some NeeDohs.')]));
}

function drawLists() {
  view.replaceChildren(
    ...store.doc.lists.map((l) => h('button.list-card', { onclick: () => (l.kind === 'custom' ? go('lists', l.id) : go(l.id)) },
      icon(l.kind === 'have' ? 'box' : l.kind === 'wish' ? 'heart' : 'lists'),
      h('div.grow', null, h('h2', null, l.name), h('p.sub', null, plural(countItems(l), 'NeeDoh') + (l.share ? ' · Shared' : ''))),
      icon('next'))),
    h('button.button.main', { onclick: () => newList((id) => go('lists', id)) }, icon('plus'), 'New list'));
}

function stepper(listId, itemId, label) {
  const q = qtyOf(getList(listId), itemId);
  const set = (d) => () => {
    const now = qtyOf(getList(listId), itemId);
    const op = { t: 'set', list: listId, item: itemId, qty: Math.max(0, Math.min(999, now + d)) };
    if (itemOf(getList(listId), itemId)?.s === 'sold') op.status = null; // back in stock
    edit(op);
  };
  return h(q ? 'div.stepper.on' : 'div.stepper', null,
    h('button', { 'aria-label': `Remove one ${label}`, disabled: !q, onclick: set(-1) }, icon('minus')),
    h('output', null, String(q)),
    h('button', { 'aria-label': `Add one ${label}`, disabled: q >= 999, onclick: set(1) }, icon('plus')));
}

// ---------- sheets ----------

let closeSheet = () => {};
function sheet(title, draw, head) {
  closeSheet();
  const body = h('div.sheet-body');
  const dlg = h('dialog', { 'aria-label': title },
    h('div.sheet-head', null, head, h('div.grow', null, h('h2', null, title)),
      h('button.round', { 'aria-label': 'Close', onclick: () => dlg.finish() }, icon('close'))),
    body);
  const redraw = () => { const y = body.scrollTop; draw(body, dlg); body.scrollTop = y; };
  // Done right away rather than in the 'close' event, which browsers may delay.
  const hooks = [];
  let finished = false;
  dlg.whenClosed = (fn) => hooks.push(fn);
  dlg.finish = () => {
    if (finished) return;
    finished = true;
    if (dlg.contains(toastBox)) document.body.append(toastBox);
    if (dlg.open) dlg.close();
    dlg.remove();
    if (refreshSheet === redraw) refreshSheet = null;
    hooks.forEach((fn) => fn());
  };
  dlg.addEventListener('close', dlg.finish); // Escape key
  dlg.addEventListener('click', (e) => {
    if (e.target !== dlg) return;
    if (e.clientY < dlg.getBoundingClientRect().top) dlg.finish();
  });
  closeSheet = dlg.finish;
  document.body.append(dlg);
  redraw();
  dlg.showModal();
  refreshSheet = redraw;
  return dlg;
}

function openType(type) {
  const head = photo(type);
  const styles = sortStyles(type.styles, tab === 'browse' ? queries.browse : '');
  const dlg = sheet(type.name, (body) => {
    const left = body.querySelector('.chips')?.scrollLeft || 0;
    const options = store.doc.lists.map((l) => {
      const n = type.styles.reduce((sum, s) => sum + qtyOf(l, s.id), 0);
      return [l.id, n ? `${l.name} (${n})` : l.name];
    });
    const bar = chips([...options, ['+', '+ New list']], target, (id) => {
      if (id === '+') newList((made) => { target = made; openType(type); }, () => openType(type));
      else { target = id; refreshSheet(); }
    });
    body.replaceChildren(
      type.note ? h('p.sub', null, type.note) : '',
      bar,
      h('section.group', null, styles.map((s) => h('div.row', null,
        swatch(s.name),
        h('div.grow', null, h('span.row-name', null, s.name || 'One style')),
        stepper(target, s.id, `${type.name} ${s.name}`)))));
    bar.scrollLeft = left;
  }, head);
  dlg.querySelector('.chip[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest', inline: 'center' });
}

function openItem(listId, itemId) {
  const known = catalog.items.get(itemId);
  const list = getList(listId);
  const it = list?.items[itemId];
  if (!it) return;
  const name = known ? [known.type.name, known.style.name].filter(Boolean).join(', ') : itemId;
  const dlg = sheet(name, () => {});
  refreshSheet = null; // the note box must not be redrawn while typing
  const others = store.doc.lists.filter((l) => l.id !== listId);
  const note = h('input.field', { id: 'note', maxlength: 140, value: it.n || '', placeholder: 'Example: gift from Mom', onkeydown: (e) => { if (e.key === 'Enter') saveAndClose(); } });
  let done = false;
  const current = () => getList(listId)?.items[itemId];
  const transfer = (to, move) => {
    const now = current();
    if (!now) return dlg.finish();
    const text = note.value.trim();
    const there = getList(to);
    if (!save()) return;
    const ops = [{ t: 'set', list: to, item: itemId, qty: Math.min(999, qtyOf(there, itemId) + (move ? now.q : 1)), note: text || there.items[itemId]?.n || '' }];
    if (itemOf(there, itemId)?.s === 'sold') ops[0].status = null;
    const p = current()?.p;
    if (p !== undefined && itemOf(there, itemId)?.p === undefined) ops[0].price = p;
    if (move && now.s === 'pending') ops[0].status = 'pending';
    if (move) ops.push({ t: 'set', list: listId, item: itemId, qty: 0 });
    done = move;
    edit(...ops);
    toast(`${move ? 'Moved to' : 'Added one to'} ${there.name}`);
    dlg.finish();
  };
  const sells = list.kind !== 'wish';
  const price = h('input.field', { id: 'price', inputmode: 'decimal', autocomplete: 'off', placeholder: 'No price', value: it.p === undefined ? '' : (it.p / 100).toFixed(2) });
  const problem = h('p.sub', { role: 'alert' });
  price.addEventListener('input', () => { problem.textContent = ''; });
  const status = h('div.chips.flat');
  const drawStatus = () => status.replaceChildren(...[[null, 'Available'], ['pending', 'Pending'], ['sold', 'Sold']].map(([id, label]) =>
    h('button.chip', { 'aria-pressed': String((current()?.s || null) === id), onclick: () => setStatus(id) }, label)));
  const setStatus = (id) => {
    const now = current();
    if (!now || (now.s || null) === id) return;
    if (id === 'sold') { if (save()) openSale(listId, itemId); return; }
    edit({ t: 'set', list: listId, item: itemId, qty: now.q, status: id });
    drawStatus();
  };
  if (sells) drawStatus();
  // Save the note and price. Returns false when the price can't be understood.
  const save = () => {
    const now = current();
    if (done || !now) return true;
    const op = { t: 'set', list: listId, item: itemId, qty: now.q };
    if (note.value.trim() !== (now.n || '')) op.note = note.value.trim();
    const cents = sells ? readPrice(price.value) : null;
    const bad = cents === undefined;
    if (sells && !bad && cents !== (now.p ?? null)) op.price = cents;
    if (op.note !== undefined || op.price !== undefined) edit(op);
    problem.textContent = bad ? 'Type a price like 5 or 5.50.' : '';
    return !bad;
  };
  // The other lists are chosen by tapping, so moving is never more than two taps.
  const pick = (move) => {
    if (!save()) return;
    dlg.querySelector('.sheet-body').replaceChildren(h('div.stack', null,
      h('p.sub', null, move ? `Move all ${current()?.q || 0} to which list?` : 'Add one to which list?'),
      others.map((l) => h('button.button', { onclick: () => transfer(l.id, move) }, l.name))));
  };
  const saveAndClose = () => { if (save()) { done = true; dlg.finish(); } };
  dlg.querySelector('.sheet-body').replaceChildren(h('div.stack', null,
    sells && h('div', null,
      h('label.label', { for: 'price' }, 'Price each'),
      h('div.money', null, h('span', { 'aria-hidden': 'true' }, '$'), price),
      problem,
      h('p.sub', null, 'On a shared list, anything with a price gets an “I want it” button. Leave it empty if it’s not for sale. Type 0 for free.')),
    sells && status,
    h('div', null,
      h('label.label', { for: 'note' }, 'Note'), note,
      h('p.sub', null, list.share ? 'This list is shared, so people with the link see this note.' : 'If you share this list, people with the link see this note.')),
    h('button.button.main', { onclick: saveAndClose }, 'Done'),
    h('button.button', { disabled: it.s === 'sold', onclick: () => pick(true) }, 'Move to another list'),
    h('button.button', { onclick: () => pick(false) }, 'Also add to another list'),
    h('button.button.danger', { onclick: () => { done = true; edit({ t: 'set', list: listId, item: itemId, qty: 0 }); dlg.finish(); } }, 'Remove from this list')));
  dlg.whenClosed(() => {
    save();
  });
}

/** Text to cents. null = empty, undefined = not a price. */
function readPrice(text) {
  const t = text.trim().replace(/^\$/, '').replace(',', '.');
  if (!t) return null;
  if (!/^(\d+(\.\d{0,2})?|\.\d{1,2})$/.test(t)) return undefined;
  const cents = Math.round(Number(t) * 100);
  return cents <= MAX_PRICE ? cents : undefined;
}

// ---------- sold ----------

function openSale(listId, itemId, chat, wantPrice) {
  const list = getList(listId);
  const it = itemOf(list, itemId);
  if (!it) return;
  const dlg = sheet('Sold: ' + itemName(itemId), () => {});
  refreshSheet = null;
  const to = h('input.field', { id: 'sold-to', maxlength: 40, placeholder: 'Name', autocomplete: 'off', value: chat?.name || '' });
  const each = it.p ?? wantPrice;
  const price = h('input.field', { id: 'sold-price', inputmode: 'decimal', autocomplete: 'off', placeholder: 'No price', value: each == null ? '' : (each / 100).toFixed(2) });
  const problem = h('p.sub', { role: 'alert' });
  let qty = 1;
  const count = h('output', null, '1');
  const minus = h('button', { type: 'button', 'aria-label': 'Fewer', disabled: true, onclick: () => setQty(qty - 1) }, icon('minus'));
  const plus = h('button', { type: 'button', 'aria-label': 'More', disabled: it.q === 1, onclick: () => setQty(qty + 1) }, icon('plus'));
  const left = h('p.sub');
  const setQty = (n) => {
    qty = Math.max(1, Math.min(it.q, n));
    count.textContent = qty;
    minus.disabled = qty === 1;
    plus.disabled = qty === it.q;
    left.textContent = qty === it.q ? 'The list will say Sold out.' : `${it.q - qty} will be left on the list.`;
  };
  setQty(1);
  const asked = [...new Set(chats.filter((c) => c.wants.includes(itemId)).map((c) => c.name))];
  dlg.querySelector('.sheet-body').replaceChildren(h('form.stack', {
    onsubmit: (e) => {
      e.preventDefault();
      const cents = readPrice(price.value);
      if (cents === undefined) { problem.textContent = 'Type a price like 5 or 5.50.'; return; }
      edit({ t: 'sale', id: newListId(), list: listId, item: itemId, qty, to: to.value.trim(), price: cents, at: Date.now(), chat: chat?.id });
      dlg.finish();
      toast('Added to Sold');
    },
  },
    h('div', null, h('label.label', { for: 'sold-to' }, 'Who bought it?'), to,
      !chat && asked.length > 0 && h('div.chips.flat', null, asked.map((n) => h('button.chip', { type: 'button', onclick: () => { to.value = n; } }, n)))),
    it.q > 1 && h('div.line', null, h('span.label.grow', null, 'How many?'), h('div.stepper', null, minus, count, plus)),
    left,
    h('div', null, h('label.label', { for: 'sold-price' }, 'Price each'), h('div.money', null, h('span', { 'aria-hidden': 'true' }, '$'), price), problem),
    h('p.sub', null, 'Only you can see names and sales.'),
    h('button.button.main', null, 'Save to Sold'),
    h('button.button', { type: 'button', onclick: () => { edit({ t: 'set', list: listId, item: itemId, qty: it.q, status: 'sold' }); dlg.finish(); } }, 'Just mark it sold out')));
}

function drawSold() {
  const sales = [...(store.doc.sales || [])].reverse();
  const total = (list) => list.reduce((n, s) => n + (s.p || 0) * s.qty, 0);
  const dollars = (cents) => `$${(cents / 100).toFixed(2)}`;
  const isDone = (s) => s.paid && s.up;
  const open = sales.filter((s) => !isDone(s));
  const shown = saleFilter === 'all' ? sales : saleFilter === 'open' ? open : sales.filter(isDone);
  view.replaceChildren(
    sales.length ? h('div.meta', null,
      h('span', null, `Sold ${dollars(total(sales))}`),
      h('span', null, `Not paid yet ${dollars(total(sales.filter((s) => !s.paid)))}`)) : '',
    chips([['open', `To finish (${open.length})`], ['done', `Done (${sales.length - open.length})`], ['all', 'All']], saleFilter, (f) => { saleFilter = f; drawSold(); }),
    ...(shown.length ? shown.map((s) => {
      const known = catalog.items.get(s.item);
      return h('section.group', null,
        h('div.group-head', null,
          photo(known?.type || {}),
          h('div.grow', null,
            h('h2', null, itemName(s.item)),
            h('p', null, s.to ? `To ${s.to}` : 'No name'),
            h('p.sub', null, [s.p === undefined ? `×${s.qty}` : s.qty > 1 ? `${s.qty} × ${money(s.p)}` : money(s.p), s.at ? new Date(s.at).toLocaleDateString([], { month: 'short', day: 'numeric' }) : ''].filter(Boolean).join(' · '))),
          h('button.dots', { 'aria-label': `More for ${itemName(s.item)}`, onclick: () => openSaleOptions(s.id) }, icon('more'))),
        h('div.checks', null, [['paid', 'Paid'], ['up', 'Picked up']].map(([key, label]) =>
          h('button.check', { 'aria-pressed': String(s[key]), onclick: () => edit({ t: 'saleset', id: s.id, [key]: !s[key] }) },
            h('span.tick', null, s[key] && icon('check')), label))));
    }) : [h('p.empty', null, sales.length ? 'Nothing here.' : 'When you mark something sold, it shows up here. Only you can see this.')]));
}

function openSaleOptions(id) {
  const sale = store.doc.sales.find((s) => s.id === id);
  if (!sale) return;
  const dlg = sheet(itemName(sale.item), () => {});
  refreshSheet = null;
  const to = h('input.field', { id: 'sale-to', maxlength: 40, value: sale.to, placeholder: 'Name', autocomplete: 'off', onkeydown: (e) => { if (e.key === 'Enter') dlg.finish(); } });
  let gone = false;
  const remove = (restock) => { gone = true; edit({ t: 'rmsale', id, restock }); dlg.finish(); toast(restock ? 'Put back on the list' : 'Removed'); };
  let sure = false;
  dlg.querySelector('.sheet-body').replaceChildren(h('div.stack', null,
    h('div', null, h('label.label', { for: 'sale-to' }, 'Who bought it?'), to),
    h('button.button.main', { onclick: () => dlg.finish() }, 'Done'),
    getList(sale.list) && h('button.button', { onclick: () => remove(true) }, 'Undo sale and put it back'),
    h('button.button.danger', { onclick: (e) => { if (sure) remove(false); else { sure = true; e.currentTarget.textContent = 'Tap again to remove it for good'; } } }, 'Remove from Sold')));
  dlg.whenClosed(() => { if (!gone && to.value.trim() !== sale.to) edit({ t: 'saleset', id, to: to.value.trim() }); });
}

// ---------- chats ----------

let chatTurn = 0;
async function loadChats() {
  const turn = ++chatTurn;
  const key = store.key;
  try {
    const data = await api('/api/chats');
    if (turn !== chatTurn || key !== store.key) return;
    chats = data.chats;
  } catch (err) {
    if (err.status !== 404 || turn !== chatTurn) return;
    chats = []; // nothing saved on the server yet
  }
  const n = unread();
  if (n) navigator.setAppBadge?.(n).catch(() => {}); else navigator.clearAppBadge?.().catch(() => {});
  render(false);
}

function drawChats() {
  view.replaceChildren(
    notifyCard() || '',
    ...(chats.length ? chats.map((c) => h('button.list-card', { onclick: () => showChat(c.id) },
      h('div.grow', null,
        h('h2', null, c.name),
        h('p.sub', null, c.list),
        c.last && h(c.unread ? 'p.preview.new' : 'p.preview', null, `${c.last.who === 'o' ? 'You: ' : ''}${c.last.kind === 'want' ? 'Wants ' : ''}${c.last.text}`)),
      c.unread ? h('span.count', { 'aria-label': `${c.unread} new` }, String(c.unread)) : icon('next')))
    : [h('p.empty', null, 'No chats yet. When somebody taps “I want it” on a list you shared, the chat opens here.')]));
}

async function showChat(id) {
  if (chatWindow?.chatId === id) return;
  let chat;
  try { ({ chat } = await api('/api/chats/' + id)); } catch (err) {
    toast(err.status === 404 ? 'That chat is gone.' : err.message);
    return;
  }
  closeSheet();
  chatWindow?.close();
  const win = openChat(chat, {
    title: chat.name,
    send: async (text, cid) => (await api(`/api/chats/${id}/msg`, { text, cid })).chat,
    item: (m) => wantStatus(chat, m),
    read: (upTo) => api(`/api/chats/${id}/read`, { upTo }).then(loadChats).catch(() => {}),
    options: () => { win.close(); openChatOptions(chat); },
    onclose: () => { if (chatWindow === win) chatWindow = null; loadChats(); },
  });
  chatWindow = win;
}

const statusName = (s) => (s === 'sold' ? 'Sold out' : s === 'pending' ? 'Pending' : 'Available');

/** How an "I want it" in a chat stands now. */
function wantStatus(chat, m) {
  const it = itemOf(getList(m.list), m.item);
  const sale = (store.doc.sales || []).findLast((s) => s.chat === chat.id && s.item === m.item && s.list === m.list);
  return {
    label: sale ? `Sold to ${sale.to || chat.name}` : it ? statusName(it.s) : 'Not on the list now',
    tap: it && it.s !== 'sold' ? () => openWant(chat, m) : null,
  };
}

function openWant(chat, m) {
  const mark = (dlg, status) => {
    const it = itemOf(getList(m.list), m.item);
    if (it) edit({ t: 'set', list: m.list, item: m.item, qty: it.q, status });
    dlg.finish();
  };
  sheet(itemName(m.item), (body, dlg) => {
    const list = getList(m.list);
    const it = itemOf(list, m.item);
    if (!it) return dlg.finish();
    const sold = it.s === 'sold';
    body.replaceChildren(h('div.stack', null,
      h('p.sub', null, [`${list.name}`, it.p !== undefined && money(it.p), !sold && `×${it.q}`, statusName(it.s)].filter(Boolean).join(' · ')),
      !sold && it.s !== 'pending' && h('button.button', { onclick: () => mark(dlg, 'pending') }, 'Mark pending'),
      !sold && h('button.button.main', { onclick: () => {
        // Only one left: it goes straight to Sold. More than one: ask how many.
        if (it.q > 1) { openSale(m.list, m.item, chat, m.price); return; }
        edit({ t: 'sale', id: newListId(), list: m.list, item: m.item, qty: 1, to: chat.name, price: it.p ?? m.price, at: Date.now(), chat: chat.id });
        dlg.finish();
        toast(`Sold to ${chat.name}. It’s in Sold.`);
      } }, `Mark sold to ${chat.name}`),
      it.s === 'pending' && h('button.button', { onclick: () => mark(dlg, null) }, 'Make available again'),
      sold && h('p', null, 'This is sold out. To undo it, open the Sold tab or change it on the list.')));
  });
}

function openChatOptions(chat) {
  const dlg = sheet(chat.name, () => {});
  refreshSheet = null;
  const button = (label, sureLabel, block) => {
    let sure = false;
    return h('button.button.danger', { onclick: async (e) => {
      const b = e.currentTarget;
      if (!sure) { sure = true; b.textContent = sureLabel; return; }
      try {
        await api(`/api/chats/${chat.id}/delete`, { block });
        dlg.finish();
        toast('Chat deleted');
        loadChats();
      } catch (err) { toast(err.message); }
    } }, label);
  };
  dlg.querySelector('.sheet-body').replaceChildren(h('div.stack', null,
    button('Delete chat', 'Tap again to delete it for both of you', false),
    button('Block and delete', 'Tap again to block them and delete the chat', true)));
}

async function onChat(id) {
  loadChats();
  const win = chatWindow;
  if (win?.chatId === id) {
    try {
      const { chat } = await api('/api/chats/' + id);
      if (chatWindow === win) win.update(chat);
    } catch (err) { if (err.status === 404 && chatWindow === win) win.close(); }
  } else if (tab !== 'chats') {
    const before = unread();
    setTimeout(() => { if (unread() > before) toast('New message in Chats'); }, 800);
  }
}

// ---------- notifications ----------

const canPush = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const installed = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
const isPhone = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Mac/.test(navigator.platform));
let pushOn = false;

function notifyCard() {
  if (pushOn) return null;
  if (isPhone && !installed) {
    return h('section.notice', null,
      h('h2', null, 'Get notified on this iPhone'),
      h('p', null, 'iPhones only allow notifications from apps on the Home Screen:'),
      h('ol', null,
        h('li', null, 'Copy your private code in Settings.'),
        h('li', null, 'In Safari, tap Share, then Add to Home Screen.'),
        h('li', null, 'Open NeeDoh from the Home Screen. Paste the code in Settings if your lists aren’t there.'),
        h('li', null, 'Come back to Chats and turn on notifications.')));
  }
  if (!canPush) return null;
  if (Notification.permission === 'denied') {
    return h('section.notice', null, h('h2', null, 'Notifications are off'), h('p', null, 'Turn them on for NeeDoh in your phone’s Settings, under Notifications.'));
  }
  const button = h('button.button.main', { onclick: async () => {
    button.disabled = true;
    try {
      // Safari only shows its question straight after a tap, so ask before anything else.
      if ((await Notification.requestPermission()) === 'granted') { await ensureAccount(); await syncPush(true); toast('Notifications are on'); }
    } catch { toast('Couldn’t turn on notifications. Try again.'); }
    render(false);
    button.disabled = false;
  } }, 'Turn on notifications');
  return h('section.notice', null, h('h2', null, 'Know when somebody wants one'), button);
}

/** Point this phone's notifications at the account it's using now. */
async function syncPush(make) {
  if (!canPush || Notification.permission !== 'granted') return;
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub && !make) return;
  if (!sub) {
    const { key } = await api('/api/push');
    sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  }
  const { endpoint, keys } = sub.toJSON();
  await api('/api/push', { endpoint, p256dh: keys.p256dh, auth: keys.auth });
  pushOn = true;
}

function startChats() {
  store.onchat = onChat;
  loadChats();
  document.addEventListener('visibilitychange', () => { if (!document.hidden) loadChats(); });
  const opened = new URLSearchParams(location.search).get('chat');
  if (opened !== null) {
    history.replaceState(null, '', '/');
    go('chats');
    if (opened) showChat(opened);
  }
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.addEventListener('message', (e) => {
    go('chats');
    if (e.data?.chat) showChat(e.data.chat);
  });
  navigator.serviceWorker.register('/sw.js').then(() => syncPush(false)).then(() => render(false)).catch(() => {});
}

function askName(title, button, value, then, cancelled) {
  const dlg = sheet(title, () => {});
  refreshSheet = null;
  let saved = false;
  const input = h('input.field', { maxlength: 40, value, 'aria-label': 'List name', placeholder: 'Example: Not for sale', autocomplete: 'off' });
  dlg.querySelector('.sheet-body').replaceChildren(h('form.stack', {
    onsubmit: (e) => {
      e.preventDefault();
      const name = input.value.trim();
      if (!name) { input.focus(); return; }
      saved = true;
      dlg.finish();
      then(name);
    },
  }, input, h('button.button.main', null, button)));
  dlg.whenClosed(() => { if (!saved) cancelled?.(); });
  input.focus();
}
function newList(then, cancelled) {
  askName('New list', 'Make list', '', (name) => {
    const id = newListId();
    edit({ t: 'mklist', list: id, name });
    if (getList(id)) then(id);
    else toast('You’ve reached the limit of 60 lists.');
  }, cancelled);
}

function openListOptions(id) {
  let sure = false;
  sheet(getList(id).name, (body, dlg) => {
    const list = getList(id);
    if (!list) return dlg.finish();
    body.replaceChildren(h('div.stack', null,
      h('button.button', { onclick: () => askName('Rename list', 'Save', list.name, (name) => edit({ t: 'rename', list: id, name })) }, 'Rename'),
      h('button.button.danger', {
        onclick: () => {
          if (!sure) { sure = true; refreshSheet(); return; }
          dlg.finish();
          edit({ t: 'rmlist', list: id });
          toast('List deleted');
        },
      }, sure ? 'Tap again to delete it for good' : 'Delete list')));
  });
}

function openShare(id) {
  let busy = false;
  let failed = '';
  sheet('Share ' + getList(id).name, (body, dlg) => {
    const list = getList(id);
    if (!list) return dlg.finish();
    if (!list.share) {
      body.replaceChildren(h('div.stack', null,
        h('p', null, 'You’ll get a link to this one list. People who open it can look, but can’t change anything or see your other lists. It updates on their screen whenever you edit it.'),
        failed && h('p.sub', null, failed),
        h('button.button.main', {
          disabled: busy,
          onclick: async () => {
            busy = true; failed = '';
            edit({ t: 'share', list: id });
            const ok = await flush();
            busy = false;
            if (!ok) failed = 'No connection right now. The link will appear here when you’re back online.';
            refreshSheet?.();
          },
        }, busy ? 'Making link…' : 'Make a link')));
      return;
    }
    const link = `${location.origin}/s/${list.share}`;
    const text = list.kind === 'wish' ? `My NeeDoh wish list: ${link}` : `My NeeDoh list “${list.name}”: ${link}`;
    body.replaceChildren(h('div.stack', null,
      h('p', null, 'Anyone with this link can see this list, live. They can’t change it.'),
      h('p.code', null, link),
      h('a.button.main', { href: 'sms:&body=' + encodeURIComponent(text) }, 'Text this list'),
      navigator.share && h('button.button', { onclick: () => navigator.share({ text }).catch(() => {}) }, icon('share'), 'Share another way'),
      h('button.button', { onclick: () => copy(link, 'Link copied') }, 'Copy link'),
      h('a.button', { href: link, target: '_blank', rel: 'noopener' }, 'See what they see'),
      h('button.button.danger', { onclick: () => { edit({ t: 'unshare', list: id }); toast('Link turned off'); } }, 'Stop sharing')));
  });
}

// The bell: tell everyone with this list's link to come and look.
function openBell() {
  const id = openList || tab;
  if (!getList(id)) return;
  let info = null;
  let problem = '';
  let busy = false;
  const dlg = sheet('Tell people to check this list?', (body, box) => {
    const list = getList(id);
    if (!list) return box.finish();
    if (!list.share) {
      body.replaceChildren(h('div.stack', null,
        h('p', null, 'Nobody has a link to this list yet. Share it first.'),
        h('button.button.main', { onclick: () => openShare(id) }, icon('share'), 'Share')));
      return;
    }
    const minutes = info?.wait ? Math.ceil(info.wait / 60000) : 0;
    const who = !info ? 'Checking…'
      : info.people ? `${info.people === 1 ? '1 person' : info.people + ' people'} with pop-ups on will get a notification now. Everyone else with the link sees the message when they open the list.`
        : 'Nobody has pop-ups on for this list yet. People with the link will see the message when they open the list.';
    body.replaceChildren(h('div.stack', null,
      h('p', null, list.kind === 'wish' ? 'It says “Check the updated wish list”.' : 'It says “Check the new inventory”.'),
      !minutes && h('p.sub', null, who),
      minutes > 0 && h('p.sub', null, `You just sent one. You can send another in ${plural(minutes, 'minute')}.`),
      h('button.button.main', { disabled: busy || !info || minutes > 0, onclick: send }, icon('bell'), busy ? 'Sending…' : 'Send'),
      h('p.sub', { role: 'alert' }, problem)));
  });
  async function look() {
    problem = '';
    try {
      if (!(await flush())) throw new Error('No connection. Try again.');
      info = await api('/api/nudge/' + id);
    } catch (err) { problem = err.message; }
    if (dlg.isConnected) refreshSheet?.();
  }
  async function send() {
    if (busy) return;
    busy = true; problem = '';
    refreshSheet?.();
    try {
      await flush();
      const { people, failed } = await api('/api/nudge/' + id, {});
      dlg.finish();
      toast(people ? `Sent to ${people === 1 ? '1 person' : people + ' people'}${failed ? `. ${failed} didn’t go through` : ''}` : failed ? 'The notification didn’t go through. They’ll see it when they open the list.' : 'Sent. They’ll see it when they open the list.');
    } catch (err) {
      busy = false;
      await look();
      if (err.status !== 429) problem = err.message;
      if (dlg.isConnected) refreshSheet?.();
    }
  }
  if (getList(id).share) look();
}

function openSettings() {
  const dlg = sheet('Settings', () => {});
  refreshSheet = null;
  const name = h('input.field', { id: 'me', maxlength: 30, value: store.doc.name, placeholder: 'Optional', autocomplete: 'off', onkeydown: (e) => { if (e.key === 'Enter') e.target.blur(); } });
  const code = h('input.field', { id: 'code', placeholder: 'XXXXX-XXXXX-XXXXX-XXXXX', autocapitalize: 'characters', autocomplete: 'off', autocorrect: 'off', spellcheck: 'false' });
  const problem = h('p.sub', { role: 'alert' });
  const saveName = () => { if (name.value.trim() !== store.doc.name) edit({ t: 'name', name: name.value }); };
  name.addEventListener('change', saveName);
  dlg.whenClosed(() => { saveName(); });
  dlg.querySelector('.sheet-body').replaceChildren(h('div.stack', null,
    h('p.sub', null, store.synced ? 'Everything is saved.' : store.error || 'Saving…'),
    h('div', null, h('label.label', { for: 'me' }, 'Your name on shared lists'), name),
    h('hr'),
    h('div', null,
      h('span.label', null, 'Your private code'),
      h('p.sub', null, 'Save this somewhere safe. It brings your lists back on a new phone, and it lets a second phone edit the same lists. Don’t give it to people who should only look.')),
    h('p.code', null, showCode(store.key)),
    h('button.button', { onclick: () => copy(showCode(store.key), 'Code copied') }, 'Copy code'),
    h('hr'),
    h('form.stack', {
      onsubmit: async (e) => {
        e.preventDefault();
        problem.textContent = 'Checking…';
        saveName();
        const err = await useCode(code.value);
        problem.textContent = err;
        if (!err) { name.value = store.doc.name; dlg.finish(); chats = []; loadChats(); syncPush(false).catch(() => {}); go('have'); toast('Lists loaded'); }
      },
    },
      h('div', null, h('label.label', { for: 'code' }, 'Use a code from another phone'), code,
        h('p.sub', null, 'This phone switches to those lists. If it has lists of its own, copy its code above first.')),
      problem,
      h('button.button', null, 'Use this code')),
    h('p.sub', null, 'To keep the app on your Home Screen, tap Share in Safari, then Add to Home Screen. Made by fans, not by the makers of NeeDoh.')));
}

// ---------- small things ----------

async function copy(text, message) {
  try { await navigator.clipboard.writeText(text); toast(message); } catch { toast('Couldn’t copy. Press and hold the text instead.'); }
}
let toastTimer;
function toast(text) {
  // Messages must sit inside an open sheet or the sheet would cover them.
  (document.querySelector('dialog[open]') || document.body).append(toastBox);
  toastBox.textContent = text;
  toastBox.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastBox.classList.remove('on'), 2200);
}

try {
  store.onchange = () => render(false);
  store.onproblem = toast;
  const [loaded] = await Promise.all([loadCatalog(), start()]);
  index = makeIndex(loaded.types);
  catalog = loaded;
  render(true);
  startChats();
} catch {
  catalog = null;
  view.replaceChildren(h('div.empty', null, 'Couldn’t load. Check your connection.', h('button.button', { onclick: () => location.reload() }, 'Try again')));
}
