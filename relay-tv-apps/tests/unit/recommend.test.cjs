'use strict';
// Because-you-watched recommendations (shell/recommend.js): genre affinity,
// title-word fallback, category/kind/rating signals, watched exclusion, limits.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadUmd } = require('./load-umd.cjs');

const R = loadUmd('recommend.js', {});
const plain = (x) => JSON.parse(JSON.stringify(x));
const movie = (sid, title, genre, extra) => Object.assign({ sid, title, genre, kind: 'movie', category: genre, rating: '' }, extra);
const watched = (title, genre, extra) => Object.assign({ title, genre, kind: 'movie', sid: 1, updatedAt: 1000 }, extra);

test('same-genre titles rank first with a reason naming the watched title', () => {
  const picks = R.recommend(
    [watched('Funny Film', 'Comedy')],
    [movie(2, 'Drama Piece', 'Drama'), movie(3, 'More Laughs', 'Comedy'), movie(4, 'Zed Comedy', 'Comedy')],
  );
  assert.deepEqual(plain(picks.map((p) => p.item.title)), ['More Laughs', 'Zed Comedy']);
  assert.ok(picks[0].reason.includes('Funny Film'));
});

test('watched titles are excluded by id and by title', () => {
  const picks = R.recommend(
    [watched('Funny Film', 'Comedy', { sid: 9 })],
    [movie(9, 'Funny Film', 'Comedy'), movie(10, 'Funny Film', 'Comedy'), movie(11, 'Other Laughs', 'Comedy')],
  );
  assert.deepEqual(plain(picks.map((p) => p.item.sid)), [11]);
});

test('title-word overlap rescues titles when no genre matches', () => {
  const picks = R.recommend(
    [watched('Harbor City Nights', '', { kind: 'series', sid: 1 })],
    [Object.assign(movie(20, 'Harbor City Days', '', { kind: 'series' }))],
  );
  assert.equal(picks.length, 1);
  assert.ok(picks[0].reason.includes('Harbor City Nights'));
});

test('category, kind and rating add up; limit caps the row', () => {
  const seen = [watched('A', 'Comedy', { category: 'Sitcoms', updatedAt: 5 })];
  const items = [
    movie(21, 'Low Rated', 'Horror', { rating: '4.0' }),
    movie(22, 'Sitcom Gold', 'Comedy', { category: 'Sitcoms', rating: '8.5' }),
    movie(23, 'Junk Drawer', '', { rating: '' }),
  ];
  const picks = R.recommend(seen, items, { limit: 2 });
  assert.equal(picks.length, 1, 'kind-only and rating-only titles do not qualify');
  assert.equal(picks[0].item.title, 'Sitcom Gold');
});

test('kids filter and empty inputs behave', () => {
  const items = [movie(30, 'Toon Time', 'Kids'), movie(31, 'Gritty Drama', 'Drama')];
  const kids = R.recommend([watched('Toons', 'Kids')], items, { isAllowed: (i) => i.genre === 'Kids' });
  assert.deepEqual(plain(kids.map((p) => p.item.title)), ['Toon Time']);
  assert.deepEqual(plain(R.recommend([], items).map((p) => p.item.title)), []);
  assert.deepEqual(plain(R.recommend([watched('X', 'Y')], [])), []);
  assert.deepEqual(plain(R.recommend(null, null)), []);
});
