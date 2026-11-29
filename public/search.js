// Finds the closest names first, even with typos or missing spaces.

const plain = (s) => s.normalize('NFKD').replace(/[̀-ͯ'’]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const words = (s) => plain(s).split(' ').filter(Boolean);

/** How many single-letter fixes turn a into b (swapped neighbors count as one). Stops past `max`. */
function distance(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let before = [], prev = [], row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    before = prev; prev = row; row = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) row[j] = Math.min(row[j], before[j - 2] + 1);
    }
  }
  return row[b.length];
}

function wordScore(typed, word) {
  if (word === typed) return 10;
  if (word.startsWith(typed)) return 8;
  if (typed.length >= 3 && word.includes(typed)) return 6;
  const max = typed.length >= 7 ? 2 : typed.length >= 4 ? 1 : 0;
  if (!max) return 0;
  // Compare with the start of longer words too, so a typo halfway through typing still matches.
  const d = Math.min(distance(typed, word, max), distance(typed, word.slice(0, typed.length), max));
  return d <= max ? 5 - d : 0;
}
const best = (typed, list) => list.reduce((top, w) => Math.max(top, wordScore(typed, w)), 0);

export function makeIndex(types) {
  return types.map((type) => ({
    type,
    name: plain(type.name),
    squashed: plain(type.name).replace(/ /g, ''),
    nameWords: words(type.name),
    styleWords: [...new Set(type.styles.flatMap((s) => words(s.name)))],
    otherWords: words(`${type.note || ''} ${type.season}`),
  }));
}

/** Types in closest-match order. Empty text returns everything in the normal order. */
export function search(index, text) {
  const typed = words(text);
  if (!typed.length) return index.map((e) => e.type);
  const whole = typed.join(' ');
  const squashed = typed.join('');
  const hits = index.map((e, order) => {
    let score = 0, found = 0;
    for (const w of typed) {
      const s = Math.max(best(w, e.nameWords) * 3, best(w, e.styleWords) * 1.5, best(w, e.otherWords));
      if (s) found++;
      score += s;
    }
    if (e.name === whole) score += 200;
    else if (e.name.startsWith(whole)) score += 90;
    else if (e.name.includes(whole)) score += 45;
    else if (squashed.length >= 4 && e.squashed.includes(squashed)) { score += 70; found = typed.length; }
    return { type: e.type, score: score - e.nameWords.length * 0.5, found, order };
  });
  const full = hits.filter((x) => x.found === typed.length);
  const keep = full.length ? full : hits.filter((x) => x.found > 0);
  return keep.sort((a, b) => b.score - a.score || a.order - b.order).map((x) => x.type);
}

/** The same styles with the ones that match what was typed first. */
export function sortStyles(styles, text) {
  const typed = words(text);
  if (!typed.length) return styles;
  const score = (s) => typed.reduce((n, w) => n + best(w, words(s.name)), 0);
  return styles.map((s) => [score(s), s]).sort((a, b) => b[0] - a[0]).map((x) => x[1]);
}
