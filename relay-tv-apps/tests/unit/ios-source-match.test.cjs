// Which entries of the saved playlists are the same film or series (shell/ios-source-match.js).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadUmd } = require('./load-umd.cjs');
const plain = (v) => JSON.parse(JSON.stringify(v));
const M = loadUmd('ios-source-match.js', {});

const lib = (id, films, categories = {}) => ({ id, catalog: { vodCategories: Object.entries(categories).map(([k, name]) => ({ id: k, name })), seriesCategories: [], series: [], movies: films.map(([name, cat], i) => ({ id: i + 1, name, cat: cat || '1' })) } });
const names = (list) => list.map((x) => x.name);
const find = (item, libraries, allow) => plain(M.find({ kind: 'movie', library: 'a', sid: 1, ...item }, libraries, { allow: allow || (() => true), thisYear: 2026 }));

test('finds every version of a title behind the providers’ prefixes and tags', () => {
  const same = ['EN - The Odyssey (2026)', 'FR| The Odyssey 2026 4K', 'SUB AR The Odyssey', 'IN| THE ODYSSEY - 2026 [MULTI-AUDIO]', 'The Odyssey 2026 MULTI SUB', '|DE| The Odyssey HEVC'];
  const r = find({ title: 'The Odyssey' }, [lib('a', [['The Odyssey'], ...same.map((n) => [n])])]);
  assert.deepEqual(names(r.same), ['The Odyssey', ...same]); assert.deepEqual(r.similar, []);
});
test('keeps other films out: another year, a sequel, part of a word', () => {
  const r = find({ title: 'Dune (2021)' }, [lib('a', [['Dune (2021)'], ['Dune (1984)'], ['Dune: Part Two (2024)'], ['Dunes'], ['EN - Dune (2021) 4K']])]);
  assert.deepEqual(names(r.same), ['Dune (2021)', 'EN - Dune (2021) 4K']);
});
test('a longer title around the same words is similar, not the same', () => {
  const r = find({ title: 'The Odyssey' }, [lib('a', [['The Odyssey'], ['The Odyssey Making Of'], ['Troy The Odyssey'], ['The Odyssey 1997'], ['Odyssey']])]);
  assert.deepEqual(names(r.similar), ['The Odyssey Making Of', 'Troy The Odyssey']);
  assert.deepEqual(find({ title: 'It' }, [lib('a', [['It'], ['It Follows'], ['Let It Go']])]).similar, []); // too short to tell
});
test('titles that are or end in a number keep it', () => {
  assert.equal(M.identify('1917', 2026).key, '1917'); assert.equal(M.identify('2012', 2026).key, '2012');
  assert.deepEqual(plain(M.identify('Blade Runner 2049', 2026)), { key: 'blade runner 2049', whole: 'blade runner 2049', year: 0 });
  assert.deepEqual(plain(M.identify('Wonder Woman 1984 (2020)', 2026)), { key: 'wonder woman 1984', whole: 'wonder woman 1984', year: 2020 });
  assert.equal(M.identify('千と千尋', 2026).key, '千と千尋');
});
test('looks in every playlist, marks the open one and leaves out what may not be shown', () => {
  const r = find({ title: 'Digger', sid: 1 }, [lib('a', [['Digger', '1'], ['Digger', '2']], { 1: '[EN] NEW', 2: 'Hidden' }), lib('b', [['FR - Digger', '1']], { 1: '|VOD-FR| FILMS' })], (library, category) => category !== 'Hidden');
  assert.deepEqual(r.same.map((x) => [x.library, x.sid, x.category, x.isCurrent]), [['a', 1, '[EN] NEW', true], ['b', 1, '|VOD-FR| FILMS', false]]);
  assert.deepEqual(find({ title: 'Digger', kind: 'series' }, [lib('a', [['Digger']])]).same, []);
});
test('reads the language from the title or the category', () => {
  const lang = (name, category) => (M.language(name, category) || {}).name;
  assert.equal(lang('FR - Dune', '[EN] MOVIES'), 'French'); assert.equal(lang('Dune', '|VOD-FR| DOCUMENTAIRES'), 'French'); assert.equal(lang('Dune', '[RU] MOVIES'), 'Russian');
  assert.equal(lang('Dune', '|VOD| ENGLISH 2026'), 'English'); assert.equal(lang('Dune', '|VOD| ARABIC SUB'), 'Arabic'); assert.equal(lang('IN| Dune', ''), 'Hindi');
  assert.equal(lang('EN: Dune', ''), 'English'); assert.equal(lang('Dune', 'MOVIES IN HD'), undefined); assert.equal(lang('Dune', '[MULTI-LANG] TOP'), undefined); assert.equal(lang('Dune', ''), undefined);
});
test('reads the picture quality', () => {
  assert.equal(M.quality('Dune 4K HDR', ''), '4K'); assert.equal(M.quality('Dune UHD', ''), '4K'); assert.equal(M.quality('Dune', '[EN] MOVIES 4K'), '4K'); assert.equal(M.quality('Dune 1080p', ''), 'FHD'); assert.equal(M.quality('Dune', ''), '');
});
test('a large library is searched quickly', () => {
  const big = lib('a', Array.from({ length: 200_000 }, (_, i) => [`EN - Film number ${i} (2020)`])), t = performance.now(); big.catalog.movies.push({ id: 9e6, name: 'FR - Digger 4K', cat: '1' });
  assert.equal(find({ title: 'Digger', sid: 9e6 }, [big]).same.length, 1); assert.ok(performance.now() - t < 1500);
});
test('reads the many ways providers write one name', () => {
  for (const raw of ['EN - Dune (2021) HD', 'EN - Dune (2021) (US)', 'Dune.2021.1080p', 'EN: Dune (2021)', 'EN-Dune 2021', 'NF - Dune (2021)', 'Dune - 2021', 'FR | Dune (2021) [VF] SD']) assert.deepEqual([M.identify(raw, 2026).key, M.identify(raw, 2026).year], ['dune', 2021], raw);
  assert.equal(M.identify('EN| 1917', 2026).key, '1917'); assert.equal(M.identify('Mr. Robot', 2026).key, 'mr robot');
});
test('a name that only looks like it has a prefix keeps it', () => {
  assert.equal(M.identify('[REC] 2', 2026).key, 'rec 2');
  assert.deepEqual(names(find({ title: 'IT - Chapter Two' }, [lib('a', [['IT - Chapter Two'], ['It Chapter Two (2019)'], ['EN - It: Chapter Two']])]).same), ['IT - Chapter Two', 'It Chapter Two (2019)', 'EN - It: Chapter Two']);
  assert.deepEqual(names(find({ title: 'It Chapter Two' }, [lib('a', [['It Chapter Two'], ['IT - Chapter Two']])]).same), ['It Chapter Two', 'IT - Chapter Two']);
});
test('a category is hidden under the name Manage content shows for it', () => {
  assert.equal(M.isHidden(['Action'], 'EN | Action'), true); assert.equal(M.isHidden(['EN | Action'], 'EN | Action'), true); assert.equal(M.isHidden(['Action'], 'EN | Drama'), false);
});
test('the open title is known by the provider’s own name, which has the year', () => {
  const own = lib('a', [['Dune - 1984'], ['Dune - 2021'], ['EN - Dune (1984)']]);
  assert.equal(M.nameIn(own.catalog, 'movie', '1'), 'Dune - 1984'); assert.equal(M.nameIn(own.catalog, 'movie', 99), '');
});
