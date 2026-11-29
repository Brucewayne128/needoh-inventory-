import { h, swatch, photo, loadCatalog, groupItems, live } from '/common.js';
import { countItems } from '/ops.js';

const $ = (id) => document.getElementById(id);
const shareId = location.pathname.split('/')[2] || '';
let list = null;
let gone = false;

const catalog = await loadCatalog().catch(() => null);
$('search').addEventListener('input', render);

if (!catalog || !shareId) {
  $('view').replaceChildren(h('p.empty', null, catalog ? 'This link isn’t complete. Ask for it again.' : 'Couldn’t load. Check your connection and reload.'));
} else {
  const stop = live(`/api/share/${shareId}/live`, (msg) => {
    if (msg.gone) { gone = true; list = null; stop(); } else list = msg;
    render();
  }, (on) => {
    $('status').textContent = gone ? '' : on ? 'Live' : 'Reconnecting…';
    $('status').classList.toggle('on', on && !gone);
  });
}

function render() {
  if (gone) {
    $('title').textContent = 'Not shared anymore';
    document.title = 'NeeDoh list';
    $('count').textContent = '';
    $('status').textContent = '';
    $('status').classList.remove('on');
    $('search').hidden = true;
    $('view').replaceChildren(h('p.empty', null, 'The owner stopped sharing this list.'));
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
  $('view').replaceChildren(...groups.map(({ type, rows }) =>
    h('section.group', null,
      h('div.group-head', null, photo(type), h('div', null, h('h2', null, type.name), type.season && h('p.sub', null, type.season))),
      rows.map((r) => h('div.row', null,
        swatch(r.name),
        h('div.grow', null, h('span.row-name', null, r.name || 'One style'), r.n && h('p.sub', null, r.n)),
        h('span.qty', null, `×${r.q}`))))));
}
