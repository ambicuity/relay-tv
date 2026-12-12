'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const S = require('./load-umd.cjs').loadUmd('subtitles.js');

test('SRT converts to WebVTT: header, dot timestamps, positioning tags stripped, CRLF and BOM tolerated', () => {
  const srt = '﻿1\r\n00:00:01,000 --> 00:00:02,500\r\nHello <i>world</i>\r\n{\\an8}Top line\r\n\r\n2\r\n00:01:03,250 --> 00:01:04,000 X1:0\r\nSecond\r\n';
  const vtt = S.srtToVtt(srt);
  assert.ok(vtt.startsWith('WEBVTT\n\n'));
  assert.ok(vtt.includes('00:00:01.000 --> 00:00:02.500\nHello <i>world</i>\nTop line\n'));
  assert.ok(vtt.includes('00:01:03.250 --> 00:01:04.000\nSecond'));
  assert.ok(!vtt.includes('{\\an8}'));
  assert.ok(!vtt.includes('X1:0'), 'SRT-only cue settings are dropped');
  assert.equal(S.srtToVtt('WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nAlready'), 'WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nAlready', 'VTT passes through');
});

test('OpenSubtitles hash follows the published algorithm (size + 64 KB head + 64 KB tail, 64-bit wrap)', () => {
  const zeros = new Uint8Array(65536);
  assert.equal(S.movieHash(131072, zeros, zeros), '0000000000020000');
  const ones = new Uint8Array(65536).fill(1);
  assert.equal(S.movieHash(131072, ones, ones), '4040404040424000');
  assert.equal(S.movieHash(10, new Uint8Array(10), new Uint8Array(10)), '000000000000000a', 'short files hash what exists');
});

test('computeHash reads the two 64 KB ranges through the injected request and gives up without range support', async () => {
  const calls = [];
  const size = 500000;
  const request = async (req) => {
    calls.push(req);
    const range = /bytes=(\d+)-(\d+)/.exec(req.headers.Range);
    const start = Number(range[1]), end = Math.min(Number(range[2]), size - 1);
    return { status: 206, headers: { 'content-range': `bytes ${start}-${end}/${size}` }, data: new Uint8Array(end - start + 1).fill(2).buffer };
  };
  const result = await S.computeHash({ request, url: 'http://h/movie/u/p/1.mkv' });
  assert.equal(result.size, size);
  assert.equal(result.hash.length, 16);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].headers.Range, 'bytes=0-65535');
  assert.equal(calls[1].headers.Range, `bytes=${size - 65536}-${size - 1}`);
  const noRange = await S.computeHash({ request: async () => ({ status: 200, headers: {}, data: new ArrayBuffer(10) }), url: 'http://h/x' });
  assert.equal(noRange, null);
});

test('the OpenSubtitles client searches with hash + query, ranks hash matches first and downloads as VTT', async () => {
  const calls = [];
  const request = async (req) => {
    calls.push(req);
    if (/\/subtitles\?/.test(req.url)) return { status: 200, headers: {}, data: { data: [
      { id: '1', attributes: { language: 'en', release: 'Popular', download_count: 9000, moviehash_match: false, from_trusted: true, files: [{ file_id: 11, file_name: 'a.srt' }] } },
      { id: '2', attributes: { language: 'en', release: 'Exact', download_count: 3, moviehash_match: true, files: [{ file_id: 22, file_name: 'b.srt' }] } },
      { id: '3', attributes: { language: 'fr', release: 'Machine', download_count: 50, ai_translated: true, files: [{ file_id: 33, file_name: 'c.srt' }] } },
    ] } };
    if (/\/download$/.test(req.url)) return { status: 200, headers: {}, data: { link: 'https://dl.example/b.srt', remaining: 9 } };
    if (req.url === 'https://dl.example/b.srt') return { status: 200, headers: {}, data: '1\n00:00:00,000 --> 00:00:01,000\nHi\n' };
    if (/\/login$/.test(req.url)) return { status: 200, headers: {}, data: { token: 'tok' } };
    throw new Error('unexpected ' + req.url);
  };
  const client = S.createOpenSubtitles({ request, apiKey: 'KEY', userAgent: 'RelayTV v2.0' });
  const results = await client.search({ query: 'Film', hash: 'abcd', languages: ['en', 'fr'], type: 'movie' });
  assert.equal(JSON.stringify(results.map((r) => r.release)), JSON.stringify(['Exact', 'Popular', 'Machine']));
  assert.equal(results[0].fileId, 22); assert.equal(results[0].hashMatch, true); assert.equal(results[2].ai, true);
  assert.equal(calls[0].headers['Api-Key'], 'KEY');
  assert.match(calls[0].url, /moviehash=abcd/); assert.match(calls[0].url, /query=Film/); assert.match(calls[0].url, /languages=en%2Cfr|languages=en,fr/);
  const vtt = await client.download(22);
  assert.ok(vtt.startsWith('WEBVTT'));
  assert.equal(calls[1].method, 'POST'); assert.equal(JSON.parse(calls[1].body).file_id, 22);
  const token = await client.login('me', 'secret');
  assert.equal(token, 'tok');
  assert.equal(calls[3].headers.Authorization, undefined, 'login itself carries no bearer token');
  await client.search({ query: 'x' });
  assert.equal(calls[4].headers.Authorization, 'Bearer tok', 'later calls use the session token');
});

test('the OpenSubtitles client explains missing keys, quota and server errors in user terms', async () => {
  const noKey = S.createOpenSubtitles({ request: async () => ({ status: 200, headers: {}, data: {} }), apiKey: '' });
  await assert.rejects(noKey.search({ query: 'x' }), /API key/);
  const quota = S.createOpenSubtitles({ request: async () => ({ status: 406, headers: {}, data: { message: 'limit' } }), apiKey: 'K' });
  await assert.rejects(quota.download(1), /download limit/i);
  const down = S.createOpenSubtitles({ request: async () => ({ status: 503, headers: {}, data: '' }), apiKey: 'K' });
  await assert.rejects(down.search({ query: 'x' }), /OpenSubtitles answered 503/);
  assert.equal(S.languageName('pt-BR'), 'Português (Brasil)');
  assert.equal(S.languageName('zz'), 'ZZ');
});
