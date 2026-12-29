'use strict';
// What a phone shows and keeps when a movie cannot be played (shell/player.js hookMobile, retry, progress).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { loadUmd } = require('./load-umd.cjs');
const SOURCE = fs.readFileSync(path.join(__dirname, '../../shell/player.js'), 'utf8');
const GENERIC = 'The stream could not be played. Try again or choose another title.';

function phone({ url = 'http://tv.example/movie/u/p/1.mp4', video = {}, window: extra = {} } = {}) {
  const created = [], container = { insertBefore(v) { v.isConnected = true; v.parentElement = container; } };
  const makeVideo = () => ({ paused: false, duration: 1000, currentTime: 0, readyState: 4, style: {}, textTracks: [], listeners: {}, setAttribute() {}, getAttribute() {}, removeAttribute() {},
    addEventListener(n, f) { (this.listeners[n] ||= []).push(f); }, fire(n) { (this.listeners[n] || []).forEach((f) => f()); }, play() { return Promise.resolve(); }, pause() {}, remove() { this.isConnected = false; }, ...video });
  const root = { state: { tab: 'home', P: {}, player: { live: false, title: 'Film', kind: 'movie', sid: 1, ext: 'mp4' }, paused: false, vodPct: 0 },
    setState(p) { Object.assign(this.state, typeof p === 'function' ? p(this.state) : p); },
    renderVals() { return { streamErr: !!this.state.streamErr, streamErrMsg: GENERIC, pBtns: [], landTop: [{ icon: 'cc' }, { icon: 'audio' }, { icon: 'airplay' }] }; } };
  const prefsLib = loadUmd('player-prefs.js');
  const window = { relayShell: {}, __relayLive: { vodUrl: () => url }, __relayDesign: { findRoot: () => root }, __relayPlayerPrefs: prefsLib.createPrefs({ storage: null }), RelayPlayerPrefs: prefsLib, RelaySubtitles: loadUmd('subtitles.js'), RelayPlayerCast: loadUmd('player-cast.js'), ...extra };
  let tick;
  vm.runInNewContext(SOURCE, { window, console: { warn() {}, info() {} }, setInterval: (f) => { tick = f; }, URL, navigator: {},
    document: { body: { classList: { add() {}, remove() {} } }, querySelector: () => ({ querySelectorAll: () => [{ children: [], textContent: 'video stream', parentElement: container }] }), createElement: () => { const v = makeVideo(); created.push(v); return v; } } });
  tick();
  return { root, window, created, tick, last: () => created.at(-1) };
}
const relay = (calls = []) => ({ first: (u) => u, live: (u) => u, retry: (u, tried) => (/\.mkv/.test(u) || tried !== u ? null : 'http://127.0.0.1:5/m/s/vod.mp4?u=x'), unsupported: (u) => /\.mkv/.test(u), worked: (u) => calls.push(u) });

test('an MKV movie on iPhone says that the format is the problem', () => {
  const p = phone({ url: 'http://tv.example/movie/u/p/1.mkv', window: { __relayMediaProxy: relay() } });
  p.last().fire('error');
  assert.match(p.root.renderVals().streamErrMsg, /file format/);
});

test('the VPN kill switch and an expired account explain themselves on the phone too', () => {
  const blocked = phone({ window: { __relayVpn: { shouldBlockStreams: () => true } } });
  assert.match(blocked.root.renderVals().streamErrMsg, /kill switch/);
  const expired = phone({ window: { __relayAccount: { refresh: () => Promise.resolve(), message: () => 'Your trial has expired.' } } });
  expired.last().fire('error');
  assert.equal(expired.root.renderVals().streamErrMsg, 'Your trial has expired.');
});

test('Try Again returns to where the movie failed, or to the saved place when it never opened', () => {
  const watched = phone();
  watched.last().currentTime = 420; watched.last().fire('error');
  watched.window.__relayPlayer.retry(); watched.tick();
  assert.equal(watched.created.length, 2);
  assert.equal(watched.last().currentTime, 420);
  const progress = { resumeAt: () => 300, record() {} };
  const unopened = phone({ window: { __relayProgress: progress } });
  unopened.last().currentTime = 0; unopened.last().fire('error');
  unopened.window.__relayPlayer.retry(); unopened.tick();
  assert.equal(unopened.last().currentTime, 300);
  assert.equal(unopened.root.state.streamErr, false);
});

test('closing a movie that broke off and could not be reopened keeps the place reached', () => {
  const saved = [];
  const p = phone({ window: { __relayMediaProxy: relay(), __relayProgress: { resumeAt: () => 0, record: (item, at) => saved.push(at) } } });
  p.last().currentTime = 420; p.tick();
  p.last().fire('error'); // the direct stream broke off: the relay takes over
  p.last().currentTime = 0; p.last().readyState = 0;
  p.last().fire('pause'); // closing or pausing while it is still opening
  assert.equal(saved.at(-1), 420);
  p.last().readyState = 4; p.last().fire('error'); // and fails before it opens
  p.root.setState({ player: null }); p.tick();
  assert.ok(saved.length > 0);
  assert.equal(saved.at(-1), 420);
});

test('the relay is remembered for a provider only once it has really played', () => {
  const calls = [], p = phone({ window: { __relayMediaProxy: relay(calls) } });
  p.last().fire('error');
  assert.deepEqual(calls, []);
  p.last().fire('playing');
  assert.deepEqual(calls, ['http://tv.example/movie/u/p/1.mp4']);
  const direct = [], d = phone({ window: { __relayMediaProxy: relay(direct) } });
  d.last().fire('playing');
  assert.deepEqual(direct, []);
});

test('the full-screen AirPlay button shows only where casting exists', () => {
  assert.equal(phone().root.renderVals().landTop.length, 2);
  assert.equal(phone({ video: { webkitShowPlaybackTargetPicker() {} } }).root.renderVals().landTop.length, 3);
});

test('the loading spinner stops once a stream has failed, and returns on Try Again', () => {
  const p = phone(), player = p.window.__relayPlayer, seen = [];
  player.on('buffering', (on) => seen.push(on));
  assert.equal(player.isBuffering(), true);
  p.root.setState({ streamErr: true }); // e.g. the HLS engine gave up: the video element itself reports nothing
  p.tick();
  assert.equal(player.isBuffering(), false);
  assert.deepEqual(seen, [false]);
  player.retry(); p.tick();
  assert.equal(player.isBuffering(), true);
});

test('a playlist entry that is a video file plays natively, a broadcast stream still uses the TS engine', () => {
  const engineFor = (url, isFile) => {
    const made = [], engine = { attachMediaElement() {}, on() {}, load() {}, play: () => Promise.resolve(), pause() {}, unload() {}, detachMediaElement() {}, destroy() {} };
    const mpegts = { isSupported: () => true, Events: {}, createPlayer: (o) => { made.push(o.url); return engine; } };
    const p = phone({ window: { mpegts, __relayLive: { vodUrl: () => null, streamUrl: () => url, isVideoFile: () => isFile } } });
    p.root.setState({ player: { live: true, ch: 1, title: 'Channel' } }); p.tick();
    return { ts: made, src: p.last().src };
  };
  // The computer's address never shows the file type, so the catalogue's answer decides.
  for (const url of ['http://tv.example/films/one.mp4', 'app://relay/stream/live/1']) assert.deepEqual(engineFor(url, true), { ts: [], src: url });
  assert.deepEqual(engineFor('app://relay/stream/live/3', false).ts, ['app://relay/stream/live/3']);
});

/** An M3U channel that is a video file, playing at `url`. */
function videoFileChannel(url, extra = {}) {
  const ts = [], engine = { attachMediaElement() {}, on() {}, load() {}, play: () => Promise.resolve(), pause() {}, unload() {}, detachMediaElement() {}, destroy() {} };
  const mpegts = { isSupported: () => true, Events: {}, createPlayer: (o) => { ts.push(o.url); return engine; } };
  const p = phone({ window: { mpegts, __relayLive: { vodUrl: () => null, streamUrl: () => url, isVideoFile: () => true }, ...extra } });
  p.root.setState({ player: { live: true, ch: 1, title: 'Film' } }); p.tick();
  return { ...p, ts };
}
test('on a computer, a video file the page cannot decode is converted before giving up', () => {
  const p = videoFileChannel('app://relay/stream/live/1');
  p.last().fire('error');
  assert.deepEqual(p.ts, ['app://relay/stream/live/1?audio=0']);
  assert.equal(p.root.state.streamErr, false);
});
test('a video file from a playlist stops at its end instead of starting over', () => {
  const p = videoFileChannel('http://tv.example/film.mp4'), v = p.last();
  let plays = 0; v.play = () => { plays++; return Promise.resolve(); };
  v.paused = true; v.ended = true; v.fire('ended'); p.tick();
  assert.equal(p.root.state.paused, true);
  assert.equal(plays, 0);
});
test('on iPhone, a video file from a playlist gets the same relay retry as a movie', () => {
  const worked = [], p = videoFileChannel('http://tv.example/film.mp4', { __relayMediaProxy: relay(worked) });
  p.last().fire('error');
  assert.match(p.last().src, /^http:\/\/127\.0\.0\.1:5\/m\/s\/vod\.mp4/);
  p.last().fire('playing');
  assert.deepEqual(worked, ['http://tv.example/film.mp4']);
});
