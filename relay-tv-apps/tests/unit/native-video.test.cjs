'use strict';
// The parts of the second video engine that need no page (shell/native-video.js, shell/native-cues.js).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadUmd } = require('./load-umd.cjs');
const K = loadUmd('native-cues.js', { Number, String, Object, Infinity, NaN }), V = loadUmd('native-video.js', { Object, Number, String, Math });
const plain = (x) => JSON.parse(JSON.stringify(x));

test('Automatic starts with the system player and changes only after a failure', () => {
  assert.equal(V.decide('auto', false), false); assert.equal(V.decide('auto', true), true);
  assert.equal(V.decide('system', true), false); assert.equal(V.decide('native', false), true);
  const none = V.install({}); assert.equal(none.available(), false); assert.equal(none.wants('x'), false); assert.equal(none.takeOver('x'), false);
});

test('Automatic hands a source over once; a second failure is shown', () => {
  const calls = [], plugin = { addListener: (n) => calls.push(n) };
  const api = V.install({ Capacitor: { isNativePlatform: () => true, isPluginAvailable: (n) => n === 'RelayVideo', registerPlugin: () => plugin, getPlatform: () => 'android' } });
  assert.deepEqual([api.available(), api.name, api.wants('a')], [true, 'Media3', false]);
  assert.equal(api.takeOver('a'), true); assert.equal(api.wants('a'), true); assert.equal(api.wants('b'), false); assert.equal(api.takeOver('a'), false);
  api.forget('a'); assert.equal(api.wants('a'), false, 'Try Again starts with the system player');
  assert.deepEqual(calls, ['video']);
});

test('WebVTT: hours optional, settings ignored, notes and damaged blocks skipped', () => {
  const cues = K.parseVtt('\uFEFFWEBVTT\r\n\r\nNOTE x\r\n\r\n2\r\n01:00:05.500 --> 01:00:06.000 line:0\r\nLate\r\n\r\n00:01.000 --> 00:03.000\r\nOne\r\nTwo\r\n\r\n00:09.000 --> 00:08.000\r\nBackwards');
  assert.deepEqual(plain(cues), [{ startTime: 1, endTime: 3, text: 'One\nTwo' }, { startTime: 3605.5, endTime: 3606, text: 'Late' }]);
  assert.equal(K.plain('<i>a &lt;b&gt;</i> &amp;amp;'), 'a <b> &amp;');
});

test('a track shows the cues of the moment and says so once', () => {
  let changes = 0; const t = K.createTrack({ label: 'x' }, () => {}); t.load(K.parseVtt('WEBVTT\n\n00:01.000 --> 00:03.000\nOne\n\n00:02.000 --> 00:04.000\nTwo'));
  t.addEventListener('cuechange', () => { changes++; });
  t.at(1.5); assert.equal(t.activeCues, null, 'off');
  t.mode = 'hidden'; t.at(1.5); t.at(1.6); assert.equal(t.activeCues.length, 1); t.at(2.5); assert.equal(t.activeCues.length, 2); t.at(9); assert.equal(t.activeCues.length, 0);
  assert.equal(changes, 3);
});

test('a film that stops well before its end was cut off; twice at one place is its real end', () => {
  assert.equal(V.isCutOff(1000, 5400, NaN), true); assert.equal(V.isCutOff(5380, 5400, NaN), false, 'the end');
  assert.equal(V.isCutOff(30, 80, NaN), false, 'short clips are not judged'); assert.equal(V.isCutOff(1002, 5400, 1000), false); assert.equal(V.isCutOff(5, Infinity, NaN), false, 'live');
});

/** The player with a stand-in for mpegts.js; `extra` is added to its window. */
function livePlayer(url, extra) {
  let tick; const engines = [], container = { insertBefore(v) { v.isConnected = true; v.parentElement = container; } };
  const c = { state: { full: true, win: {}, player: { live: true, ch: 0 }, prefs: {}, muted: false, paused: false, vodPct: 0 }, setState(p) { Object.assign(this.state, p); }, renderVals() { return {}; } };
  const mpegts = { isSupported: () => true, Events: { ERROR: 'error' }, createPlayer(cfg) { const e = { cfg, handlers: {}, attachMediaElement() {}, on(n, f) { this.handlers[n] = f; }, load() {}, play() { return Promise.resolve(); }, pause() {}, unload() {}, detachMediaElement() {}, destroy() {} }; engines.push(e); return e; } };
  const window = { relayShell: {}, mpegts, __relayLive: { streamUrl: () => url }, __relayDesign: { findRoot: () => c }, ...extra };
  const document = { body: { classList: { add() {}, remove() {} } }, querySelector: () => ({ querySelectorAll: () => [{ children: [], textContent: 'video stream', parentElement: container }] }), createElement: () => ({ paused: true, readyState: 4, setAttribute() {}, removeAttribute() {}, addEventListener() {}, play() { return Promise.resolve(); }, pause() {}, remove() { this.isConnected = false; } }) };
  require('node:vm').runInNewContext(require('node:fs').readFileSync(require('node:path').join(__dirname, '../../shell/player.js'), 'utf8'), { window, document, console: { warn() {} }, setInterval: (fn) => { tick = fn; } });
  tick(); return { c, engines, fail: (type) => engines.at(-1).handlers.error(type, 'x', {}) };
}

test('Direct on a computer never converts a channel', () => {
  const t = livePlayer('app://relay/stream/live/1', { __relayPlayerPrefs: { get: () => ({ engine: 'direct' }), subscribe() {} } });
  t.fail('MediaError'); assert.equal(t.engines.length, 1); assert.equal(t.c.state.streamErr, true);
});

test('Automatic keeps the engine when the connection drops and changes it when the channel cannot be decoded', () => {
  const asked = [], N = { name: 'Media3', wants: () => false, forget() {}, takeOver: (key) => { asked.push(key); return false; } };
  const t = livePlayer('http://127.0.0.1:9/p/a/live.ts?u=x', { __relayNativeVideo: N });
  t.fail('NetworkError'); assert.equal(asked.length, 0); assert.equal(t.c.state.streamErr, true);
  t.fail('MediaError'); assert.equal(asked.length, 1);
});
