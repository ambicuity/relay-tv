'use strict';
// SubSource client (shell/subsource.js) against a fake API: title matching, language ids, episode
// filtering, ranking, ZIP extraction (season packs) and subtitle format conversion.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const { loadUmd } = require('./load-umd.cjs');

const G = { TextDecoder, TextEncoder, Blob, Response, DecompressionStream, Uint8Array };
const Subs = loadUmd('subtitles.js', G);
const SS = loadUmd('subsource.js', G);
const plain = (x) => JSON.parse(JSON.stringify(x));

/** A ZIP with the given { name: text } files; deflate unless stored is true. */
function zip(files, stored = false, zip64 = false) {
  const locals = [], centrals = []; let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const nameBytes = Buffer.from(name), data = Buffer.from(text), body = stored ? data : zlib.deflateRawSync(data);
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(stored ? 0 : 8, 8);
    local.writeUInt32LE(body.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nameBytes.length, 26);
    const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(stored ? 0 : 8, 10);
    central.writeUInt32LE(body.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(nameBytes.length, 28); central.writeUInt32LE(offset, 42);
    let extra = Buffer.alloc(0);
    if (zip64) { // sizes live in the ZIP64 extra field (0x0001): uncompressed then compressed
      central.writeUInt32LE(0xFFFFFFFF, 20); central.writeUInt32LE(0xFFFFFFFF, 24);
      extra = Buffer.alloc(20); extra.writeUInt16LE(1, 0); extra.writeUInt16LE(16, 2); extra.writeBigUInt64LE(BigInt(data.length), 4); extra.writeBigUInt64LE(BigInt(body.length), 12);
      central.writeUInt16LE(extra.length, 30);
    }
    locals.push(local, nameBytes, body); centrals.push(central, nameBytes, extra);
    offset += 30 + nameBytes.length + body.length;
  }
  const cd = Buffer.concat(centrals), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, cd, end]));
}
const SRT = (n) => `1\n00:00:01,000 --> 00:00:02,500\nLine ${n}\n`;

function api(routes) {
  const calls = [];
  const request = async (req) => {
    calls.push(req);
    const url = new URL(req.url);
    for (const [pattern, answer] of routes) if (pattern.test(url.pathname + url.search)) return typeof answer === 'function' ? answer(url) : answer;
    return { status: 404, data: {} };
  };
  return { calls, client: SS.createSubSource({ request, apiKey: 'k', srtToVtt: Subs.srtToVtt, languageName: Subs.languageName }) };
}
const sub = (id, release, extra = {}) => ({ subtitleId: id, releaseInfo: [release], downloads: 10, rating: { good: 1 }, ...extra });

test('movies are found by IMDb id with the API key header; languages map to SubSource ids', async () => {
  const { calls, client } = api([
    [/\/movies\/search/, { status: 200, data: { data: [{ movieId: 7, type: 'movie', releaseYear: 2010, subtitleCount: 3 }] } }],
    [/\/subtitles\?/, (u) => ({ status: 200, data: { data: [sub(u.searchParams.get('language') === 'french' ? 2 : 1, 'Inception.2010.1080p')] } })],
  ]);
  const results = await client.search({ imdbId: 'tt1375666', query: 'Inception', year: 2010, type: 'movie', languages: ['en', 'fr', 'de'] });
  const search = new URL(calls[0].url);
  assert.equal(search.searchParams.get('searchType'), 'imdb');
  assert.equal(search.searchParams.get('imdb'), 'tt1375666');
  assert.equal(calls[0].headers['X-API-Key'], 'k');
  assert.deepEqual(plain(calls.slice(1).map((c) => new URL(c.url).searchParams.get('language'))), ['english', 'french'], 'at most two languages (rate limit)');
  assert.deepEqual(plain(results.map((r) => [r.provider, r.id, r.language])).sort(), [['subsource', '1', 'en'], ['subsource', '2', 'fr']]);
});

test('episodes: the season title is matched, other episodes dropped, the episode beats packs and forced tracks rank last', async () => {
  const { calls, client } = api([
    [/\/movies\/search/, { status: 200, data: { data: [
      { movieId: 1, title: 'Breaking Bad', type: 'tvseries', season: 1, subtitleCount: 9 },
      { movieId: 2, title: 'Breaking Bad', type: 'tvseries', season: 2, subtitleCount: 9 },
    ] } }],
    [/\/subtitles\?movieId=2/, { status: 200, data: { data: [
      sub(10, 'Breaking Bad S02E07 - Negro Y Azul (Eng Forced)', { downloads: 900 }),
      sub(11, 'Breaking Bad - Season 2 (WEBRip)', { downloads: 500 }),
      sub(12, 'Breaking.Bad.S02E07.720p'),
      sub(13, 'Breaking.Bad.S02E08.720p', { downloads: 5000 }),
    ] } }],
  ]);
  const results = await client.search({ query: 'Breaking Bad', type: 'episode', season: 2, episode: 7, languages: ['en'] });
  assert.equal(new URL(calls[0].url).searchParams.get('season'), '2');
  assert.deepEqual(plain(results.map((r) => r.id)), ['12', '10', '11']);
  assert.equal(results[2].pack, true);
  assert.equal(results[1].forced, true);
});

test('downloads unzip (deflate or stored) and convert SRT to WebVTT; season packs yield the wanted episode', async () => {
  for (const stored of [false, true]) {
    const { client } = api([[/\/subtitles\/5\/download/, { status: 200, data: zip({ 'Show.S02E06.srt': SRT(6), 'Show.S02E07.srt': SRT(7), '__MACOSX/._x.srt': 'junk' }, stored) }]]);
    const vtt = await client.download('5', { season: 2, episode: 7 });
    assert.match(vtt, /^WEBVTT/);
    assert.match(vtt, /00:00:01\.000 --> 00:00:02\.500\nLine 7/);
  }
  const { client } = api([[/\/subtitles\/6\/download/, { status: 200, data: zip({ 'Show.S02E01.srt': SRT(1) }) }]]);
  await assert.rejects(client.download('6', { season: 2, episode: 7 }), /no file for S02E07/);
});

test('ASS subtitles convert to WebVTT; ANSI text is decoded; a plain subtitle body (not a ZIP) works too', async () => {
  const ass = '[Script Info]\nTitle: x\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:01.50,0:00:03.00,Default,,0,0,0,,{\\i1}Hello{\\i0}, world\\NSecond line\n';
  const { client } = api([
    [/\/subtitles\/7\/download/, { status: 200, data: zip({ 'movie.ass': ass }) }],
    [/\/subtitles\/8\/download/, { status: 200, data: new Uint8Array([...Buffer.from('1\n00:00:01,000 --> 00:00:02,000\nCaf'), 0xe9, 10]) }],
  ]);
  assert.match(await client.download('7'), /00:00:01\.500 --> 00:00:03\.000\nHello, world\nSecond line/);
  assert.match(await client.download('8'), /Café/);
});

test('errors are explained: a missing key, a rejected key and the rate limit', async () => {
  const missing = SS.createSubSource({ request: async () => ({ status: 200, data: {} }), apiKey: '', srtToVtt: Subs.srtToVtt });
  await assert.rejects(missing.search({ query: 'x', type: 'movie' }), /Add a SubSource API key/);
  for (const [status, message] of [[401, /rejected the API key/], [429, /60 requests a minute/]]) {
    const { client } = api([[/./, { status, data: {} }]]);
    await assert.rejects(client.search({ query: 'x', type: 'movie' }), message);
  }
});

test('ZIP64 archives (sizes in the extra field) unzip like any other', async () => {
  const { client } = api([[/\/subtitles\/9\/download/, { status: 200, data: zip({ '2x07-Negro y Azul.srt': SRT(7) }, false, true) }]]);
  assert.match(await client.download('9', { season: 2, episode: 7 }), /Line 7/);
});

test('a text search only accepts titles that really match (no "Dancing with the Stars" for "Mating Season")', async () => {
  const { client, calls } = api([
    [/\/movies\/search/, { status: 200, data: { data: [
      { movieId: 9, title: 'Dancing with the Stars: The Next Pro', type: 'tvseries', season: 1, subtitleCount: 4 },
    ] } }],
  ]);
  assert.deepEqual(plain(await client.search({ query: 'Mating Season', type: 'episode', season: 1, episode: 2, languages: ['en'] })), []);
  assert.equal(calls.length, 1, 'no subtitle list is fetched for a wrong title');
  assert.equal(SS.sameTitle('Mating Season', ['Mating Season'], 2026, 2026), true);
  assert.equal(SS.sameTitle('The Office', ['Office (US)'], 2005, 2005), true);
  assert.equal(SS.sameTitle('Spider-Noir', ['Spider Noir'], null, 2026), true);
  assert.equal(SS.sameTitle('Inception', ['Inception'], 2010, 1999), false, 'same name, different year');
  assert.equal(SS.sameTitle('Up', ['Upload'], null, null), false);
});
