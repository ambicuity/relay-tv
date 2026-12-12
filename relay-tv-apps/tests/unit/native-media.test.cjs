'use strict';
// Android PiP / background audio / voice search bridge (shell/native-media.js).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadUmd } = require('./load-umd.cjs');
const M = loadUmd('native-media.js', { JSON, Object, String, Promise });
const flush = () => new Promise((resolve) => setImmediate(resolve));

test('background audio is off unless saved as exactly true', () => {
  assert.equal(M.readPrefs(null).backgroundAudio, false);
  assert.equal(M.readPrefs('{"backgroundAudio":"yes"}').backgroundAudio, false);
  assert.equal(M.readPrefs('{"backgroundAudio":true}').backgroundAudio, true);
  assert.equal(M.readPrefs('{oops').backgroundAudio, false);
});

test('leaving the app pauses playback unless in PiP or background audio is on', () => {
  assert.equal(M.backgroundAction({ playing: true, inPip: false, backgroundAudio: false }), 'pause');
  assert.equal(M.backgroundAction({ playing: true, inPip: true, backgroundAudio: false }), 'keep');
  assert.equal(M.backgroundAction({ playing: true, inPip: false, backgroundAudio: true }), 'keep');
  assert.equal(M.backgroundAction({ playing: false }), 'keep');
  assert.equal(M.backgroundAction(null), 'keep');
});

test('event fields come from CustomEvent detail or from the event itself', () => {
  assert.equal(M.eventField({ detail: { active: true } }, 'active'), true);
  assert.equal(M.eventField({ active: false }, 'active'), false);
  assert.equal(M.eventField(null, 'active'), undefined);
});

test('voice queries are trimmed, single-spaced, control-free and bounded', () => {
  assert.equal(M.voiceQuery('  breaking\n  news\u0007 '), 'breaking news');
  assert.equal(M.voiceQuery(null), '');
  assert.equal(M.voiceQuery('x'.repeat(500)).length, 200);
});

test('desktop/TV design: voice search focuses search then sets the query', () => {
  const calls = [];
  const root = { state: { q: '' }, setState: (p) => calls.push(['set', p]), focusSearch: () => calls.push(['focus']) };
  assert.equal(M.applySearch(root, ' news '), true);
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [['focus'], ['set', { q: 'news', librarySearchPage: 0 }]]);
});

test('mobile design: voice search sets q and closes what covers the tabs', () => {
  let patch = null;
  const root = { state: { tab: 'home', q: '' }, settingsGroups() {}, setState: (p) => { patch = p; } };
  assert.equal(M.applySearch(root, 'sports'), true);
  assert.equal(patch.q, 'sports');
  assert.equal(patch.player, null);
  assert.equal(patch.settings, false);
});

test('roots without a search are left alone', () => {
  assert.equal(M.applySearch({ state: {}, setState() {} }, 'x'), false);
  assert.equal(M.applySearch(null, 'x'), false);
});

test('playing title falls back to the app name', () => {
  assert.equal(M.playingTitle({ state: { player: { title: 'BBC One' } } }), 'BBC One');
  assert.equal(M.playingTitle({ state: { player: null } }), 'Relay TV');
});

// ---- install() against a fake window + RelayMedia plugin ------------------------------------------
function fakeWindow({ pending = {} } = {}) {
  const handlers = {};
  const calls = [];
  const classes = new Set();
  const intervals = [];
  const stopTimers = [];
  const videoListeners = {};
  const video = { paused: true, ended: false, addEventListener: (t, fn) => { videoListeners[t] = fn; }, pause() { this.paused = true; }, play() { this.paused = false; return Promise.resolve(); } };
  const design = { state: { player: { title: 'News 24' }, paused: false }, setState(p) { Object.assign(this.state, p); } };
  let sourceFn = null;
  const appListeners = {};
  const plugin = {
    setPlaying: async (m) => { calls.push(['setPlaying', m]); },
    enterPip: async () => { calls.push(['enterPip']); return { entered: true }; },
    ready: async () => ({ pipSupported: true, inPip: false, ...pending }),
  };
  const app = { addListener: (name, fn) => { appListeners[name] = fn; } };
  const win = {
    document: { pictureInPictureEnabled: false, head: { appendChild() {} }, createElement: () => ({ setAttribute() {} }), documentElement: { classList: { toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)) } }, addEventListener() {} },
    addEventListener: (name, fn) => { handlers[name] = fn; },
    localStorage: { store: {}, getItem(k) { return this.store[k] ?? null; }, setItem(k, v) { this.store[k] = v; } },
    Capacitor: { isNativePlatform: () => true, isPluginAvailable: () => true, registerPlugin: (n) => (n === 'App' ? app : plugin) },
    setInterval: (fn) => { intervals.push(fn); return intervals.length; }, clearInterval() {}, setTimeout: (fn, ms) => { if (ms === 800) { stopTimers.push(fn); return stopTimers.length; } return setImmediate(fn); }, clearTimeout: (id) => { if (typeof id === 'number') stopTimers[id - 1] = null; },
    __relayPlayer: { on: (name, fn) => { if (name === 'source') sourceFn = fn; }, video: () => null, design: () => design, isLive: () => true },
    __relayDesign: { findRoot: (match) => (match(searchRoot) ? searchRoot : null) },
    console: { warn() {} },
  };
  const searchRoot = { state: { q: '' }, setState(p) { Object.assign(this.state, p); }, focusSearch() { this.focused = true; } };
  const api = M.install(win);
  intervals[0](); // player poll
  return { api, win, stopTimers, calls, classes, video, design, handlers, appListeners, searchRoot, source: (v) => sourceFn(v), fire: (t) => videoListeners[t].call(video) };
}

test('install: a playing video is reported to native with its title and the background pref', async () => {
  const f = fakeWindow();
  f.source(f.video);
  f.video.paused = false; f.fire('playing');
  await flush();
  const last = f.calls.filter((c) => c[0] === 'setPlaying').pop()[1];
  assert.deepEqual(JSON.parse(JSON.stringify(last)), { playing: true, active: true, title: 'News 24', backgroundAudio: false, live: true });
  f.api.setBackgroundAudio(true);
  assert.equal(f.calls.filter((c) => c[0] === 'setPlaying').pop()[1].backgroundAudio, true);
  assert.equal(JSON.parse(f.win.localStorage.store['relay.media.v1']).backgroundAudio, true);
});

test('install: the player PiP button goes to native PiP; relay:pip toggles html.relay-pip', async () => {
  const f = fakeWindow();
  f.source(f.video);
  await f.video.requestPictureInPicture();
  assert.ok(f.calls.some((c) => c[0] === 'enterPip'));
  f.handlers['relay:pip']({ detail: { active: true } });
  assert.equal(f.classes.has('relay-pip'), true);
  assert.equal(f.api.inPip(), true);
  f.handlers['relay:pip']({ detail: { active: false } });
  assert.equal(f.classes.has('relay-pip'), false);
});

test('install: going to the background pauses playback unless PiP or background audio', () => {
  const f = fakeWindow();
  f.source(f.video); f.video.paused = false;
  f.handlers['relay:pip']({ detail: { active: true } });
  f.appListeners.appStateChange({ isActive: false });
  assert.equal(f.design.state.paused, false, 'PiP keeps playing');
  f.handlers['relay:pip']({ detail: { active: false } });
  f.appListeners.appStateChange({ isActive: false });
  assert.equal(f.design.state.paused, true);
  assert.equal(f.video.paused, true);
});

test('install: notification play/pause actions drive the player', () => {
  const f = fakeWindow();
  f.source(f.video);
  f.handlers['relay:media-action']({ detail: { action: 'pause' } });
  assert.equal(f.design.state.paused, true);
  f.handlers['relay:media-action']({ detail: { action: 'play' } });
  assert.equal(f.design.state.paused, false);
  assert.equal(f.video.paused, false);
});

test('install: a voice search event and a search pending from launch open the search', async () => {
  const f = fakeWindow({ pending: { query: 'football' } });
  await flush(); await flush();
  assert.equal(f.searchRoot.focused, true);
  assert.equal(f.searchRoot.state.q, 'football');
  f.handlers['relay:voice-search']({ detail: { query: 'news' } });
  assert.equal(f.searchRoot.state.q, 'news');
});

test('install: a short pause does not flip the reported state; a lasting one does', async () => {
  const f = fakeWindow();
  f.source(f.video);
  f.video.paused = false; f.fire('playing');
  const reports = () => f.calls.filter((c) => c[0] === 'setPlaying').map((c) => c[1].playing);
  const before = reports().length;
  f.video.paused = true; f.fire('pause');
  f.video.paused = false; f.fire('playing');
  assert.equal(reports().length, before, 'pause + resume within the debounce: nothing sent');
  f.video.paused = true; f.fire('pause');
  f.stopTimers.filter(Boolean).pop()();
  assert.equal(reports().pop(), false);
});
