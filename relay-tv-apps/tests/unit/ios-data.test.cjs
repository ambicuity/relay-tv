'use strict';
// iPhone front end data: Home layout, favourites, recents (shell/ios-store.js), saved playlists
// (shell/ios-accounts.js) and display formatting (shell/ios-format.js).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadUmd } = require('./load-umd.cjs');

const plain = (v) => JSON.parse(JSON.stringify(v));
const storage = (seed) => { const m = new Map(Object.entries(seed || {})); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) }; };
const Store = loadUmd('ios-store.js', {});
const Accounts = loadUmd('ios-accounts.js', {});
const Format = loadUmd('ios-format.js', {});
const ids = (s) => plain(s.sections()).map((x) => x.id);

test('Home starts with every section, Featured pinned first', () => {
  const s = Store.create(storage());
  assert.deepEqual(ids(s), ['featured', 'cont', 'disc', 'guide', 'favch', 'favseries', 'favmovies', 'tseries', 'tmovies']);
});

test('sections can be moved, removed, added back and configured, and survive a relaunch', () => {
  const disk = storage();
  const s = Store.create(disk);
  s.move('tmovies', 1);
  s.remove('disc');
  s.setOption('guide', 'Favorite channels');
  const again = Store.create(disk);
  assert.deepEqual(ids(again), ['featured', 'tmovies', 'cont', 'guide', 'favch', 'favseries', 'favmovies', 'tseries']);
  assert.equal(again.sections().find((x) => x.id === 'guide').option, 'Favorite channels');
  assert.deepEqual(plain(again.missing()).map((x) => x.id), ['disc']);
  again.add('disc');
  assert.equal(ids(again).at(-1), 'disc');
});

test('Featured stays on top: nothing moves above it and it never moves down', () => {
  const s = Store.create(storage());
  s.move('cont', 0);
  assert.equal(ids(s)[0], 'featured');
  s.move('featured', 4);
  assert.equal(ids(s)[0], 'featured');
  s.remove('featured');
  s.add('featured');
  assert.equal(ids(s)[0], 'featured');
});

test('an unknown option or damaged storage falls back to defaults', () => {
  const s = Store.create(storage({ 'relay.phone.v1': '{"sections":[{"id":"nope"},{"id":"disc","option":"X"},{"id":"disc"}],"libs":[]}' }));
  assert.deepEqual(plain(s.sections()).map((x) => [x.id, x.option]), [['disc', 'Series']]);
  assert.equal(Store.create(storage({ 'relay.phone.v1': 'not json' })).sections().length, 9);
});

test('removing every section is allowed and remembered', () => {
  const disk = storage(), s = Store.create(disk);
  ids(s).forEach((id) => s.remove(id));
  assert.deepEqual(ids(Store.create(disk)), []);
});

test('favourites are kept per playlist and per kind', () => {
  const disk = storage(), s = Store.create(disk);
  assert.equal(s.toggleFavorite('libA', 'series', 5), true);
  s.toggleFavorite('libA', 'channels', 9);
  s.toggleFavorite('libB', 'series', 7);
  const again = Store.create(disk);
  assert.deepEqual(plain(again.favorites('libA', 'series')), ['5']);
  assert.equal(again.isFavorite('libA', 'channels', '9'), true);
  assert.equal(again.isFavorite('libB', 'channels', 9), false);
  assert.equal(again.toggleFavorite('libA', 'series', 5), false);
  assert.deepEqual(plain(again.favorites('libA', 'series')), []);
});

test('recent channels are newest first, without repeats, and capped', () => {
  const s = Store.create(storage());
  for (let i = 1; i <= 25; i++) s.addRecent('lib', i, i);
  s.addRecent('lib', 10, 99);
  const list = plain(s.recents('lib'));
  assert.equal(list.length, 20);
  assert.deepEqual(list[0], { sid: '10', at: 99 });
  assert.equal(list.filter((x) => x.sid === '10').length, 1);
  assert.deepEqual(plain(s.recents('other')), []);
});

test('hidden categories are kept per playlist and kind', () => {
  const s = Store.create(storage());
  s.toggleHidden('lib', 'live', 'Sports');
  assert.equal(s.isHidden('lib', 'live', 'Sports'), true);
  assert.equal(s.isHidden('lib', 'movies', 'Sports'), false);
  s.toggleHidden('lib', 'live', 'Sports');
  assert.equal(s.isHidden('lib', 'live', 'Sports'), false);
});

test('changes notify listeners', () => {
  const s = Store.create(storage()); let n = 0;
  s.onChange(() => { n += 1; });
  s.remove('disc'); s.toggleFavorite('l', 'movies', 1);
  assert.equal(n, 2);
});

// ---- saved playlists --------------------------------------------------------------------------
function fakeProvider(first) {
  const p = { current: first || null, calls: [], failFor: '',
    exportConnection: async () => (p.current ? { name: p.current.name, url: p.current.url, user: p.current.user, pass: p.current.pass, type: p.current.type } : null),
    status: async () => ({ connected: !!p.current, playlist: p.current && { name: p.current.name } }),
    connect: async (input) => { p.calls.push(input); if (input.url === p.failFor) throw new Error('Server unreachable'); p.current = { ...input }; return { playlist: { name: input.name }, libraryId: input.libraryId || 'new' }; },
    forget: async () => { p.current = null; } };
  return p;
}
const vault = () => { let v = null; return { read: async () => v, write: async (x) => { v = JSON.parse(JSON.stringify(x)); }, peek: () => v }; };
const A = { name: 'MegaOTT', url: 'http://a.example', user: 'u1', pass: 'secret-a' };
const B = { name: 'Sansat', url: 'http://b.example', user: 'u2', pass: 'secret-b' };
async function two() {
  const store = vault(), provider = fakeProvider(A);
  let acc = Accounts.create({ store, provider });
  await acc.sync('lib-a');
  provider.current = B;
  acc = Accounts.create({ store, provider });
  await acc.sync('lib-b');
  return { store, provider, acc };
}

test('the connected playlist is saved; adding another keeps the first', async () => {
  const { acc } = await two();
  assert.deepEqual(plain(acc.list()).map((x) => [x.name, x.active]), [['MegaOTT', false], ['Sansat', true]]);
});

test('the list shown on screen never carries logins', async () => {
  const { acc } = await two();
  assert.doesNotMatch(JSON.stringify(acc.list()), /secret|u1|u2/);
});

test('switching reconnects with the saved login and the same library id', async () => {
  const { acc, provider } = await two();
  await acc.switchTo(acc.list()[0].id);
  assert.equal(provider.calls[0].pass, 'secret-a');
  assert.equal(provider.calls[0].libraryId, 'lib-a', 'keeps favourites and progress of that playlist');
  assert.equal(acc.list()[0].active, true);
});

test('a library downloaded today reopens without another download; an old one is refreshed', async () => {
  const kept = new Map(), libraries = { get: async (id) => kept.get(id) || null, put: async (id, v) => { kept.set(id, v); }, remove: async (id) => { kept.delete(id); } };
  const store = vault(), provider = fakeProvider(A);
  let importedAt = new Date().toISOString();
  const make = () => Accounts.create({ store, provider, libraries, current: async () => ({ importedAt, of: provider.current.name }) });
  await make().sync('lib-a');
  provider.current = B;
  const acc = make(); await acc.sync('lib-b');
  await acc.switchTo(acc.list()[0].id);
  assert.equal(provider.calls[0].catalog.of, 'MegaOTT');
  importedAt = '2020-01-01T00:00:00Z';
  await make().sync('lib-a');
  await acc.switchTo(acc.list()[0].id);
  assert.equal(provider.calls[1].catalog, undefined, 'downloads again');
  provider.failFor = 'http://a.example';
  await assert.rejects(acc.switchTo(acc.list()[0].id), /unreachable/);
  await acc.remove(acc.list()[1].id).catch(() => {});
  assert.equal(kept.size, 1, 'a deleted playlist takes its saved library with it');
});

test('a failed switch reports the reason and keeps the current playlist', async () => {
  const { acc, provider } = await two();
  provider.failFor = 'http://a.example';
  await assert.rejects(acc.switchTo(acc.list()[0].id), /unreachable/);
  assert.equal(acc.list()[1].active, true);
});

test('deleting the open playlist opens another; deleting the last one disconnects', async () => {
  const { acc, provider, store } = await two();
  assert.equal((await acc.remove(acc.list()[1].id)).next, 'MegaOTT');
  assert.equal(provider.current.name, 'MegaOTT');
  assert.equal((await acc.remove(acc.list()[0].id)).next, '');
  assert.equal(provider.current, null);
  assert.deepEqual(store.peek().accounts, []);
});

test('editing keeps the old password when left empty and does not duplicate', async () => {
  const { acc, provider } = await two();
  await acc.edit(acc.list()[1].id, { name: 'Renamed', url: 'http://b2.example', user: 'u2', pass: '' });
  assert.equal(provider.calls[0].pass, 'secret-b');
  assert.deepEqual(plain(acc.list()).map((x) => x.name), ['MegaOTT', 'Renamed']);
});

test('nothing is saved while no playlist is connected', async () => {
  const store = vault(), acc = Accounts.create({ store, provider: fakeProvider(null) });
  await acc.sync('');
  assert.deepEqual(plain(acc.list()), []);
});

// ---- formatting -------------------------------------------------------------------------------
test('channel names split into a clean name and a quality badge', () => {
  assert.deepEqual(plain(Format.channelLabel('BAB STAR SPORTS 3 HD')), { name: 'BAB STAR SPORTS 3', quality: 'HD' });
  assert.deepEqual(plain(Format.channelLabel('Sony Ten 3 FHD')), { name: 'Sony Ten 3', quality: 'FHD' });
  assert.deepEqual(plain(Format.channelLabel('DE: Arte [4K]')), { name: 'DE: Arte', quality: '4K' });
  assert.deepEqual(plain(Format.channelLabel('HD')), { name: 'HD', quality: '' });
  assert.deepEqual(plain(Format.channelLabel('CNN')), { name: 'CNN', quality: '' });
});

test('times read like 9:00AM', () => {
  assert.equal(Format.clock(540), '9:00AM');
  assert.equal(Format.clock(0), '12:00AM');
  assert.equal(Format.clock(785), '1:05PM');
});

test('hero facts leave out what is unknown', () => {
  assert.equal(Format.facts(['Drama', '', '2025', '★8']), 'Drama  ·  2025  ·  ★8');
  assert.equal(Format.facts([]), '');
});

// ---- TMDB extras ------------------------------------------------------------------------------
const Tmdb = loadUmd('ios-tmdb.js', {});
const tick = () => new Promise((r) => setTimeout(r, 5));

test('titles match TMDB names despite provider decorations', () => {
  for (const t of ['|FR| The Hunger Games (2026)', 'The Hunger Games', 'MULTI The Hunger Games', 'EN | Hunger Games']) assert.equal(Tmdb.norm(Tmdb.plainQuery(t)), 'hunger games', t);
  assert.equal(Tmdb.plainQuery('| Bayn Ahlana | 2026 | x'), 'Bayn Ahlana');
});

test('trending keeps TMDB order and only titles in the playlist, once each', () => {
  const items = [{ sid: 1, title: 'Dexter (2025)', art: 'x' }, { sid: 2, title: 'Severance', art: 'x' }, { sid: 3, title: 'Severance', art: 'x' }, { sid: 4, title: 'No Art', art: '' }];
  const got = Tmdb.match([{ name: 'Severance' }, { name: 'Unknown' }, { name: 'No Art' }, { name: 'Dexter' }, { original_name: 'Dexter' }], items);
  assert.deepEqual(plain(got).map((x) => x.sid), [2, 1]);
});

test('artwork of a different title is never used, and no key means no requests', async () => {
  let calls = 0, ready = 0;
  const api = (on) => ({ available: () => on, request: async (p) => { calls += 1; return p.startsWith('/search') ? { results: [{ id: 1, name: 'Something Else' }] } : {}; } });
  Tmdb.create(() => api(false)).art({ kind: 'series', title: 'Lazarus' }, () => { ready += 1; });
  await tick(); assert.equal(calls, 0);
  const t = Tmdb.create(() => api(true)); t.art({ kind: 'series', title: 'Lazarus' }, () => { ready += 1; });
  await tick();
  assert.equal(calls, 1); assert.equal(ready, 0);
});

test('logo, textless poster and facts come from TMDB', () => {
  const a = plain(Tmdb.parseArt({ vote_average: 8.04, first_air_date: '2025-04-05', genres: [{ name: 'Animation' }, { name: 'Drama' }, { name: 'X' }], images: { logos: [{ iso_639_1: 'en', file_path: '/l.png' }], posters: [{ iso_639_1: 'en', file_path: '/t.jpg' }, { iso_639_1: null, file_path: '/p.jpg' }] } }));
  assert.deepEqual(a, { logo: 'https://image.tmdb.org/t/p/w500/l.png', poster: 'https://image.tmdb.org/t/p/w780/p.jpg', genres: 'Animation, Drama', year: '2025', rating: '8' });
});

// ---- logo tiles -------------------------------------------------------------------------------
const pixels = (...groups) => groups.flatMap(([count, rgba]) => Array.from({ length: count }, () => rgba).flat());

test('a logo tile takes the average colour of a varied logo', () => {
  assert.equal(Format.tint(pixels([50, [200, 180, 60, 255]], [50, [40, 60, 60, 255]], [100, [0, 0, 0, 0]])), 'rgb(120,120,60)');
});

test('a solid logo image continues into its tile with its edge colour', () => {
  const px = pixels([16, [20, 20, 20, 255]]);
  [5, 6, 9, 10].forEach((i) => px.splice(i * 4, 4, 255, 255, 255, 255)); // 4×4: white middle, dark edge
  assert.equal(Format.tint(px), 'rgb(20,20,20)');
});

test('a one-colour logo gets no tint, so it never disappears into its tile', () => {
  assert.equal(Format.tint(pixels([50, [220, 30, 30, 255]], [50, [0, 0, 0, 0]])), '');
  assert.equal(Format.tint(pixels([10, [0, 0, 0, 0]])), '');
});

test('a failed TMDB lookup waits before it is tried again', async () => {
  let calls = 0;
  const t = Tmdb.create(() => ({ available: () => true, request: async () => { calls += 1; throw new Error('offline'); } }));
  const warn = console.warn; console.warn = () => {};
  for (let i = 0; i < 5; i++) { t.art({ kind: 'series', title: 'Lazarus' }, () => {}); t.trending('series', 'lib', [], () => {}); await tick(); }
  console.warn = warn;
  assert.equal(calls, 4, 'one artwork search and three trending pages');
});
