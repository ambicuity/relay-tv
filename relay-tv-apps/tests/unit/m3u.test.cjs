'use strict';
// Generic M3U parser (shell/m3u.js): header validation, EXTINF attributes
// (incl. quoted commas), groups, URL pairing, naming fallbacks, and — strongest
// of all — the parsed catalog satisfies the app's own Xtream catalog validator.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadUmd } = require('./load-umd.cjs');

const M = loadUmd('m3u.js', {});
const C = loadUmd('provider-client.js', { URL });
const plain = (x) => JSON.parse(JSON.stringify(x));

const SAMPLE = `#EXTM3U
#EXTINF:-1 tvg-id="cnn.us" tvg-logo="http://x/cnn.png" group-title="News",CNN
http://example.com/cnn.ts
#EXTINF:-1 tvg-id="toon.us" group-title="Kids",Toon Time
http://example.com/toon.m3u8

#EXT-X-TARGETDURATION:10
#EXTINF:-1 group-title="News, Local",Local 24
http://example.com/local.ts
`;

test('parses entries with attributes, groups, and skips non-entry tags', () => {
  const catalog = M.parseM3u(SAMPLE, 'Mine');
  assert.equal(catalog.version, 1);
  assert.equal(catalog.playlist.name, 'Mine');
  assert.deepEqual(plain(catalog.counts), { live: 3, movies: 0, series: 0 });
  assert.deepEqual(plain(catalog.liveCategories.map((c) => c.name)), ['News', 'Kids', 'News, Local']);
  assert.equal(catalog.liveStreams[0].name, 'CNN');
  assert.equal(catalog.liveStreams[0].icon, 'http://x/cnn.png');
  assert.equal(catalog.liveStreams[0].epg, 'cnn.us');
  assert.equal(catalog.liveStreams[2].url, 'http://example.com/local.ts');
  assert.ok(catalog.liveStreams.every((s, i) => s.id === i + 1 && typeof s.cat === 'string'));
});

test('the parsed catalog passes the app’s own Xtream catalog validator', () => {
  assert.equal(C.validCatalog(M.parseM3u(SAMPLE, 'Mine')), true);
});

test('rejects non-playlist input and empty playlists', () => {
  assert.throws(() => M.parseM3u('', 'X'), /#EXTM3U/);
  assert.throws(() => M.parseM3u('just some text', 'X'), /#EXTM3U/);
  assert.throws(() => M.parseM3u('#EXTM3U\n', 'X'), /no playable entries/);
  assert.throws(() => M.parseM3u('#EXTM3U\n#EXTINF:-1,Orphan\n', 'X'), /no playable entries/);
});

test('entries without EXTINF details still import (URL-derived name, Uncategorized)', () => {
  const catalog = M.parseM3u('#EXTM3U\n#EXTINF:-1,\nhttp://example.com:8080/live/sports/football.ts?token=abc\n', 'U');
  assert.equal(catalog.liveStreams[0].name, 'football.ts');
  assert.equal(catalog.liveCategories[0].name, 'Uncategorized');
  assert.equal(C.validCatalog(catalog), true);
});

test('CRLF files and bare (unquoted) attributes parse', () => {
  const catalog = M.parseM3u('#EXTM3U\r\n#EXTINF:-1 tvg-id=cnn group-title=News,CNN\r\nhttp://example.com/c.ts\r\n', 'W');
  assert.equal(catalog.liveStreams[0].epg, 'cnn');
  assert.equal(catalog.liveCategories[0].name, 'News');
  assert.equal(C.validCatalog(catalog), true);
});

test('an entry is a video file by its path, whatever follows it', () => {
  for (const url of ['http://a.example/x.mp4', 'https://a.example/x.M4V?token=1', 'http://a.example/x.mov#t=1']) assert.equal(M.isVideoFile(url), true, url);
  for (const url of ['http://a.example/x.ts', 'http://a.example/live.m3u8', 'http://a.example/live?name=x.mp4', 'http://a.example/x.mp4/chunks.ts', '', null]) assert.equal(M.isVideoFile(url), false, String(url));
});
