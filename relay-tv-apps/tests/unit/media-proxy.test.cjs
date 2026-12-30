'use strict';
// When the iOS player uses the loopback relay (shell/media-proxy.js).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const SOURCE = fs.readFileSync(path.join(__dirname, '../../shell/media-proxy.js'), 'utf8');
const BASE = 'http://127.0.0.1:5000/m/secret/';
const MOVIE = 'http://tv.example:8080/movie/u/p/7.mp4';

async function load({ platform = 'ios', base = async () => ({ base: BASE }) } = {}) {
  const calls = [], listeners = {};
  const plugin = { base: (o) => { calls.push(o.restart); return base(); }, addListener: (n, f) => { listeners[n] = f; } };
  const window = { Capacitor: { isNativePlatform: () => true, isPluginAvailable: () => true, getPlatform: () => platform, registerPlugin: () => plugin } };
  vm.runInNewContext(SOURCE, { window, URL, console: { warn() {} } });
  await new Promise(setImmediate);
  return { proxy: window.__relayMediaProxy, calls, listeners, window };
}

test('live MPEG-TS always goes through the relay; Android never does', async () => {
  const { proxy } = await load();
  assert.equal(proxy.live('http://tv.example/live/u/p/1.ts'), BASE + 'live.ts?u=' + encodeURIComponent('http://tv.example/live/u/p/1.ts'));
  assert.equal((await load({ platform: 'android' })).proxy, undefined);
});

test('a movie starts direct, retries once through the relay, then the provider is remembered', async () => {
  const { proxy } = await load();
  const relayed = BASE + 'vod.mp4?u=' + encodeURIComponent(MOVIE);
  assert.equal(proxy.first(MOVIE), MOVIE);
  assert.equal(proxy.retry(MOVIE, MOVIE), relayed);
  assert.equal(proxy.retry(MOVIE, relayed), null);
  assert.equal(proxy.first(MOVIE), MOVIE, 'a failure alone (a network blip) must not cost AirPlay');
  proxy.worked(MOVIE);
  assert.equal(proxy.first(MOVIE), relayed);
  assert.equal(proxy.first('http://other.example/movie/u/p/7.mp4'), 'http://other.example/movie/u/p/7.mp4');
});

test('files iOS cannot demux and downloaded files are never retried', async () => {
  const { proxy } = await load();
  const mkv = MOVIE.replace('.mp4', '.mkv'), file = 'capacitor://localhost/_capacitor_file_/a.mp4';
  assert.equal(proxy.retry(mkv, mkv), null);
  assert.equal(proxy.unsupported(mkv), true);
  assert.equal(proxy.retry(file, file), null);
});

test('without a relay everything stays direct; returning to the app restarts the listener', async () => {
  const down = await load({ base: async () => { throw new Error('no'); } });
  assert.equal(down.proxy.live('http://tv.example/1.ts'), 'http://tv.example/1.ts');
  assert.equal(down.proxy.retry(MOVIE, MOVIE), null);
  const up = await load();
  up.listeners.appStateChange({ isActive: true });
  assert.deepEqual(up.calls, [false, true]);
});

test('a user agent of the viewer goes through the relay, for live TV and for movies', async () => {
  const { proxy, window } = await load(); let agent = '';
  window.__relayUserAgent = () => agent;
  assert.equal(proxy.first(MOVIE), MOVIE);
  agent = 'Box/1 (x)';
  assert.equal(proxy.live('http://tv.example/1.ts'), BASE + 'live.ts?u=' + encodeURIComponent('http://tv.example/1.ts') + '&a=' + encodeURIComponent(agent));
  assert.ok(proxy.first(MOVIE).startsWith(BASE + 'vod.mp4?u='));
  assert.equal(proxy.first(MOVIE.replace('.mp4', '.mkv')), MOVIE.replace('.mp4', '.mkv'));
  proxy.worked(MOVIE); agent = '';
  assert.equal(proxy.first(MOVIE), MOVIE, 'AirPlay is back without it');
});
