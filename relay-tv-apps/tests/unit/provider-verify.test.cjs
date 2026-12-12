'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');

const DOC = `Link  : http://abc.first.example/get.php?username=doc-user&password=doc-pass&type=m3u_plus&output=mpegts

👤 Username: doc-user
🔑 Password: doc-pass
🌐 Server URL (Most Apps): http://abc.first.example
📺 Server URL (IPTV Smarters on Samsung/LG): http://abc.second.example
📦 Package: 24 Hours`;

function fakeProvider(overrides = {}) {
  const data = {
    '': { user_info: { auth: 1, status: 'Active', allowed_output_formats: ['ts', 'm3u8'] }, server_info: { url: 'abc.first.example' } },
    get_live_categories: [{ category_id: '1', category_name: 'News' }],
    get_live_streams: [{ stream_id: 4, name: 'News', category_id: '1' }],
    get_vod_categories: [{ category_id: '2', category_name: 'Films' }],
    get_vod_streams: [{ stream_id: 5, name: 'Film', category_id: '2', container_extension: 'mkv' }],
    get_series_categories: [{ category_id: '3', category_name: 'Shows' }],
    get_series: [{ series_id: 6, name: 'Show', category_id: '3' }],
    get_series_info: { episodes: { '1': [{ id: 7, episode_num: 1, container_extension: 'mp4' }] } },
    ...overrides,
  };
  const requests = [];
  const fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    requests.push({ url, init });
    if (url.pathname.endsWith('/player_api.php')) return Response.json(data[url.searchParams.get('action') || '']);
    const type = url.pathname.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : url.pathname.endsWith('.ts') ? 'video/mp2t' : 'video/mp4';
    return new Response(new Uint8Array(2048), { status: init.headers && init.headers.Range ? 206 : 200, headers: { 'content-type': type } });
  };
  return { data, requests, fetch };
}

test('credential document yields one connection per documented server with the shared credentials', async () => {
  const { parseCredentialDocument } = await import('../../scripts/provider-verify.mjs');
  const connections = parseCredentialDocument(DOC);
  assert.deepEqual(connections.map(c => c.url), ['http://abc.first.example', 'http://abc.second.example']);
  assert.ok(connections.every(c => c.user === 'doc-user' && c.pass === 'doc-pass'));
  assert.deepEqual(connections.map(c => c.label), ['*.first.example', '*.second.example']);
  assert.throws(() => parseCredentialDocument('no link here'), /credential/i);
});

test('full verification fetches catalog, series and every stream kind on a host and redacts secrets', async () => {
  const { verifyConnection } = await import('../../scripts/provider-verify.mjs');
  const provider = fakeProvider();
  const result = await verifyConnection({ label: '*.first.example', url: 'http://abc.first.example', user: 'doc-user', pass: 'doc-pass' }, { fetch: provider.fetch, full: true });
  assert.equal(result.verified, true);
  assert.deepEqual(result.counts, { live: 1, movies: 1, series: 1 });
  assert.equal(result.series.episodes, 1);
  assert.deepEqual(Object.keys(result.streams).sort(), ['live-m3u8', 'live-ts', 'movie', 'series']);
  assert.ok(Object.values(result.streams).every(s => s.ok && s.status >= 200 && s.status < 300));
  const text = JSON.stringify(result);
  assert.doesNotMatch(text, /doc-user|doc-pass|abc\.first/);
  assert.ok(provider.requests.some(r => r.url.pathname === '/live/doc-user/doc-pass/4.ts'));
  assert.ok(provider.requests.some(r => r.url.pathname === '/movie/doc-user/doc-pass/5.mkv'));
  assert.ok(provider.requests.some(r => r.url.pathname === '/series/doc-user/doc-pass/7.mp4'));
});

test('verification reports the failing phase without stopping other hosts', async () => {
  const { verifyConnection, verifyConnections } = await import('../../scripts/provider-verify.mjs');
  const bad = fakeProvider({ '': { user_info: { auth: 0 } } });
  const rejected = await verifyConnection({ label: '*.x', url: 'http://a.x', user: 'u', pass: 'p' }, { fetch: bad.fetch, full: true });
  assert.equal(rejected.verified, false); assert.equal(rejected.phase, 'authentication');
  const down = await verifyConnection({ label: '*.x', url: 'http://a.x', user: 'u', pass: 'p' }, { fetch: async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }); } });
  assert.equal(down.failure, 'ENOTFOUND');
  const good = fakeProvider();
  const all = await verifyConnections([
    { label: '*.one', url: 'http://a.one', user: 'u', pass: 'p' }, { label: '*.two', url: 'http://a.two', user: 'u', pass: 'p' },
  ], { fetch: async (input, init) => (String(input).includes('a.two') ? bad : good).fetch(input, init), full: false });
  assert.equal(all.verified, false);
  assert.deepEqual(all.hosts.map(h => [h.label, h.verified]), [['*.one', true], ['*.two', false]]);
});

test('an advertised HLS format that serves MPEG-TS is reported as a warning while TS playback still verifies', async () => {
  const { verifyConnection } = await import('../../scripts/provider-verify.mjs');
  const provider = fakeProvider();
  const fetchTsForEverything = (input, init) => provider.fetch(String(input).replace(/\.m3u8$/, '.ts'), init);
  const result = await verifyConnection({ label: '*.first.example', url: 'http://abc.first.example', user: 'doc-user', pass: 'doc-pass' }, { fetch: fetchTsForEverything, full: true });
  assert.equal(result.verified, true);
  assert.equal(result.streams['live-m3u8'].hls, false);
  assert.equal(result.streams['live-ts'].hls, undefined);
  assert.match(result.warnings.join(' '), /HLS/);
  const honest = await verifyConnection({ label: '*.first.example', url: 'http://abc.first.example', user: 'doc-user', pass: 'doc-pass' }, { fetch: provider.fetch, full: true });
  assert.equal(honest.streams['live-m3u8'].hls, true);
  assert.deepEqual(honest.warnings, []);
});
