'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const runShell = (name, globals) => vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../../shell', name), 'utf8'), globals);
const flush = () => new Promise((resolve) => setImmediate(resolve));

test('a cancelled import cannot supply the result for a later form', async () => {
  let tick, finish, reject;
  const calls = [];
  let cancels = 0;
  const c = { state: { add: { step: 3, prog: 0, f: { name: 'First' } } }, setState(p) { Object.assign(this.state, p); } };
  const window = {
    relayShell: { provider: {
      connect: (input) => { calls.push(input); return new Promise((resolve, fail) => { finish = resolve; reject = fail; }); },
      cancel: async () => { cancels++; },
    } },
    __relayDesign: { findRoot: () => c },
  };
  runShell('import-hook.js', { window, console, clearInterval, setInterval: (fn) => { tick = fn; return 1; } });
  tick();
  c.state.add = null; tick();
  assert.equal(cancels, 1);
  c.state.add = { step: 3, prog: 0, f: { name: 'Second' } };
  c.state.add.prog = 100; // a replacement sheet may outlast the prototype's demo progress timer
  tick(); assert.equal(c.state.add.prog, 94);
  reject(new Error('Playlist import cancelled.')); await flush();
  tick(); tick();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].name, 'Second');
  finish({ line: '2 channels' }); await flush(); tick();
  assert.equal(c.state.add.prog, 100);
});

test('a successful import joins the saved-playlists registry without affecting the flow', async () => {
  let tick, finish;
  const recorded = [];
  const c = { state: { add: { step: 3, prog: 0, type: 'xtream', f: { name: 'Home', url: 'http://p:8080', user: 'u1', pass: 'p1' } } }, setState(p) { Object.assign(this.state, p); } };
  const window = {
    relayShell: { provider: { connect: () => new Promise((resolve) => { finish = resolve; }) } },
    __relayPlaylists: { add: (e) => recorded.push(e) },
    __relayDesign: { findRoot: () => c },
  };
  runShell('import-hook.js', { window, console, clearInterval, setInterval: (fn) => { tick = fn; return 1; } });
  tick();
  finish({ line: '3 channels', playlist: { name: 'Home', host: 'http://p:8080' }, counts: { live: 3 } }); await flush();
  tick();
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0].name, 'Home');
  assert.equal(recorded[0].host, 'http://p:8080');
  assert.equal(recorded[0].kind, 'xtream');
  assert.equal(recorded[0].user, 'u1');
  assert.equal(c.state.add.prog, 100, 'the sheet still completes');
});

test('a failing playlist registry never fails the import', async () => {
  let tick, finish;
  const c = { state: { add: { step: 3, prog: 0, type: 'm3u', f: { name: 'M', url: 'http://p/get.php', user: 'u' } } }, setState(p) { Object.assign(this.state, p); } };
  const window = {
    relayShell: { provider: { connect: () => new Promise((resolve) => { finish = resolve; }) } },
    __relayPlaylists: { add: () => { throw new Error('storage full'); } },
    __relayDesign: { findRoot: () => c },
  };
  runShell('import-hook.js', { window, console, clearInterval, setInterval: (fn) => { tick = fn; return 1; } });
  tick();
  finish({ line: '3 channels', playlist: { name: 'M', host: 'http://p' } }); await flush();
  tick();
  assert.equal(c.state.add.prog, 100);
});

test('real video follows mute, pause, seek and exposes media errors with retry', () => {
  let tick;
  const listeners = {};
  const classes = new Set();
  let currentVideo;
  const c = {
    state: { full: true, win: {}, player: { live: false, title: 'Film' }, prefs: {}, muted: true, paused: false, vodPct: .34 },
    setState(p) { Object.assign(this.state, p); },
    renderVals() { return { streamErr: false }; },
  };
  const container = { insertBefore(v) { v.isConnected = true; currentVideo = v; } };
  const window = { relayShell: {}, __relayLive: { vodUrl: (title) => title === 'Film' ? 'app://relay/stream/movie/1.mp4' : null }, __relayDesign: { findRoot: () => c } };
  const document = {
    body: { classList: { add: (s) => classes.add(s), remove: (s) => classes.delete(s) } },
    querySelector: () => ({ querySelectorAll: () => [{ children: [], textContent: 'video stream', parentElement: container }] }),
    createElement: () => ({
      paused: true, duration: 100, currentTime: 0, readyState: 4,
      setAttribute() {}, removeAttribute() {},
      addEventListener: (name, fn) => { listeners[name] = fn; },
      play() { this.paused = false; return Promise.resolve(); },
      pause() { this.paused = true; }, remove() { this.isConnected = false; },
    }),
  };
  runShell('player.js', { window, document, console, setInterval: (fn) => { tick = fn; } });
  tick();
  assert.equal(currentVideo.muted, true);
  c.state.muted = false; c.state.paused = true; tick();
  assert.equal(currentVideo.muted, false); assert.equal(currentVideo.paused, true);
  c.state.vodPct = .6; tick(); assert.equal(currentVideo.currentTime, 60);
  currentVideo.currentTime = 65; tick(); assert.equal(c.state.vodPct, .65);
  currentVideo.currentTime = 100; currentVideo.paused = true; listeners.ended(); tick();
  assert.equal(c.state.paused, true); assert.equal(currentVideo.paused, true);
  c.state.prefs.offline = true; tick(); assert.equal(window.__relayPlayer.video(), null);
  c.state.prefs.offline = false; tick(); assert.ok(window.__relayPlayer.video());
  listeners.error(); assert.equal(c.renderVals().streamErr, true);
  c.renderVals().streamRetry(); assert.equal(c.renderVals().streamErr, false);
  assert.equal(window.__relayPlayer.video(), null);
  tick(); assert.ok(window.__relayPlayer.video());
  c.state.player = null; tick();
  assert.equal(window.__relayPlayer.video(), null); assert.equal(classes.has('relay-playing'), false);
  c.state.player = { live: false, title: 'Unavailable series' }; tick();
  assert.equal(c.renderVals().streamErr, true);
  assert.equal(window.__relayPlayer.video(), null);
});

test('Android Back closes source picker, landscape and category zero before underlying views', () => {
  const c = { state: { tab: 'live', cat: 0 }, setState(p) { Object.assign(this.state, p); }, setTab(tab) { this.setState({ tab, cat: null }); } };
  const window = { __relayDesign: { findRoot: () => c } };
  runShell('mobile-shell.js', { window, console, document: { readyState: 'loading', addEventListener() {} } });
  assert.equal(window.__relayHandleBack(), true);
  assert.equal(c.state.cat, null); assert.equal(c.state.tab, 'live');
  c.state = { tab: 'home', srcOpen: true, detail: { title: 'Film' } };
  assert.equal(window.__relayHandleBack(), true);
  assert.equal(c.state.srcOpen, false); assert.ok(c.state.detail);
  c.state = { tab: 'home', player: { live: true, ch: 0 }, land: true };
  assert.equal(window.__relayHandleBack(), true);
  assert.equal(c.state.land, false); assert.ok(c.state.player);
  assert.equal(window.__relayHandleBack(), true); assert.equal(c.state.player, null);
  assert.equal(window.__relayHandleBack(), false);
});

test('Windows visible design window controls invoke native close and minimize', async () => {
  let ready, tick;
  const calls = [], classes = new Set();
  const c = { state: { full: false, win: {} }, setState(p) { Object.assign(this.state, p); }, renderVals: () => ({}) };
  const nativeWindow = Object.fromEntries(['close', 'minimize', 'toggleFullScreen', 'zoom'].map((key) => [key, async () => { calls.push(key); }]));
  const window = { relayShell: { window: nativeWindow }, __relayDesign: { findRoot: () => c }, addEventListener() {} };
  runShell('desktop-shell.js', {
    window, console, navigator: { platform: 'Win32', userAgent: 'Electron' },
    document: { addEventListener: (_name, fn) => { ready = fn; }, body: { classList: { add: (name) => classes.add(name), toggle: (name, on) => { on ? classes.add(name) : classes.delete(name); } } } },
    setInterval: (fn) => { tick = fn; return 1; }, clearInterval() {},
  });
  ready(); tick();
  const event = { stopPropagation() {} };
  c.renderVals().minimizeMain(event); c.renderVals().closeMain(event);
  await flush();
  assert.deepEqual(calls, ['minimize', 'close']);
  assert.equal(classes.has('relay-electron'), true); assert.equal(classes.has('relay-mac'), false);
});

test('closing a completed import reloads its committed account rather than keeping the old UI', async () => {
  let tick, finish, persisted;
  let reloads = 0;
  const c = { state: { add: { step: 3, prog: 0, f: { name: 'New' } } } };
  const window = {
    relayShell: { provider: { connect: () => new Promise((resolve) => { finish = resolve; }), cancel: async () => {} } },
    __relayDesign: { findRoot: () => c }, __relayLibrary: { saveProvider: (summary) => { persisted = summary; } },
  };
  runShell('import-hook.js', { window, console, clearInterval, location: { reload: () => { reloads++; } }, setInterval: (fn) => { tick = fn; return 1; } });
  tick();
  const summary = { line: '3 channels', playlist: { name: 'New' }, counts: { live: 3 } };
  finish(summary); await flush();
  c.state.add = null; tick();
  assert.equal(reloads, 1); assert.equal(persisted, summary);
});

test('a failing native HLS live source falls back to the MPEG-TS stream before reporting an error', () => {
  let tick;
  const listeners = {};
  const engines = [];
  const c = { state: { full: true, win: {}, player: { live: true, ch: 0 }, prefs: {}, muted: false, paused: false, vodPct: 0 }, setState(p) { Object.assign(this.state, p); }, renderVals() { return {}; } };
  const container = { insertBefore(v) { v.isConnected = true; } };
  const mpegts = { isSupported: () => true, Events: { ERROR: 'error' }, createPlayer(cfg) { const e = { cfg, handlers: {}, attachMediaElement() {}, on(n, f) { this.handlers[n] = f; }, load() {}, play() { return Promise.resolve(); }, pause() {}, unload() {}, detachMediaElement() {}, destroy() {} }; engines.push(e); return e; } };
  const window = { relayShell: {}, mpegts, __relayLive: { streamUrl: () => 'http://h.test/live/u/p/1.m3u8' }, __relayDesign: { findRoot: () => c } };
  const document = {
    body: { classList: { add() {}, remove() {} } },
    querySelector: () => ({ querySelectorAll: () => [{ children: [], textContent: 'video stream', parentElement: container }] }),
    createElement: () => ({ paused: true, readyState: 4, setAttribute() {}, removeAttribute() {}, addEventListener: (n, f) => { listeners[n] = f; }, play() { this.paused = false; return Promise.resolve(); }, pause() { this.paused = true; }, remove() { this.isConnected = false; } }),
  };
  runShell('player.js', { window, document, console, setInterval: (fn) => { tick = fn; } });
  tick();
  assert.equal(engines.length, 0, 'HLS plays natively first');
  listeners.error();
  assert.equal(c.state.streamErr, false, 'no error while a TS fallback is available');
  assert.equal(engines.length, 1);
  assert.equal(engines[0].cfg.url, 'http://h.test/live/u/p/1.ts');
  tick();
  assert.equal(engines.length, 1, 'the fallback is not restarted on the next tick');
  engines[0].handlers.error('NetworkError', 'x', {});
  assert.equal(c.state.streamErr, true);
});

test('the kill switch stops playback while the VPN is down and the error clears when it is back', () => {
  let tick, blocked = false;
  let currentVideo;
  const c = {
    state: { full: true, win: {}, player: { live: false, title: 'Film' }, prefs: {}, muted: false, paused: false, vodPct: 0 },
    setState(p) { Object.assign(this.state, p); },
    renderVals() { return { streamErr: false }; },
  };
  const container = { insertBefore(v) { v.isConnected = true; currentVideo = v; } };
  const window = {
    relayShell: {}, __relayVpn: { shouldBlockStreams: () => blocked },
    __relayLive: { vodUrl: (title) => title === 'Film' ? 'app://relay/stream/movie/1.mp4' : null }, __relayDesign: { findRoot: () => c },
  };
  const document = {
    body: { classList: { add() {}, remove() {} } },
    querySelector: () => ({ querySelectorAll: () => [{ children: [], textContent: 'video stream', parentElement: container }] }),
    createElement: () => ({
      paused: true, duration: 100, currentTime: 0, readyState: 4,
      setAttribute() {}, removeAttribute() {},
      addEventListener() {}, style: {},
      play() { this.paused = false; return Promise.resolve(); },
      pause() { this.paused = true; }, remove() { this.isConnected = false; },
    }),
  };
  runShell('player.js', { window, document, console, setInterval: (fn) => { tick = fn; } });
  tick();
  assert.ok(window.__relayPlayer.video(), 'playing before the drop');
  blocked = true; tick();
  assert.equal(window.__relayPlayer.video(), null, 'stream torn down while blocked');
  assert.equal(c.state.streamErr, 'vpn');
  blocked = false; tick();
  assert.equal(c.state.streamErr, false, 'stale vpn error cleared on reconnect');
  assert.ok(window.__relayPlayer.video(), 'stream restarts on reconnect');
});

test('Electron marks the body while a design sheet is open so Settings can drop behind the modal sheet', () => {
  let ready, tick;
  const classes = new Set();
  const c = { state: { full: false, win: {}, sheet: null }, setState(p) { Object.assign(this.state, p); }, renderVals: () => ({}) };
  const window = { relayShell: { window: {} }, __relayDesign: { findRoot: () => c }, addEventListener() {} };
  runShell('desktop-shell.js', {
    window, console, navigator: { platform: 'MacIntel', userAgent: 'Electron' },
    document: { addEventListener: (_name, fn) => { ready = fn; }, body: { classList: { add: (n) => classes.add(n), remove: (n) => classes.delete(n), toggle: (n, on) => { on ? classes.add(n) : classes.delete(n); } } } },
    setInterval: (fn) => { tick = fn; return 1; }, clearInterval() {},
  });
  ready(); tick();
  c.renderVals();
  assert.equal(classes.has('relay-sheet-open'), false);
  c.state.sheet = 'add'; c.renderVals();
  assert.equal(classes.has('relay-sheet-open'), true);
  c.state.sheet = null; c.renderVals();
  assert.equal(classes.has('relay-sheet-open'), false);
});

test('on macOS the pinned player keeps its top bar clear of the real traffic lights', () => {
  let ready, tick;
  const c = { state: { full: true, win: {}, sheet: null }, setState(p) { Object.assign(this.state, p); }, renderVals: () => ({ playerTopPad: '14px 18px' }) };
  const window = { relayShell: { window: {} }, __relayDesign: { findRoot: () => c }, addEventListener() {} };
  const classes = { add() {}, remove() {}, toggle() {} };
  runShell('desktop-shell.js', { window, console, navigator: { platform: 'MacIntel', userAgent: 'Electron' }, document: { addEventListener: (_n, fn) => { ready = fn; }, body: { classList: classes } }, setInterval: (fn) => { tick = fn; return 1; }, clearInterval() {} });
  ready(); tick();
  assert.equal(c.renderVals().playerTopPad, '14px 18px 14px 96px');
});

test('EPG slots map epoch listings onto the design\'s minutes-of-day clock with now/next/progress', () => {
  const window = {};
  runShell('epg.js', { window, console, setTimeout, clearTimeout, Date });
  const E = window.__relayEpg;
  const day = new Date(2026, 9, 21, 0, 0, 0).getTime() / 1000; // local midnight
  const listings = [
    { title: 'Breakfast', desc: '', start: day + 5 * 3600, end: day + 8.5 * 3600 },
    { title: 'Morning Live', desc: '', start: day + 8.5 * 3600, end: day + 10 * 3600 },
    { title: 'Late Film', desc: '', start: day + 23 * 3600, end: day + 25 * 3600 }, // crosses midnight
  ];
  const now = day + 9 * 3600; // 09:00
  const slots = E.slotsFor(listings, now);
  // Gaps before, between and after real programmes are filled, so the 3-hour guide window never renders a blank row.
  assert.equal(JSON.stringify(slots.ps.map((p) => [p.title, p.st, p.en])), JSON.stringify([['No guide data', 0, 300], ['Breakfast', 300, 510], ['Morning Live', 510, 600], ['No guide data', 600, 1380], ['Late Film', 1380, 1440]]));
  assert.equal(JSON.stringify(slots.ps.filter((p) => p.filler).map((p) => p.st)), JSON.stringify([0, 600]));
  assert.equal(slots.now, 'Morning Live'); assert.equal(slots.next, 'Late Film'); assert.equal(slots.nextTime, '23:00');
  assert.equal(slots.pct, '33%');
  const empty = E.slotsFor([], now);
  assert.equal(empty.ps.length, 1); assert.equal(empty.ps[0].title, 'No guide data'); assert.equal(empty.now, 'Live');
  assert.equal(E.nowMinutes(now * 1000), 540);
});

test('EPG ensure fetches guide data once per channel, applies it to the channel objects and re-renders', async () => {
  const window = { __relayDesign: { findRoot: () => root } };
  let renders = 0;
  const root = { state: { win: {} }, setState: (patch) => { renders++; assert.equal(JSON.stringify(patch), '{}'); } };
  const b = (s) => s;
  const requested = [];
  const day = Math.floor(Date.now() / 1000 / 86400) * 86400;
  window.relayShell = { epg: { get: async (ids) => { requested.push(ids); const out = {}; for (const id of ids) out[id] = id === 7 ? [{ title: 'Real Show', desc: '', start: Date.now() / 1000 - 600, end: Date.now() / 1000 + 600 }] : []; return out; } } };
  runShell('epg.js', { window, console, setTimeout, clearTimeout, Date });
  const channels = [{ sid: 7, epg: "c7", ps: [{ title: 'No guide data', st: 0, en: 1440 }], now: 'Live', next: 'No guide data' }, { sid: 8, epg: "c8", ps: [], now: 'Live', next: 'No guide data' }];
  await window.__relayEpg.ensure(channels);
  await window.__relayEpg.ensure(channels);
  assert.equal(JSON.stringify(requested), '[[7,8]]', 'each channel is requested once');
  assert.equal(channels[0].now, 'Real Show');
  assert.equal(channels[0].ps.find((p) => !p.filler).title, 'Real Show');
  assert.equal(channels[1].now, 'Live');
  assert.ok(renders >= 1, 'the design re-renders after guide data arrives');
});

test('a long video keeps advancing: tiny progress never triggers a seek back to the stale scrubber value', () => {
  let tick;
  const seeks = [];
  const c = { state: { full: true, win: {}, player: { live: false, title: 'Long', kind: 'movie', sid: 1, ext: 'mkv' }, prefs: {}, muted: false, paused: false, vodPct: 0 }, setState(p) { Object.assign(this.state, p); }, renderVals() { return {}; } };
  const container = { insertBefore(v) { v.isConnected = true; } };
  const window = { relayShell: {}, __relayLive: { vodUrl: () => 'app://relay/stream/movie/1.mkv' }, __relayDesign: { findRoot: () => c } };
  const video = { paused: false, duration: 7000, _t: 0, readyState: 4, get currentTime() { return this._t; }, set currentTime(v) { seeks.push(v); this._t = v; }, setAttribute() {}, removeAttribute() {}, addEventListener() {}, play() { this.paused = false; return Promise.resolve(); }, pause() { this.paused = true; }, remove() { this.isConnected = false; } };
  const document = { body: { classList: { add() {}, remove() {} } }, querySelector: () => ({ querySelectorAll: () => [{ children: [], textContent: 'video stream', parentElement: container }] }), createElement: () => video };
  runShell('player.js', { window, document, console, setInterval: (fn) => { tick = fn; } });
  for (let i = 0; i < 20; i++) { tick(); video._t += 0.2; } // the video plays 4 seconds in 200 ms ticks
  assert.deepEqual(seeks, [], 'no seek was issued while the video simply played');
  assert.ok(video._t >= 3.9, 'playback advanced');
  assert.ok(c.state.vodPct > 0, 'the scrubber follows the real position');
  c.setState({ vodPct: 0.5 }); tick(); // the user scrubs
  assert.deepEqual(seeks, [3500]);
});

test('storage UI loads real sizes before the design starts and clears a kind after confirmation', async () => {
  const sizes = { cache: { bytes: 5, label: '5 B' }, guide: { bytes: 0, label: '0 B' }, metadata: { bytes: 9, label: '9 B' } };
  const cleared = [];
  const window = { relayShell: { storage: { sizes: async () => sizes, clear: async (kind) => { cleared.push(kind); sizes.cache = { bytes: 0, label: '0 B' }; return sizes; } } } };
  // Custom XMLTV listings (renderer IndexedDB) count as TV Guide data and are cleared with it.
  let xmltvCleared = 0;
  window.__relayXmltvSources = { cacheBytes: async () => 2048, clearCache: async () => { xmltvCleared++; }, onChange() {} };
  runShell('storage.js', { window, console, setTimeout });
  await window.__relayStorage.ready;
  assert.equal(JSON.stringify(window.__relayStorage.sizes), JSON.stringify({ cache: '5 B', guide: '2 KB', metadata: '9 B' }));
  const c = { confirms: [], flashes: [], confirm(title, msg, label, fn) { this.confirms.push(title); fn(); }, flash(m) { this.flashes.push(m); }, forceUpdate() { this.updated = (this.updated || 0) + 1; } };
  await window.__relayStorage.clear(c, 'cache');
  assert.equal(JSON.stringify(cleared), '["cache"]');
  assert.equal(window.__relayStorage.sizes.cache, '0 B');
  assert.match(c.confirms[0], /Temporary files/);
  assert.match(c.flashes[0], /Temporary files/);
  assert.equal(c.updated, 1);
  assert.equal(xmltvCleared, 0, 'clearing temporary files leaves guide listings alone');
});

test('player offers the real audio tracks of a title and restarts playback on the chosen track from the current position', async () => {
  let tick;
  const created = [];
  const c = { state: { full: true, win: {}, player: { live: false, title: 'Film', kind: 'movie', sid: 1, ext: 'mkv' }, prefs: { audio: 'Original' }, muted: false, paused: false, vodPct: 0 }, setState(p) { Object.assign(this.state, p); }, renderVals() { return { langLabel: 'ORIG', langPopup: () => {} }; } };
  const container = { insertBefore(v) { v.isConnected = true; } };
  const info = { duration: 1000, audio: [{ index: 0, codec: 'aac', channels: 2, lang: 'eng', label: 'English' }, { index: 1, codec: 'ac3', channels: 6, lang: 'fra', label: 'Français · AC3 5.1' }], plan: { mode: 'direct', audio: 0 } };
  const window = { relayShell: { media: { info: async () => info } }, __relayLive: { vodUrl: () => 'app://relay/stream/movie/1.mkv' }, __relayDesign: { findRoot: () => c } };
  const document = { body: { classList: { add() {}, remove() {} } }, querySelector: () => ({ querySelectorAll: () => [{ children: [], textContent: 'video stream', parentElement: container }] }), createElement: () => { const v = { paused: false, duration: 1000, currentTime: 0, readyState: 4, setAttribute(k, val) { this[k] = val; }, removeAttribute() {}, addEventListener() {}, play() { return Promise.resolve(); }, pause() {}, remove() { this.isConnected = false; } }; created.push(v); return v; } };
  runShell('player.js', { window, document, console, setInterval: (fn) => { tick = fn; } });
  tick(); await new Promise((r) => setImmediate(r)); tick();
  const vals = c.renderVals();
  assert.equal(vals.langLabel, 'ENG', 'the current real track is shown');
  assert.equal(JSON.stringify(vals.audioTracks.map((t) => t.label)), JSON.stringify(['English', 'Français · AC3 5.1']));
  created[0].currentTime = 250; tick();
  vals.audioTracks[1].select();
  tick();
  assert.equal(created.length, 2, 'a new source starts on the chosen track');
  assert.match(created[1].src, /\/stream\/movie\/1\.mkv\?audio=1&t=250$/);
  assert.equal(c.renderVals().langLabel, 'FRA');
  // A remuxed stream has no native duration/seek: the player keeps the real offset so the scrubber and seeks stay correct.
  created[1].duration = 30; created[1].currentTime = 10; tick(); // a fragmented remux reports only what has loaded so far
  assert.equal(window.__relayPlayer.position(), 260, 'position = offset + played for a remuxed stream');
  assert.ok(Math.abs(c.state.vodPct - 0.26) < 0.001, 'progress = (offset + played) / real duration, got ' + c.state.vodPct + ' sources=' + created.length + ' src=' + created[created.length - 1].src);
  c.setState({ vodPct: 0.5 }); tick();
  assert.equal(created.length, 3, 'seeking a remuxed stream restarts it at the new offset');
  assert.match(created[2].src, /\?audio=1&t=500$/);
});

test('player controls use the real media: time labels, resolution/audio tags, skip by seconds, real subtitles and PiP', async () => {
  let tick;
  const created = [];
  let pipCalls = 0;
  const c = { state: { full: true, win: {}, player: { live: false, title: 'Ep', kind: 'episode', sid: 1, ext: 'mp4', seriesId: 5 }, prefs: { audio: 'Original', skip: '10' }, playlists: [{ name: 'Test' }], pl: 0, muted: false, paused: false, subs: false, vodPct: 0 }, setState(p) { Object.assign(this.state, typeof p === 'function' ? p(this.state) : p); },
    skip(d) { const sec = +this.state.prefs.skip; this.setState((st) => ({ vodPct: Math.max(0, Math.min(1, st.vodPct + d * sec / (112 * 60))) })); },
    renderVals() { return { showSubs: !!this.state.subs, player: { vod: true, tags: ['TEST', '4K', '5.1'], left: '0:41:00', right: '−1:11:00' }, playerBtnsL: [{ label: '↺10', on: () => this.skip(-1) }, { label: '❚❚', on: () => {} }, { label: '10↻', on: () => this.skip(1) }], playerBtnsR: [{ label: 'CC', on: () => this.setState({ subs: !this.state.subs }) }, { label: 'Audio', on: () => {} }, { label: 'PiP', on: () => {} }, { label: 'Full Screen', on: () => {} }] }; } };
  const container = { insertBefore(v) { v.isConnected = true; } };
  const info = { duration: 2756, container: 'mov,mp4', video: { codec: 'h264', width: 1280, height: 720 }, audio: [{ index: 0, codec: 'aac', channels: 2, lang: 'und', label: 'Original' }], subtitles: [{ index: 0, codec: 'subrip', lang: 'eng', label: 'English' }, { index: 1, codec: 'subrip', lang: 'fra', label: 'Français' }], plan: { mode: 'direct', audio: 0 } };
  const window = { relayShell: { media: { info: async () => info } }, __relayLive: { vodUrl: () => 'app://relay/stream/series/1.mp4' }, __relayDesign: { findRoot: () => c } };
  const document = { body: { classList: { add() {}, remove() {} } }, querySelector: () => ({ querySelectorAll: () => [{ children: [], textContent: 'video stream', parentElement: container }] }),
    createElement: (tag) => { if (tag === 'track') return { tag, attrs: {}, listeners: {}, addEventListener(n, f) { this.listeners[n] = f; }, setAttribute(k, v) { this.attrs[k] = v; }, remove() { this.removed = true; } }; const v = { tag, paused: false, duration: 2756, currentTime: 0, readyState: 4, children: [], textTracks: [], setAttribute(k, val) { this[k] = val; }, removeAttribute() {}, addEventListener() {}, appendChild(t) { this.children.push(t); this.textTracks.push({ mode: 'hidden', _el: t }); }, play() { return Promise.resolve(); }, pause() {}, remove() { this.isConnected = false; }, requestPictureInPicture() { pipCalls++; return Promise.resolve(); } }; created.push(v); return v; } };
  runShell('player.js', { window, document, console, setInterval: (fn) => { tick = fn; } });
  tick(); await new Promise((r) => setImmediate(r)); tick();
  c.state.vodPct = 0.5; created[0].currentTime = 1378; tick();
  const vals = c.renderVals();
  assert.equal(vals.player.left, '22:58'); assert.equal(vals.player.right, '−22:58');
  assert.equal(JSON.stringify(vals.player.tags), JSON.stringify(['TEST', '720p', 'Stereo']));
  c.skip(1); tick();
  assert.ok(Math.abs(created[0].currentTime - 1388) < 0.5, 'skip moves by the preferred seconds on the real duration, got ' + created[0].currentTime);
  // CC: the design's demo caption line is replaced by a real WebVTT track; the first tap enables the first track.
  assert.equal(vals.showSubs, false);
  vals.playerBtnsR[0].on(); tick();
  const again = c.renderVals();
  assert.equal(again.showSubs, false, 'no fake caption overlay');
  assert.equal(created[0].children.length, 1);
  assert.match(created[0].children[0].attrs.src, /^app:\/\/relay\/subs\/series\/1\.mp4\?track=0$/);
  assert.equal(created[0].textTracks[0].mode, 'showing');
  assert.match(again.playerBtnsR[0].label, /CC/);
  assert.equal(JSON.stringify(again.subtitleTracks.map((t) => t.label)), JSON.stringify(['Off', 'English', 'Français']));
  again.subtitleTracks[2].select(); tick();
  assert.match(created[0].children.at(-1).attrs.src, /track=1$/);
  again.playerBtnsR[0].on(); tick();
  assert.equal(c.renderVals().subtitlesOn, false);
  assert.equal(created[0].textTracks.every((t) => t.mode !== 'showing'), true);
  vals.playerBtnsR[2].on();
  assert.equal(pipCalls, 1);
});

test('Back (⌘[, toolbar arrow, trackpad swipe) closes an open player before navigating history', () => {
  let tick, historyBacks = 0;
  const c = { state: { full: true, win: {}, player: { live: true, ch: 0 }, zap: true, prefs: {}, paused: false, vodPct: 0 }, setState(p) { Object.assign(this.state, p); }, renderVals() { return { back: this.back }; }, back: () => { historyBacks++; } };
  const window = { relayShell: {}, __relayLive: { streamUrl: () => null }, __relayDesign: { findRoot: () => c } };
  const document = { body: { classList: { add() {}, remove() {} } }, querySelector: () => null, createElement: () => ({}) };
  runShell('player.js', { window, document, console, setInterval: (fn) => { tick = fn; } });
  tick();
  c.renderVals().back();
  assert.equal(c.state.player, null, 'the player closes'); assert.equal(c.state.zap, false); assert.equal(historyBacks, 0);
  c.renderVals().back();
  assert.equal(historyBacks, 1, 'with no player open, Back navigates history as designed');
});

test('the player shows the design\'s transport buttons (skip back, play/pause, skip forward) as a real bar that follows the controls\' visibility', () => {
  let tick;
  const calls = [];
  const c = { state: { full: true, win: {}, player: { live: false, title: 'Film', kind: 'movie', sid: 1, ext: 'mkv' }, prefs: { skip: '10' }, paused: false, vodPct: 0 }, setState(p) { Object.assign(this.state, p); },
    renderVals() { return { ctrlOp: this.state.idle ? 0 : 1, playerBtnsL: [{ label: '↺10', size: '12px', tip: 'Skip Back (←)', on: () => calls.push('back') }, { label: this.state.paused ? '▶' : '❚❚', size: '15px', tip: 'Play/Pause (Space)', on: () => calls.push('pause') }, { label: '10↻', size: '12px', tip: 'Skip Forward (→)', on: () => calls.push('fwd') }] }; } };
  const screenEl = { children: [], appendChild(el) { el.parentElement = this; this.children.push(el); }, querySelectorAll: () => [{ children: [], textContent: 'video stream', parentElement: { insertBefore(v) { v.isConnected = true; } } }], getAttribute: () => 'Player' };
  const made = [];
  const document = { body: { classList: { add() {}, remove() {} } }, querySelector: (sel) => /Player"\]$/.test(sel) ? screenEl : null,
    createElement: (tag) => { const el = { tag, children: [], style: {}, attrs: {}, listeners: {}, setAttribute(k, v) { this.attrs[k] = v; }, removeAttribute() {}, addEventListener(n, f) { this.listeners[n] = f; }, appendChild(ch) { ch.parentElement = this; this.children.push(ch); }, remove() { this.removed = true; if (this.parentElement) this.parentElement.children = this.parentElement.children.filter((x) => x !== this); }, play() { return Promise.resolve(); }, pause() {}, set textContent(v) { this._text = v; }, get textContent() { return this._text; }, get isConnected() { return !this.removed; } }; if (tag === 'video') Object.assign(el, { paused: false, duration: 100, currentTime: 0, readyState: 4 }); made.push(el); return el; } };
  const window = { relayShell: {}, __relayLive: { vodUrl: () => 'app://relay/stream/movie/1.mkv' }, __relayDesign: { findRoot: () => c } };
  runShell('player.js', { window, document, console, setInterval: (fn) => { tick = fn; } });
  tick(); c.renderVals(); tick();
  const bar = screenEl.children.find((el) => 'data-relay-transport' in el.attrs);
  assert.ok(bar, 'a transport bar is added to the Player screen');
  const buttons = bar.children;
  assert.equal(JSON.stringify(buttons.map((b) => b.attrs.title)), JSON.stringify(['Skip Back (←)', 'Play/Pause (Space)', 'Skip Forward (→)']));
  assert.equal(JSON.stringify(buttons.map((b) => b.textContent)), JSON.stringify(['↺10', '❚❚', '10↻']));
  buttons[0].listeners.click({ stopPropagation() {} }); buttons[2].listeners.click({ stopPropagation() {} }); buttons[1].listeners.click({ stopPropagation() {} });
  assert.equal(JSON.stringify(calls), JSON.stringify(['back', 'fwd', 'pause']));
  c.state.paused = true; c.renderVals(); tick();
  assert.equal(buttons[1].textContent, '▶', 'labels follow the design state');
  c.state.idle = true; c.renderVals(); tick();
  assert.equal(String(bar.style.opacity), '0', 'the bar hides with the other controls');
  c.state.player = null; tick();
  assert.equal(bar.removed, true, 'the bar leaves with the player');
});

test('a failed media probe is not retried every tick: the player backs off before asking again', async () => {
  let tick, asks = 0;
  const c = { state: { full: true, win: {}, player: { live: false, title: 'Film', kind: 'movie', sid: 1, ext: 'mkv' }, prefs: {}, paused: false, vodPct: 0 }, setState(p) { Object.assign(this.state, p); }, renderVals() { return {}; } };
  const container = { insertBefore(v) { v.isConnected = true; } };
  const clock = { now: 1_000_000 };
  const window = { relayShell: { media: { info: async () => { asks++; throw new Error('The media probe failed (1).'); } } }, __relayLive: { vodUrl: () => 'app://relay/stream/movie/1.mkv' }, __relayDesign: { findRoot: () => c } };
  const document = { body: { classList: { add() {}, remove() {} } }, querySelector: () => ({ querySelectorAll: () => [{ children: [], textContent: 'video stream', parentElement: container }] }), createElement: () => ({ paused: false, duration: 100, currentTime: 0, readyState: 4, setAttribute() {}, removeAttribute() {}, addEventListener() {}, play() { return Promise.resolve(); }, pause() {}, remove() {} }) };
  runShell('player.js', { window, document, console: { warn() {}, info() {} }, setInterval: (fn) => { tick = fn; }, Date: { now: () => clock.now } });
  for (let i = 0; i < 10; i++) { tick(); await new Promise((r) => setImmediate(r)); }
  assert.equal(asks, 1, 'one failed probe is not repeated within the back-off window');
  clock.now += 31_000;
  tick(); await new Promise((r) => setImmediate(r));
  assert.equal(asks, 2, 'after the back-off window the probe is tried again');
});

test('EPG ensure retries channels whose lookup failed (null) after a back-off, but not channels that truly have no guide', async () => {
  const window = { __relayDesign: { findRoot: () => ({ state: { win: {} }, setState() {} }) } };
  const clock = { now: 5_000_000 };
  let attempt = 0;
  window.relayShell = { epg: { get: async (ids) => { attempt++; const out = {}; for (const id of ids) out[id] = id === 1 ? (attempt === 1 ? null : [{ title: 'Late', desc: '', start: clock.now / 1000 - 60, end: clock.now / 1000 + 600 }]) : []; return out; } } };
  class FakeDate extends Date { static now() { return clock.now; } }
  runShell('epg.js', { window, console: { warn() {} }, setTimeout, clearTimeout, Date: FakeDate });
  const channels = [{ sid: 1, epg: "c1", ps: [], now: 'Live', next: 'No guide data' }, { sid: 2, epg: "c2", ps: [], now: 'Live', next: 'No guide data' }];
  await window.__relayEpg.ensure(channels);
  assert.equal(attempt, 1); assert.equal(channels[0].hasGuide, undefined, 'unknown yet');
  await window.__relayEpg.ensure(channels);
  assert.equal(attempt, 1, 'no immediate retry');
  clock.now += 21_000;
  await window.__relayEpg.ensure(channels);
  assert.equal(attempt, 2, 'the failed channel is retried after the back-off');
  assert.equal(channels[0].now, 'Late');
  assert.equal(channels[1].hasGuide, false, 'an empty guide is final');
  await window.__relayEpg.ensure(channels);
  assert.equal(attempt, 2, 'channels with data or a confirmed empty guide are not requested again');
});

test('a live TS stream that fails in mpegts.js is retried through the remux path before reporting an error', () => {
  let tick;
  const engines = [];
  const c = { state: { full: true, win: {}, player: { live: true, ch: 0 }, prefs: {}, muted: false, paused: false, vodPct: 0 }, setState(p) { Object.assign(this.state, p); }, renderVals() { return {}; } };
  const container = { insertBefore(v) { v.isConnected = true; } };
  const mpegts = { isSupported: () => true, Events: { ERROR: 'error' }, createPlayer(cfg) { const e = { cfg, handlers: {}, attachMediaElement() {}, on(n, f) { this.handlers[n] = f; }, load() {}, play() { return Promise.resolve(); }, pause() {}, unload() {}, detachMediaElement() {}, destroy() {} }; engines.push(e); return e; } };
  const window = { relayShell: {}, mpegts, __relayLive: { streamUrl: () => 'app://relay/stream/live/1' }, __relayDesign: { findRoot: () => c } };
  const document = { body: { classList: { add() {}, remove() {} } }, querySelector: () => ({ querySelectorAll: () => [{ children: [], textContent: 'video stream', parentElement: container }] }), createElement: () => ({ paused: true, readyState: 4, setAttribute() {}, removeAttribute() {}, addEventListener() {}, play() { return Promise.resolve(); }, pause() {}, remove() { this.isConnected = false; } }) };
  runShell('player.js', { window, document, console, setInterval: (fn) => { tick = fn; } });
  tick();
  assert.equal(engines[0].cfg.url, 'app://relay/stream/live/1');
  engines[0].handlers.error('MediaError', 'x', {}); // e.g. an audio codec Chromium cannot decode
  tick();
  assert.equal(c.state.streamErr, false, 'no error yet: the remux fallback is tried');
  assert.equal(engines.length, 2);
  assert.match(engines[1].cfg.url, /\/stream\/live\/1\?audio=0$/);
  engines[1].handlers.error('MediaError', 'x', {});
  assert.equal(c.state.streamErr, true);
});
