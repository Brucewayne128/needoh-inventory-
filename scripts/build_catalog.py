"""Rebuild public/catalog.json and public/photos from needoh-lineup.xlsx.

Run after editing the spreadsheet:  python scripts/build_catalog.py
Ids come from the names, so renaming a type or style in the sheet gives it a new id.
"""
import io, json, re, unicodedata
from pathlib import Path
import openpyxl
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
SHORT = {'Year-Round Lineup': 'Year-round', 'Halloween — Needohween': 'Halloween',
         'Christmas — Squishmas': 'Christmas', "Valentine's Day": "Valentine's",
         'Spring & Easter': 'Spring & Easter'}

def slug(s):
    s = unicodedata.normalize('NFKD', s.replace('’', '').replace("'", '')).encode('ascii', 'ignore').decode()
    return re.sub(r'[^a-z0-9]+', '-', s.lower()).strip('-')

wb = openpyxl.load_workbook(ROOT / 'needoh-lineup.xlsx')
photos = ROOT / 'public' / 'photos'
photos.mkdir(parents=True, exist_ok=True)
for old in photos.glob('*.jpg'):
    old.unlink()

types, seen, problems = [], set(), []
for ws in wb:
    if ws.cell(3, 1).value != 'Type':
        continue
    season = SHORT.get(ws.title, ws.title)
    pics = {}
    for im in ws._images:
        row = im.anchor._from.row + 1
        if row in pics:
            problems.append(f'{ws.title} row {row}: two photos')
        pics[row] = im
    used = set()
    for row in range(4, ws.max_row + 1):
        cell = ws.cell(row, 1).value
        if not cell or not str(cell).strip():
            continue
        name, _, note = (p.strip() for p in str(cell).strip().partition('\n'))
        tid = slug(name)
        if tid in seen:
            problems.append(f'{ws.title} row {row}: repeated type {name!r}')
            tid = slug(season) + '-' + tid
        assert tid not in seen, tid
        seen.add(tid)
        styles, sids = [], set()
        for col in range(3, ws.max_column + 1):
            v = ws.cell(row, col).value
            v = str(v).strip() if v is not None else ''
            if not v or v.startswith('—'):
                continue
            sid = slug(v)
            if sid in sids:
                problems.append(f'{name}: repeated style {v!r}')
                continue
            sids.add(sid)
            styles.append({'id': f'{tid}.{sid}', 'name': v})
        t = {'id': tid, 'name': name, 'season': season}
        if note:
            t['note'] = note
        if row in pics:
            used.add(row)
            img = Image.open(io.BytesIO(pics[row]._data())).convert('RGB')
            img.thumbnail((480, 480))
            img.save(photos / f'{tid}.jpg', quality=86, optimize=True)
            t['photo'] = f'/photos/{tid}.jpg'
        t['styles'] = styles or [{'id': f'{tid}.one', 'name': ''}]
        types.append(t)
    for row in set(pics) - used:
        problems.append(f'{ws.title} row {row}: photo without a type')

(ROOT / 'public' / 'catalog.json').write_text(json.dumps({'types': types}, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
print(len(types), 'types,', sum(len(t['styles']) for t in types), 'items,', sum('photo' in t for t in types), 'photos')
for p in problems:
    print('CHECK:', p)
