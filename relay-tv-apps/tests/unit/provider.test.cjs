'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../../desktop/provider.cjs'), 'utf8');

function fixture(t, fetchOverride, timers = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-provider-unit-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const requests = [];
  const fileSystem = { ...fs };
  const data = {
    '': { user_info: { auth: 1, status: 'Active' }, server_info: {} },
    get_live_categories: [{ category_id: '1', category_name: 'News' }],
    get_live_streams: [{ stream_id: 4, name: 'News', category_id: '1' }],
    get_vod_categories: [], get_series_categories: [], get_vod_streams: [], get_series: [],
  };
  const electron = {
    app: { getPath: () => dir },
    safeStorage: { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from(s), decryptString: (b) => b.toString() },
    net: { fetch: async (url, init) => {
      requests.push({ url, init });
      if (fetchOverride) return fetchOverride(url, init, data);
      return new Response(JSON.stringify(data[new URL(url).searchParams.get('action') || '']));
    } },
  };
  const reads = [];
  const realRead = fileSystem.readFileSync;
  fileSystem.readFileSync = (file, ...rest) => { reads.push(String(file)); return realRead(file, ...rest); };
  const globals = { process, Buffer, URL, Response, Headers, AbortController, console, setTimeout, clearTimeout, atob, TextDecoder, TextEncoder, Uint8Array, Date, Map, Set, Promise, ...timers };
  const load = (file, filename) => { const m = { exports: {} }; vm.runInNewContext(fs.readFileSync(file, 'utf8'), { ...globals, module: m, require: resolve }, { filename }); return m.exports; };
  const resolve = (id) => id === 'electron' ? electron : id === 'node:fs' ? fileSystem
    : id === './media.cjs' ? { probe: async () => { throw new Error('no media engine in this fixture'); }, cachedProbe: () => null, teeProbe: (body) => ({ stream: body, info: Promise.reject(new Error('no media engine in this fixture')) }), plan: () => ({ mode: 'direct', audio: 0 }), open: () => { throw new Error('unused'); } }
    : /provider-client\.js$/.test(id) ? load(path.join(__dirname, '../../shell/provider-client.js'), 'provider-client.js')
    : /subtitles\.js$/.test(id) ? load(path.join(__dirname, '../../shell/subtitles.js'), 'subtitles.js') : id === './vod-cache.cjs' ? require('../../desktop/vod-cache.cjs') : id === './downloads.cjs' ? require('../../desktop/downloads.cjs') : /^\.\/[a-z0-9-]+\.cjs$/.test(id) ? require(path.join(__dirname, '../../desktop', id)) : require(id);
  const module = { exports: {} };
  vm.runInNewContext(source, { ...globals, module, require: resolve, __dirname: path.join(__dirname, '../../desktop') }, { filename: 'provider.cjs' });
  t.after(() => module.exports.shutdown());
  return { provider: module.exports, dir, electron, requests, data, fileSystem, reads };
}
const input = { url: 'https://provider.test', user: 'alice', pass: 'secret' };

test('invalid hosts are rejected and passwords are preserved exactly', (t) => {
  const { provider } = fixture(t);
  for (const url of ['', 'ftp://provider.test', 'http://', 'https://user:pass@provider.test']) {
    assert.throws(() => provider.normalizeConnection({ ...input, url }), /server address/i);
  }
  assert.equal(provider.normalizeConnection({ ...input, pass: ' secret ' }).pass, ' secret ');
  const full = provider.normalizeConnection({ url: 'https://provider.test/get.php?username=a&password=b%2Fc' });
  assert.equal(full.user, 'a'); assert.equal(full.pass, 'b/c');
});

test('failed imports settle cleanly and permit a subsequent import', async (t) => {
  const { provider, data } = fixture(t);
  data[''].user_info.auth = 0;
  await assert.rejects(provider.connect(input), /Invalid username/);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(await provider.getCatalog(), null);
  data[''].user_info.auth = 1;
  await provider.connect(input);
  assert.equal((await provider.status()).connected, true);
});

test('overlapping imports are rejected rather than mixing account state', async (t) => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const { provider } = fixture(t, async (url, init, data) => {
    await gate;
    return new Response(JSON.stringify(data[new URL(url).searchParams.get('action') || '']));
  });
  const first = provider.connect(input);
  const second = provider.connect({ ...input, user: 'bob' });
  release();
  await assert.rejects(second, /already in progress/);
  await first;
});

test('forget during import leaves no connected account or cached catalog', async (t) => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const { provider } = fixture(t, async (url, init, data) => {
    await gate;
    return new Response(JSON.stringify(data[new URL(url).searchParams.get('action') || '']));
  });
  const pending = provider.connect(input);
  const forgotten = provider.forget();
  release();
  await pending; await forgotten;
  assert.equal((await provider.status()).connected, false);
  assert.equal(await provider.getCatalog(), null);
});

test('API timeout remains active while the response body is being read', async (t) => {
  let expire; const delays = [];
  const { provider } = fixture(t, async (_url, init) => ({
    ok: true,
    json: () => new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
      setImmediate(() => expire());
    }),
  }), { setTimeout: (fn, ms) => { expire = fn; delays.push(ms); return 1; }, clearTimeout: () => { expire = () => {}; } });
  await assert.rejects(provider.connect(input), /too long to respond/);
  assert.ok(delays.every((ms) => ms >= 300_000), `catalog requests must allow at least 5 minutes, got ${delays}`);
});

test('malformed catalog responses fail without replacing a saved catalog', async (t) => {
  const { provider, data } = fixture(t);
  await provider.connect(input);
  const saved = JSON.stringify(await provider.getCatalog());
  data.get_live_streams = { error: 'not a list' };
  await assert.rejects(provider.connect(input), /valid.*list/i);
  assert.equal(JSON.stringify(await provider.getCatalog()), saved);
});

test('reserved characters in stream credentials stay within their URL segments', async (t) => {
  const { provider, requests } = fixture(t);
  await provider.connect({ ...input, user: 'a/b', pass: 'x?#' });
  await provider.proxyStream(new Request('https://app.test/stream'), 'live', '4');
  assert.equal(requests.at(-1).url, 'https://provider.test/live/a%2Fb/x%3F%23/4.ts');
});

test('cancelled imports never commit credentials or catalog', async (t) => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const { provider } = fixture(t, async (url, init, data) => {
    await gate;
    return new Response(JSON.stringify(data[new URL(url).searchParams.get('action') || '']));
  });
  const pending = provider.connect(input);
  provider.cancelConnect(); release();
  await assert.rejects(pending, /cancelled/);
  assert.equal((await provider.status()).connected, false);
  assert.equal(await provider.getCatalog(), null);
});

test('failed secure storage or atomic commit preserves the previous account', async (t) => {
  const { provider, electron, dir, fileSystem } = fixture(t);
  await provider.connect(input);
  const saved = fs.readFileSync(path.join(dir, 'provider.json'), 'utf8');
  electron.safeStorage.isEncryptionAvailable = () => false;
  await assert.rejects(provider.connect({ ...input, url: 'https://new.test' }), /Secure credential storage/);
  assert.equal(fs.readFileSync(path.join(dir, 'provider.json'), 'utf8'), saved);
  electron.safeStorage.isEncryptionAvailable = () => true;
  fileSystem.renameSync = () => { throw new Error('test atomic commit denied'); };
  await assert.rejects(provider.connect({ ...input, url: 'https://new.test' }), /atomic commit denied/);
  assert.equal(fs.existsSync(path.join(dir, 'provider.json.tmp')), false);
  assert.equal(fs.readFileSync(path.join(dir, 'provider.json'), 'utf8'), saved);
  assert.equal((await provider.getCatalog()).playlist.host, input.url);
});

test('corrupt cached catalogs and unavailable credentials are not exposed as a usable library', async (t) => {
  const { provider, dir, electron } = fixture(t);
  await provider.connect(input);
  const filename = path.join(dir, 'provider.json');
  const saved = fs.readFileSync(filename, 'utf8');
  const damaged = JSON.parse(saved); damaged.catalog.liveCategories = null;
  fs.writeFileSync(filename, JSON.stringify(damaged));
  assert.equal(await provider.getCatalog(), null);
  fs.writeFileSync(filename, saved);
  electron.safeStorage.decryptString = () => { throw new Error('test keychain unavailable'); };
  assert.equal(await provider.getCatalog(), null);
  assert.equal((await provider.status()).connected, false);
});

test('complete catalog and prefixed provider endpoints survive import', async (t) => {
  const { provider, data, requests } = fixture(t);
  data.get_vod_categories = [1,2,3,4].map(id => ({category_id: String(id), category_name: `Category ${id}`}));
  data.get_vod_streams = Array.from({length:205}, (_,n) => ({stream_id:n+1,name:`Movie ${n}`,category_id:String(n%4+1)}));
  data.get_series = Array.from({length:161}, (_,n) => ({series_id:n+1,name:`Series ${n}`,category_id:'4'}));
  await provider.connect({...input, url:'https://provider.test/iptv/get.php'});
  const catalog = await provider.getCatalog();
  assert.equal(catalog.movies.length,205); assert.equal(catalog.series.length,161);
  assert.ok(requests.every(r => new URL(r.url).pathname === '/iptv/player_api.php'));
  assert.equal(requests.filter(r => new URL(r.url).searchParams.has('category_id')).length,0);
  await provider.proxyStream(new Request('https://app.test/stream'),'live','4');
  assert.equal(new URL(requests.at(-1).url).pathname,'/iptv/live/alice/secret/4.ts');
});

test('stream proxy preserves ranges, status and cancellation and sends no HEAD body', async (t) => {
  const { provider, requests } = fixture(t, async (url, init, data) => {
    if (new URL(url).pathname.startsWith('/movie/')) return new Response(init.method === 'HEAD' ? null : 'part', {
      status: 206, headers: { 'content-type': 'video/mp4', 'content-range': 'bytes 10-13/100', 'accept-ranges': 'bytes' },
    });
    return Response.json(data[new URL(url).searchParams.get('action') || '']);
  });
  await provider.connect(input);
  const request = new Request('https://app.test/stream', { headers: { Range: 'bytes=10-13' } });
  const response = await provider.proxyStream(request, 'movie', '1.mp4');
  assert.equal(response.status, 206); assert.equal(response.headers.get('content-range'), 'bytes 10-13/100');
  // The single-connection cache downloads onward from the first byte the player asked for.
  const movieRequests = () => requests.filter((r) => new URL(r.url).pathname.startsWith('/movie/'));
  assert.equal(movieRequests()[0].init.headers.Range, 'bytes=10-');
  assert.equal(await response.text(), 'part');
  const opened = movieRequests().length;
  const head = await provider.proxyStream(new Request('https://app.test/stream', { method: 'HEAD', headers: { Range: 'bytes=10-13' } }), 'movie', '1.mp4');
  assert.equal(head.status, 206); assert.equal(head.body, null);
  const again = await provider.proxyStream(new Request('https://app.test/stream', { headers: { Range: 'bytes=11-12' } }), 'movie', '1.mp4');
  assert.equal(await again.text(), 'ar', 'cached bytes are served without asking the provider again');
  assert.ok(movieRequests().length <= opened + 3, 'a misbehaving provider is not hammered');
  const post = await provider.proxyStream(new Request('https://app.test/stream', { method: 'POST' }), 'movie', '1.mp4');
  assert.equal(post.status, 405);
});

test('legacy cache loads only with matching credentials; damaged new account never falls back to stale legacy data', async (t) => {
  const { provider, dir } = fixture(t);
  await provider.connect(input);
  const filename = path.join(dir, 'provider.json');
  const payload = JSON.parse(fs.readFileSync(filename, 'utf8'));
  fs.writeFileSync(path.join(dir, 'catalog.json'), JSON.stringify(payload.catalog));
  fs.writeFileSync(filename, JSON.stringify({ enc: payload.enc }));
  assert.equal((await provider.getCatalog()).playlist.host, input.url);
  const wrongHost = { ...payload.catalog, playlist: { ...payload.catalog.playlist, host: 'https://wrong.test' } };
  fs.writeFileSync(path.join(dir, 'catalog.json'), JSON.stringify(wrongHost));
  assert.equal(await provider.getCatalog(), null);
  fs.writeFileSync(path.join(dir, 'catalog.json'), JSON.stringify(payload.catalog));
  fs.writeFileSync(filename, JSON.stringify({ ...payload, catalog: null }));
  assert.equal(await provider.getCatalog(), null);
});

test('cancellation aborts pending HTTP calls and a later import can proceed', async (t) => {
  let pending = true;
  const { provider } = fixture(t, async (url, init, data) => {
    if (pending) return new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(Object.assign(new Error('test aborted'), { name: 'AbortError' }))));
    return Response.json(data[new URL(url).searchParams.get('action') || '']);
  });
  const run = provider.connect(input);
  provider.cancelConnect();
  await assert.rejects(run, /cancelled/);
  pending = false;
  await provider.connect(input);
  assert.equal((await provider.status()).connected, true);
});

test('desktop series details validate membership, parse objects, cache and invalidate on account change', async (t) => {
  const {provider,data,requests}=fixture(t);
  data.get_series=[{series_id:8,name:'Show',category_id:'1'}];
  data.get_series_info={episodes:{'2':[{id:'92',episode_num:2,container_extension:'../bad'},{id:'91',episode_num:1,container_extension:'mkv'},{id:'NaN'}],'1':[{id:'81',episode_num:1}]},info:{name:'Show'}};
  await assert.rejects(provider.getSeries(8),/not in/);
  await provider.connect(input);
  const result=await provider.getSeries(8);
  assert.deepEqual(Array.from(result.seasons,s=>s.number),[1,2]);
  assert.deepEqual(Array.from(result.seasons[1].episodes,e=>e.id),[91,92]);
  assert.equal(result.seasons[1].episodes[1].ext,'mp4');
  const count=requests.length;await provider.getSeries(8);assert.equal(requests.length,count);
  await assert.rejects(provider.getSeries(999),/not in/);
  await provider.connect({...input,user:'bob'});await provider.getSeries(8);assert.ok(requests.length>count);
  await provider.forget();await assert.rejects(provider.getSeries(8),/not in/);
});

test('stream requests reuse the loaded account instead of re-reading the catalog file each time', async (t) => {
  const { provider, reads, dir } = fixture(t);
  await provider.connect(input);
  await provider.status();
  const file = path.join(dir, 'provider.json');
  const before = reads.filter((f) => f === file).length;
  for (let i = 0; i < 5; i += 1) await provider.proxyStream(new Request('https://app.test/stream'), 'live', '4');
  await provider.status();
  assert.equal(reads.filter((f) => f === file).length, before, 'account file must not be parsed per stream request');
  await provider.forget();
  assert.equal((await provider.status()).connected, false);
});

test('desktop shares the portable client: an M3U link without credentials gets the M3U explanation', (t) => {
  const { provider } = fixture(t);
  assert.throws(() => provider.normalizeConnection({ type: 'm3u', url: 'https://cdn.example/list.m3u8' }), /Plain M3U files are not supported yet/);
});

test('refresh re-imports with the stored credentials and replaces the cached catalog', async (t) => {
  const { provider, data, requests } = fixture(t);
  await assert.rejects(provider.refresh(), /No playlist is connected/);
  await provider.connect({ ...input, name: 'Mine' });
  data.get_live_streams = [{ stream_id: 4, name: 'News', category_id: '1' }, { stream_id: 5, name: 'Sport', category_id: '1' }];
  const before = requests.length;
  const summary = await provider.refresh();
  assert.ok(requests.length > before, 'refresh must contact the provider again');
  assert.equal(summary.counts.live, 2);
  assert.equal(summary.playlist.name, 'Mine');
  assert.equal((await provider.getCatalog()).liveStreams.length, 2);
});

test('desktop getEpg fetches short EPG per channel with a cache and never throws for channels without data', async (t) => {
  const { provider, data, requests } = fixture(t);
  const b = (s) => Buffer.from(s).toString('base64');
  data.get_simple_data_table = { epg_listings: [{ title: b('Now'), description: b('d'), start_timestamp: '100', stop_timestamp: '200' }] };
  await assert.rejects(provider.getEpg([4]), /No playlist/);
  await provider.connect(input);
  const n = requests.length;
  const r = await provider.getEpg([4, 5, 4]);
  assert.equal(r[4][0].title, 'Now'); assert.equal(r[4][0].start, 100);
  assert.equal(requests.length - n, 2);
  await provider.getEpg([4]);
  assert.equal(requests.length - n, 2, 'cached');
  data.get_simple_data_table = { error: 'nope' };
  const r2 = await provider.getEpg([6]);
  assert.equal(r2[6], null, 'a failing channel is reported as unknown');
});

// ---- media engine integration ------------------------------------------------------------------
function mediaFixture(t, info, overrides = {}) {
  const opened = [];
  const cached = new Map();
  const media = {
    cached,
    cachedProbe: (url) => cached.get(url) || null,
    teeProbe: (body, url) => { const result = Promise.resolve({ duration: 100, container: 'mov,mp4', video: { codec: 'h264' }, audio: [{ index: 0, codec: 'aac', channels: 2, lang: 'eng', label: 'English' }], subtitles: [], ...info }); cached.set(url, result); return { stream: body, info: result }; },
    probe: async (url) => ({ duration: 100, container: 'mov,mp4', video: { codec: 'h264' }, audio: [{ index: 0, codec: 'aac', channels: 2, lang: 'eng', label: 'English' }], ...info }),
    plan: (i, opts) => { const chosen = Number.isInteger(opts.audio) ? opts.audio : 0; const track = i.audio[chosen]; if (track && track.codec !== 'aac') return { mode: 'remux', audio: chosen, reason: 'unsupported-audio' }; if (chosen) return { mode: 'remux', audio: chosen, reason: 'track-selection' }; return { mode: 'direct', audio: 0 }; },
    open: (url, decision, opts) => { opened.push({ url, decision, opts }); const { Readable } = require('node:stream'); return Readable.from([Buffer.from('remuxed')]); },
    openSubtitles: (url, index) => { opened.push({ url, subtitles: index }); const { Readable } = require('node:stream'); return Readable.from([Buffer.from('WEBVTT\n\n')]); },
    ...overrides,
  };
  const base = fixture(t, undefined, {});
  // Re-load the provider with the media module injected so the proxy can use it.
  const module = { exports: {} };
  const globals = { process, Buffer, URL, Response, Headers, AbortController, console, setTimeout, clearTimeout, atob, TextDecoder, TextEncoder, Uint8Array, Date, Map, Set, Promise, ReadableStream };
  const load = (file, filename) => { const m = { exports: {} }; vm.runInNewContext(fs.readFileSync(file, 'utf8'), { ...globals, module: m, require: resolve }, { filename }); return m.exports; };
  const resolve = (id) => id === 'electron' ? base.electron : id === 'node:fs' ? base.fileSystem : id === './media.cjs' ? media
    : /provider-client\.js$/.test(id) ? load(path.join(__dirname, '../../shell/provider-client.js'), 'provider-client.js')
    : /subtitles\.js$/.test(id) ? load(path.join(__dirname, '../../shell/subtitles.js'), 'subtitles.js') : id === './vod-cache.cjs' ? require('../../desktop/vod-cache.cjs') : id === './downloads.cjs' ? require('../../desktop/downloads.cjs') : /^\.\/[a-z0-9-]+\.cjs$/.test(id) ? require(path.join(__dirname, '../../desktop', id)) : require(id);
  vm.runInNewContext(source, { ...globals, module, require: resolve, __dirname: path.join(__dirname, '../../desktop') }, { filename: 'provider.cjs' });
  t.after(() => module.exports.shutdown());
  return { provider: module.exports, requests: base.requests, opened, media, cached };
}

test('media info for a title lists its real audio tracks and duration without exposing credentials', async (t) => {
  const { provider } = mediaFixture(t, { audio: [{ index: 0, codec: 'aac', channels: 2, lang: 'eng', label: 'English' }, { index: 1, codec: 'ac3', channels: 6, lang: 'fra', label: 'Français · AC3 5.1' }] });
  await assert.rejects(provider.mediaInfo('movie', 1, 'mkv'), /No playlist/);
  await provider.connect(input);
  const info = await provider.mediaInfo('movie', 1, 'mkv');
  assert.equal(info.duration, 100);
  assert.equal(JSON.stringify(info.audio.map((a) => a.label)), JSON.stringify(['English', 'Français · AC3 5.1']));
  assert.equal(JSON.stringify(info.plan), JSON.stringify({ mode: 'direct', audio: 0 }));
  assert.doesNotMatch(JSON.stringify(info), /alice|secret/);
});

test('stream proxy passes natively playable media through and remuxes when a non-default or unsupported audio track is requested', async (t) => {
  const { provider, requests, opened } = mediaFixture(t, { audio: [{ index: 0, codec: 'aac', channels: 2, lang: 'eng', label: 'English' }, { index: 1, codec: 'ac3', channels: 6, lang: 'fra', label: 'Français' }] });
  await provider.connect(input);
  const direct = await provider.proxyStream(new Request('https://app.test/stream/movie/1.mkv'), 'movie', '1.mkv');
  assert.equal(direct.status, 200); assert.equal(opened.length, 0);
  assert.equal(new URL(requests.at(-1).url).pathname, '/movie/alice/secret/1.mkv');
  const remuxed = await provider.proxyStream(new Request('https://app.test/stream/movie/1.mkv?audio=1&t=120'), 'movie', '1.mkv');
  assert.equal(remuxed.status, 200);
  assert.equal(remuxed.headers.get('content-type'), 'video/mp4');
  assert.equal(opened.length, 1);
  assert.equal(opened[0].decision.audio, 1); assert.equal(opened[0].opts.start, 120); assert.equal(opened[0].opts.kind, 'movie');
  assert.equal(await remuxed.text(), 'remuxed');
  const live = await provider.proxyStream(new Request('https://app.test/stream/live/4?audio=1'), 'live', '4');
  assert.equal(live.headers.get('content-type'), 'video/mp2t');
  assert.equal(opened.at(-1).opts.kind, 'live');
});

test('stream proxy remuxes automatically when the default audio track cannot be decoded natively', async (t) => {
  const { provider, opened } = mediaFixture(t, { audio: [{ index: 0, codec: 'ac3', channels: 6, lang: 'eng', label: 'English · AC3 5.1' }] });
  await provider.connect(input);
  const first = await provider.proxyStream(new Request('https://app.test/stream/movie/1.mkv'), 'movie', '1.mkv');
  assert.equal(first.status, 200); assert.equal(opened.length, 0, 'the first request streams while the bytes are inspected');
  // The player learns from the media info that the audio is AC3 and restarts through the remux path.
  const res = await provider.proxyStream(new Request('https://app.test/stream/movie/1.mkv?audio=0'), 'movie', '1.mkv');
  assert.equal(res.status, 200);
  assert.equal(opened.length, 1);
  assert.equal(opened[0].decision.reason, 'unsupported-audio');
});

test('subtitle proxy streams the requested text track as WebVTT', async (t) => {
  const { provider, opened } = mediaFixture(t, { subtitles: [{ index: 0, codec: 'subrip', lang: 'eng', label: 'English' }] });
  await provider.connect(input);
  const info = await provider.mediaInfo('movie', 1, 'mkv');
  assert.equal(info.subtitles[0].label, 'English');
  const res = await provider.proxySubtitles(new Request('https://app.test/subs/movie/1.mkv?track=1'), 'movie', '1.mkv');
  assert.equal(res.status, 200); assert.match(res.headers.get('content-type'), /text\/vtt/);
  assert.equal(await res.text(), 'WEBVTT\n\n');
  assert.equal(opened.at(-1).subtitles, 1);
  // ffmpeg reads the title through the VOD cache's localhost URL: no credentials, no extra connection.
  assert.match(opened.at(-1).url, /^http:\/\/127\.0\.0\.1:\d+\/v\/[0-9a-f]{32}$/);
});

test('a movie opens at once even while the panel still counts a closed connection (no 8 s slot poll)', async (t) => {
  // The panel's active_cons lags for seconds after a stream or probe closes; polling it before every
  // open delayed each start. A real refusal is retried after a slot wait (see the next test).
  const activeCons = '1';
  const polls = [];
  const { provider } = fixture(t, async (url, init, data) => {
    const action = new URL(url).searchParams.get('action') || '';
    if (new URL(url).pathname.startsWith('/movie/')) return new Response('bytes', { status: 206, headers: { 'content-type': 'video/mp4', 'content-range': 'bytes 0-4/5' } });
    if (action === '') { polls.push(Date.now()); return Response.json({ user_info: { auth: 1, status: 'Active', max_connections: '1', active_cons: activeCons }, server_info: {} }); }
    return Response.json(data[action]);
  });
  await provider.connect(input);
  polls.length = 0;
  const started = Date.now();
  const res = await provider.proxyStream(new Request('https://app.test/stream/movie/1.mp4'), 'movie', '1.mp4');
  assert.equal(res.status, 200);
  assert.ok(Date.now() - started < 1000, 'no slot wait before opening');
  assert.equal(polls.length, 0, 'the account was not polled before the stream opened');
});

test('live channels stream without a separate probe connection; VOD still probes once', async (t) => {
  let probes = 0;
  const { provider } = mediaFixture(t, {}, { probe: async () => { probes++; return { duration: 0, container: 'mpegts', video: { codec: 'h264' }, audio: [{ index: 0, codec: 'aac', channels: 2, lang: '', label: 'Original' }] }; } });
  await provider.connect(input);
  const live = await provider.proxyStream(new Request('https://app.test/stream/live/4'), 'live', '4');
  assert.equal(live.status, 200); assert.equal(probes, 0, 'a live stream must not spend a connection on ffprobe');
  await provider.proxyStream(new Request('https://app.test/stream/movie/1.mkv'), 'movie', '1.mkv');
  assert.equal(probes, 0, 'VOD learns its tracks from the streamed bytes, not from a separate probe');
});

test('stream proxy retries an upstream request the panel refuses (406/403/503) before giving up', async (t) => {
  let attempts = 0;
  const { provider } = fixture(t, async (url, init, data) => {
    const u = new URL(url);
    if (u.pathname.startsWith('/live/')) { attempts++; return attempts < 3 ? new Response('busy', { status: 406 }) : new Response('ts', { status: 200, headers: { 'content-type': 'video/mp2t' } }); }
    const action = u.searchParams.get('action') || '';
    if (action === '') return Response.json({ user_info: { auth: 1, status: 'Active', max_connections: '1', active_cons: '0' }, server_info: {} });
    return Response.json(data[action]);
  });
  await provider.connect(input);
  const res = await provider.proxyStream(new Request('https://app.test/stream/live/4'), 'live', '4');
  assert.equal(res.status, 200); assert.equal(attempts, 3);
  attempts = -100; // keeps refusing
  const refused = await provider.proxyStream(new Request('https://app.test/stream/live/4'), 'live', '4');
  assert.equal(refused.status, 406, 'a persistent refusal is reported as-is');
});

test('VOD streams start without a prior probe; media info comes from the stream itself and a remux is only used on request', async (t) => {
  let probes = 0, tees = 0;
  const info = { duration: 100, container: 'matroska,webm', video: { codec: 'h264' }, audio: [{ index: 0, codec: 'aac', channels: 2, lang: 'eng', label: 'English' }], subtitles: [] };
  const seen = new Map();
  const { provider, opened } = mediaFixture(t, {}, {
    probe: async () => { probes++; return info; },
    cachedProbe: (url) => seen.get(url) || null,
    teeProbe: (body, url) => { tees++; seen.set(url, Promise.resolve(info)); return { stream: body, info: Promise.resolve(info) }; },
  });
  await provider.connect(input);
  const res = await provider.proxyStream(new Request('https://app.test/stream/movie/1.mkv'), 'movie', '1.mkv');
  assert.equal(res.status, 200); assert.equal(probes, 0, 'no separate probe connection before the stream'); assert.equal(tees, 1); assert.equal(opened.length, 0);
  const meta = await provider.mediaInfo('movie', 1, 'mkv');
  assert.equal(meta.duration, 100); assert.equal(probes, 0, 'media info is served from the tee, not a new connection');
  const remuxed = await provider.proxyStream(new Request('https://app.test/stream/movie/1.mkv?audio=0&t=30'), 'movie', '1.mkv');
  assert.equal(remuxed.headers.get('x-relay-engine'), 'remux'); assert.equal(opened.length, 1);
});

test('stream proxy transcodes with deinterlacing when the player asks for it, for live and VOD alike', async (t) => {
  const { provider, opened } = mediaFixture(t, {}, { plan: (i, opts) => opts.deinterlace ? { mode: 'transcode', audio: opts.audio || 0, reason: 'deinterlace', deinterlace: true } : { mode: 'direct', audio: 0 } });
  await provider.connect(input);
  const live = await provider.proxyStream(new Request('https://app.test/stream/live/4?deint=1'), 'live', '4');
  assert.equal(live.status, 200); assert.equal(live.headers.get('x-relay-engine'), 'transcode');
  assert.equal(opened.at(-1).decision.deinterlace, true); assert.equal(opened.at(-1).opts.kind, 'live');
  await provider.proxyStream(new Request('https://app.test/stream/movie/1.mkv'), 'movie', '1.mkv'); // learns the media info
  const vod = await provider.proxyStream(new Request('https://app.test/stream/movie/1.mkv?deint=1&t=30'), 'movie', '1.mkv');
  assert.equal(vod.headers.get('x-relay-engine'), 'transcode');
  assert.equal(opened.at(-1).decision.reason, 'deinterlace'); assert.equal(opened.at(-1).opts.start, 30);
});

test('stream URL, subtitle hash and allow-listed network requests serve the player without leaking credentials elsewhere', async (t) => {
  const size = 200000;
  const { provider, requests } = fixture(t, async (url, init, data) => {
    const u = new URL(url);
    const action = u.searchParams.get('action') || '';
    if (u.pathname.startsWith('/movie/')) {
      const range = /bytes=(\d+)-(\d*)/.exec(init.headers.Range || init.headers.range || '');
      if (!range) return new Response('full', { status: 200 });
      const start = Number(range[1]), end = Math.min(range[2] === '' ? size - 1 : Number(range[2]), size - 1);
      return new Response(new Uint8Array(end - start + 1), { status: 206, headers: { 'content-range': `bytes ${start}-${end}/${size}` } });
    }
    if (u.hostname === 'api.opensubtitles.com') return Response.json({ data: [] }, { headers: { 'content-type': 'application/json' } });
    return Response.json(data[action]);
  });
  await assert.rejects(provider.streamUrlFor('movie', 1, 'mkv'), /No playlist/);
  await provider.connect(input);
  assert.equal(await provider.streamUrlFor('movie', 1, 'mkv'), 'https://provider.test/movie/alice/secret/1.mkv');
  assert.equal(await provider.streamUrlFor('live', 4), 'https://provider.test/live/alice/secret/4.ts');
  const hash = await provider.subtitleHash('movie', 1, 'mkv');
  assert.equal(hash.size, size); assert.equal(hash.hash.length, 16);
  const reads = requests.filter((r) => /\/movie\//.test(r.url));
  assert.ok(reads.length >= 1 && reads.length <= 2, 'the head and tail come through the cache with at most two provider reads');
  assert.ok(reads.every((r) => /^bytes=\d+-/.test(r.init.headers.Range)), 'every provider read is ranged (never the whole file blindly)');
  const res = await provider.netRequest({ url: 'https://api.opensubtitles.com/api/v1/subtitles?query=x', method: 'GET', headers: { 'Api-Key': 'k' }, responseType: 'json' });
  assert.equal(res.status, 200); assert.equal(JSON.stringify(res.data), '{"data":[]}');
  await assert.rejects(provider.netRequest({ url: 'https://evil.example/steal', method: 'GET' }), /not allowed/);
  await assert.rejects(provider.netRequest({ url: 'http://provider.test/live/alice/secret/4.ts', method: 'GET' }), /not allowed/);
});
