'use strict';
// shell/tmdb.js parsing (cast photos, roles, IMDb id) and shell/design-menus.js window clamping.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const plain = (x) => JSON.parse(JSON.stringify(x));
function run(file, window) { vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../../shell', file), 'utf8'), { window, document: { readyState: 'complete' }, setInterval: () => 0, clearInterval() {}, setTimeout, console }); return window; }

test('TMDB movie credits: director first, characters as roles, photos only for valid image paths, IMDb id', () => {
  const T = run('tmdb.js', {}).__relayTmdb;
  const out = T.parse('movie', {
    imdb_id: 'tt1375666',
    credits: {
      cast: [{ name: 'Leonardo DiCaprio', character: 'Dom Cobb', profile_path: '/wo2.jpg' }, { name: 'No Photo', character: '', profile_path: null }, { name: 'Bad Path', character: 'X', profile_path: 'javascript:alert(1)' }],
      crew: [{ name: 'Christopher Nolan', job: 'Director', profile_path: '/xuA.jpg' }, { name: 'Hans Zimmer', job: 'Original Music Composer' }],
    },
  });
  assert.deepEqual(plain(out), {
    cast: [{ name: 'Leonardo DiCaprio', role: 'Dom Cobb', photo: 'https://image.tmdb.org/t/p/w185/wo2.jpg' }, { name: 'No Photo', role: 'Cast', photo: '' }, { name: 'Bad Path', role: 'X', photo: '' }],
    directors: [{ name: 'Christopher Nolan', photo: 'https://image.tmdb.org/t/p/w185/xuA.jpg' }], creatorRole: 'Director', imdbId: 'tt1375666', trailer: '',
  });
});

test('TMDB TV credits use aggregate roles and creators; malformed answers yield empty lists', () => {
  const T = run('tmdb.js', {}).__relayTmdb;
  const tv = T.parse('series', { created_by: [{ name: 'Vince Gilligan' }], aggregate_credits: { cast: [{ name: 'Bryan Cranston', roles: [{ character: 'Walter White' }] }] }, external_ids: { imdb_id: 'tt0903747' } });
  assert.equal(tv.creatorRole, 'Creator');
  assert.equal(tv.cast[0].role, 'Walter White');
  assert.equal(tv.imdbId, 'tt0903747');
  assert.deepEqual(plain(T.parse('movie', { credits: 'nope', imdb_id: 'not-an-id' })), { cast: [], directors: [], creatorRole: 'Director', imdbId: '', trailer: '' });
});

test('TMDB trailer: official YouTube trailer wins, then any trailer, then teaser', () => {
  const T = run('tmdb.js', {}).__relayTmdb;
  const clips = (results) => T.parse('movie', { credits: { cast: [], crew: [] }, videos: { results } });
  assert.equal(clips([
    { site: 'YouTube', type: 'Teaser', key: 'AAAAAAAAAAA' },
    { site: 'YouTube', type: 'Trailer', key: 'BBBBBBBBBBB' },
    { site: 'YouTube', type: 'Trailer', key: 'CCCCCCCCCCC', official: true },
  ]).trailer, 'CCCCCCCCCCC', 'official trailer first');
  assert.equal(clips([{ site: 'YouTube', type: 'Trailer', key: 'BBBBBBBBBBB' }]).trailer, 'BBBBBBBBBBB');
  assert.equal(clips([{ site: 'YouTube', type: 'Teaser', key: 'AAAAAAAAAAA' }]).trailer, 'AAAAAAAAAAA', 'teaser fallback');
  assert.equal(clips([{ site: 'Vimeo', type: 'Trailer', key: 'BBBBBBBBBBB' }]).trailer, '', 'YouTube only');
  assert.equal(clips([{ site: 'YouTube', type: 'Trailer', key: 'short' }]).trailer, '', 'bare ids only');
  assert.equal(clips([{ site: 'YouTube', type: 'Featurette', key: 'BBBBBBBBBBB' }]).trailer, '', 'no featurettes');
  assert.equal(clips(null).trailer, '', 'missing videos block');
});

test('without a TMDB key nothing is requested and details resolve to null', async () => {
  let fetched = 0;
  const window = run('tmdb.js', { fetch: () => { fetched++; } });
  assert.equal(window.__relayTmdb.available(), false);
  assert.equal(await window.__relayTmdb.details('movie', 27205, 'Inception', 2010), null);
  assert.equal(fetched, 0);
});

test('context menus are kept inside the window and get a max height so tall menus scroll', () => {
  const M = run('design-menus.js', { innerWidth: 1440, innerHeight: 900 }).__relayDesignMenus;
  assert.deepEqual(plain(M.clamp(1400, 100, [{}, {}], 200)), { x: 1232, y: 100, maxH: 792 }, 'pushed left of the right edge');
  const items = Array.from({ length: 60 }, () => ({}));
  const tall = M.clamp(300, 500, items, 200);
  assert.equal(tall.y, 8, 'a menu taller than the window starts at the top margin');
  assert.equal(tall.maxH, 884, 'and scrolls within the window');
  assert.deepEqual(plain(M.clamp(-50, -20, [{ sep: 1 }], 0)), { x: 8, y: 8, maxH: 884 });
});
