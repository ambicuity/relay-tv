'use strict';
// Search filters (shell/search-filters.js): query parsing, filter application
// and best-first ranking over live-data style searchable entries.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadUmd } = require('./load-umd.cjs');

const F = loadUmd('search-filters.js', {});
const plain = (x) => JSON.parse(JSON.stringify(x));

test('parseQuery strips filter tokens and keeps free text', () => {
  const p = F.parseQuery('comedy genre:Drama year:2020-2024 rating:7+ kind:movie');
  assert.equal(p.text, 'comedy');
  assert.deepEqual(plain(p.filters.genres), ['drama']);
  assert.equal(p.filters.yearMin, 2020);
  assert.equal(p.filters.yearMax, 2024);
  assert.equal(p.filters.ratingMin, 7);
  assert.deepEqual(plain(p.filters.kinds), ['movie']);
});

test('parseQuery tolerates garbage and empty queries', () => {
  assert.deepEqual(plain(F.parseQuery('').filters.kinds), []);
  assert.equal(F.parseQuery('  ').text, '');
  const p = F.parseQuery('year:soon rating:many');
  assert.equal(p.filters.yearMin, 0);
  assert.equal(p.filters.ratingMin, 0);
  assert.equal(p.text, 'year:soon rating:many'.toLowerCase().replace(/(genre|year|rating|kind)\s*:\s*[^\s]+/g, ' ').replace(/\s+/g, ' ').trim());
});

test('hasFilters is true only for usable tokens', () => {
  assert.equal(F.hasFilters(F.parseQuery('comedy')), false);
  assert.equal(F.hasFilters(F.parseQuery('genre:comedy')), true);
  assert.equal(F.hasFilters(F.parseQuery('kind:movie')), true);
  assert.equal(F.hasFilters(F.parseQuery('year:2021')), true);
  assert.equal(F.hasFilters(F.parseQuery('rating:7')), true);
  assert.equal(F.hasFilters(F.parseQuery('year:soon')), false);
  assert.equal(F.hasFilters(null), false);
});

test('applyFilters with no filters returns a copy of everything', () => {
  const entries = [{ text: 'a', item: {} }, { text: 'b', stream: {} }];
  const out = F.applyFilters(entries, F.parseQuery('a'));
  assert.equal(out.length, 2);
  assert.notEqual(out, entries);
});

test('kind filter separates movies, series and channels', () => {
  const entries = [
    { text: 'x', item: { kind: 'movie' } },
    { text: 'x', item: { kind: 'series' } },
    { text: 'x', stream: { name: 'c' } },
  ];
  assert.equal(F.applyFilters(entries, F.parseQuery('x kind:movie')).length, 1);
  assert.equal(F.applyFilters(entries, F.parseQuery('x kind:series')).length, 1);
  assert.equal(F.applyFilters(entries, F.parseQuery('x kind:channel')).length, 1);
});

test('year and rating filters exclude entries missing the field', () => {
  const entries = [
    { text: 'x', item: { kind: 'movie', title: 'Dated (2021)', rating: 8.2 } },
    { text: 'x', item: { kind: 'movie', title: 'No meta' } },
  ];
  assert.equal(F.applyFilters(entries, F.parseQuery('x year:2021')).length, 1);
  assert.equal(F.applyFilters(entries, F.parseQuery('x rating:7')).length, 1);
  assert.equal(F.applyFilters(entries, F.parseQuery('x rating:9')).length, 0);
});

test('genre matches substrings case-insensitively', () => {
  const entries = [
    { text: 'x', item: { kind: 'movie', genre: 'Sci-Fi|Adventure' } },
    { text: 'x', item: { kind: 'movie', genre: 'Drama' } },
  ];
  const out = F.applyFilters(entries, F.parseQuery('x genre:sci'));
  assert.equal(out.length, 1);
});

test('rank prefers title-start, then word-start, then alphabetical', () => {
  const entries = [
    { text: 'the great comedy show', item: { title: 'The Great Comedy Show' } },
    { text: 'comedy central', item: { title: 'Comedy Central' } },
    { text: 'a comedy night', item: { title: 'A Comedy Night' } },
  ];
  const ranked = F.rank(entries, 'comedy').map((e) => e.item.title);
  assert.deepEqual(ranked, ['Comedy Central', 'A Comedy Night', 'The Great Comedy Show']);
});
