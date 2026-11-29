import { h, icon, swatch, photo, loadCatalog, groupItems, matches } from '/common.js';
import { countItems } from '/ops.js';
import { store, start, edit, flush, useCode, showCode, newListId } from '/store.js';

const $ = (id) => document.getElementById(id);
const view = $('view');
const toastBox = $('toast');
let catalog;
let tab = 'browse';        // browse | have | wish | lists
let openList = null;       // a custom list opened from the Lists tab
let target = 'have';       // the list the Browse sheet adds to
let season = 'All';
let owned = 'all';         // all | have | missing
let refreshSheet = null;   // redraws the open sheet after an edit
const queries = { browse: '', list: '' };
const scrolls = {};

const getList = (id) => store.doc.lists.find((l) => l.id === id);
const qtyOf = (list, item) => (Object.hasOwn(list.items, item) ? list.items[item].q : 0);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

$('back').append(icon('back'));
$('settings').append(icon('gear'));
$('back').onclick = () => go('lists');
$('settings').onclick = openSettings;

const TABS = [['browse', 'All NeeDohs', 'grid'], ['have', 'Inventory', 'box'], ['wish', 'Wish list', 'heart'], ['lists', 'My lists', 'lists']];
$('tabs').append(...TABS.map(([id, label, ic]) => h('button', { 'data-tab': id, onclick: () => go(id) }, icon(ic), label)));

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
  $('title').textContent = list ? list.name : tab === 'lists' ? 'My lists' : 'All NeeDohs';
  if (tab === 'browse') drawBrowse(full);
  else if (list) drawList(list, full);
  else drawLists();
  refreshSheet?.();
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
    view.replaceChildren(searchBox('browse', 'Search every NeeDoh', drawBrowseBody), h('div', { id: 'browse-body' }));
  }
  drawBrowseBody();
}
function drawBrowseBody() {
  const have = getList('have');
  const hasAny = (t) => t.styles.some((s) => qtyOf(have, s.id));
  const seasons = ['All', ...new Set(catalog.types.map((t) => t.season))];
  const types = catalog.types.filter((t) =>
    (season === 'All' || t.season === season) &&
    (owned === 'all' || (owned === 'have' ? hasAny(t) : t.styles.some((s) => !qtyOf(have, s.id)))) &&
    matches(t.text, queries.browse));
  const got = [...catalog.items.keys()].filter((id) => qtyOf(have, id)).length;
  const row = (cls) => $('browse-body').querySelector(cls)?.scrollLeft || 0;
  const left = row('.chips');
  $('browse-body').replaceChildren(
    chips(seasons.map((s) => [s, s]), season, (s) => { season = s; drawBrowseBody(); }),
    chips([['all', 'Everything'], ['have', 'I have'], ['missing', 'I’m missing']], owned, (o) => { owned = o; drawBrowseBody(); }),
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
      : h('p.empty', null, 'No NeeDohs match.'));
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
      h('button.button.main', { onclick: () => { target = list.id; go('browse'); } }, icon('plus'), 'Add'),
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
        h('div.grow', null, h('span.row-name', null, r.name || 'One style'), r.n && h('p.sub', null, r.n)),
        stepper(list.id, r.id, `${type.name} ${r.name}`),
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
    edit({ t: 'set', list: listId, item: itemId, qty: Math.max(0, Math.min(999, now + d)) });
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
      h('section.group', null, type.styles.map((s) => h('div.row', null,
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
  const note = h('input.field', { id: 'note', maxlength: 140, value: it.n || '', placeholder: 'Example: gift from Mom', onkeydown: (e) => { if (e.key === 'Enter') dlg.finish(); } });
  let done = false;
  const current = () => getList(listId)?.items[itemId];
  const transfer = (to, move) => {
    const now = current();
    if (!now) return dlg.finish();
    const text = note.value.trim();
    const there = getList(to);
    const ops = [{ t: 'set', list: to, item: itemId, qty: Math.min(999, qtyOf(there, itemId) + (move ? now.q : 1)), note: text || there.items[itemId]?.n || '' }];
    if (move) ops.push({ t: 'set', list: listId, item: itemId, qty: 0 });
    done = move;
    edit(...ops);
    toast(`${move ? 'Moved to' : 'Added one to'} ${there.name}`);
    dlg.finish();
  };
  // The other lists are chosen by tapping, so moving is never more than two taps.
  const pick = (move) => {
    dlg.querySelector('.sheet-body').replaceChildren(h('div.stack', null,
      h('p.sub', null, move ? `Move all ${current()?.q || 0} to which list?` : 'Add one to which list?'),
      others.map((l) => h('button.button', { onclick: () => transfer(l.id, move) }, l.name))));
  };
  dlg.querySelector('.sheet-body').replaceChildren(h('div.stack', null,
    h('div', null,
      h('label.label', { for: 'note' }, 'Note'), note,
      h('p.sub', null, list.share ? 'This list is shared, so people with the link see this note.' : 'If you share this list, people with the link see this note.')),
    h('button.button', { onclick: () => pick(true) }, 'Move to another list'),
    h('button.button', { onclick: () => pick(false) }, 'Also add to another list'),
    h('button.button.danger', { onclick: () => { done = true; edit({ t: 'set', list: listId, item: itemId, qty: 0 }); dlg.finish(); } }, 'Remove from this list')));
  dlg.whenClosed(() => {
    const now = current();
    if (done || !now || note.value.trim() === (now.n || '')) return;
    edit({ t: 'set', list: listId, item: itemId, qty: now.q, note: note.value.trim() });
  });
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
        if (!err) { name.value = store.doc.name; dlg.finish(); go('have'); toast('Lists loaded'); }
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
  [catalog] = await Promise.all([loadCatalog(), start()]);
  render(true);
} catch {
  catalog = null;
  view.replaceChildren(h('div.empty', null, 'Couldn’t load. Check your connection.', h('button.button', { onclick: () => location.reload() }, 'Try again')));
}
