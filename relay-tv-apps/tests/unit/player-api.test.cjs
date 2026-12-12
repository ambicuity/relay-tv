'use strict';
// The player's public API (shell/player.js): rate/aspect/brightness/volume on the real element,
// deinterlace restarts, lock, media info, downloaded subtitles, OpenSubtitles search plumbing and
// the mobile design wiring (landscape skip/time labels, Subtitles/Audio buttons).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { loadUmd } = require('./load-umd.cjs');
const runShell = (name, globals) => vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../../shell', name), 'utf8'), globals);
const flush = () => new Promise((resolve) => setImmediate(resolve));

function fakeVideo(extra) {
  return Object.assign({ paused: false, duration: 1000, currentTime: 0, readyState: 4, style: {}, children: [], textTracks: [], listeners: {}, playbackRate: 1, volume: 1, videoWidth: 1280, videoHeight: 720,
    setAttribute(k, v) { this[k] = v; }, getAttribute(k) { return this[k]; }, removeAttribute() {}, addEventListener(n, f) { this.listeners[n] = f; }, appendChild(t) { this.children.push(t); this.textTracks.push({ mode: 'hidden', label: t.attrs && t.attrs.label, kind: 'subtitles' }); },
    play() { this.paused = false; return Promise.resolve(); }, pause() { this.paused = true; }, remove() { this.isConnected = false; }, getVideoPlaybackQuality() { return { droppedVideoFrames: 2, totalVideoFrames: 500 }; }, buffered: { length: 1, end: () => 12 } }, extra);
}
function env(options) {
  const prefsLib = loadUmd('player-prefs.js');
  const subsLib = loadUmd('subtitles.js');
  const castLib = loadUmd('player-cast.js');
  const created = [];
  const container = { insertBefore(v) { v.isConnected = true; v.parentElement = container; }, getBoundingClientRect: () => ({ width: 1000, height: 500 }) };
  const document = { body: { classList: { add() {}, remove() {} } }, querySelector: () => ({ querySelectorAll: () => [{ children: [], textContent: 'video stream', parentElement: container }] }), createElement: (tag) => { if (tag === 'track') return { attrs: {}, listeners: {}, addEventListener(n, f) { this.listeners[n] = f; }, setAttribute(k, v) { this.attrs[k] = v; }, remove() { this.removed = true; } }; const v = fakeVideo(options.video); created.push(v); return v; } };
  const window = Object.assign({ relayShell: options.shell || {}, __relayLive: options.live, __relayDesign: { findRoot: () => options.root }, __relayPlayerPrefs: prefsLib.createPrefs({ storage: null }), RelayPlayerPrefs: prefsLib, RelaySubtitles: subsLib, RelayPlayerCast: castLib, Capacitor: options.capacitor }, options.window || {});
  let tick;
  const globals = { window, document, console: { warn() {}, info() {} }, setInterval: (fn) => { tick = fn; }, Date, URL: { createObjectURL: () => 'blob:sub' }, Blob: function (parts) { this.parts = parts; }, atob: (s) => Buffer.from(s, 'base64').toString('binary'), Uint8Array, Promise, Math, Number, String, Object, Array, JSON, navigator: {}, fetch: options.fetch };
  runShell('player.js', globals);
  return { window, document, created, tick: () => tick(), player: window.__relayPlayer };
}
const desktopRoot = (player) => ({ state: { full: true, win: {}, player, prefs: { skip: '10' }, playlists: [{ name: 'T' }], pl: 0, muted: false, paused: false, subs: false, vodPct: 0 }, setState(p) { Object.assign(this.state, typeof p === 'function' ? p(this.state) : p); }, renderVals() { return { player: { vod: true, tags: ['T'] }, playerBtnsL: [], playerBtnsR: [] }; }, menuAt(x, y, items) { this.menu = items; }, popup() {} });

test('speed, aspect, brightness and volume are applied to the element, persisted and reported in the media info', () => {
  const info = { duration: 2000, container: 'matroska', bitrate: 5_000_000, video: { codec: 'h264', profile: 'High', width: 1920, height: 1080, fps: 25, interlaced: true }, audio: [{ index: 0, codec: 'ac3', channels: 6, lang: 'eng', label: 'English' }], subtitles: [], plan: { mode: 'remux', audio: 0 } };
  const e = env({ root: desktopRoot({ live: false, title: 'Film', kind: 'movie', sid: 1, ext: 'mkv' }), live: { vodUrl: () => 'app://relay/stream/movie/1.mkv' }, shell: { media: { info: async () => info } } });
  e.tick();
  const v = e.created[0];
  assert.equal(e.player.setRate(1.5), 1.5); assert.equal(v.playbackRate, 1.5);
  assert.equal(e.player.setAspect('fill'), 'fill'); assert.equal(v.style.objectFit, 'cover');
  e.player.setAspect('zoom'); assert.equal(v.style.transform, 'scale(1.333)');
  e.player.setAspect('16:9'); assert.equal(v.style.width, '889px'); assert.equal(v.style.height, '500px'); assert.equal(v.style.objectFit, 'fill');
  e.player.setAspect('bogus'); assert.equal(e.player.aspect(), '16:9', 'unknown aspects are ignored');
  assert.equal(e.player.setBrightness(0.5), 0.5); assert.match(v.style.filter, /brightness\(0\.5\)/);
  assert.equal(e.player.setBrightness(5), 1); assert.equal(v.style.filter, '');
  assert.equal(e.player.setVolume(0.25), 0.25); assert.equal(v.volume, 0.25);
  const snapshot = e.player.info();
  assert.equal(snapshot.speed, 1.5); assert.equal(snapshot.aspect, '16:9'); assert.equal(snapshot.width, 1280); assert.equal(snapshot.droppedFrames, 2); assert.equal(snapshot.bufferedAhead, 12); assert.equal(snapshot.engine, 'direct');
  assert.equal(e.window.__relayPlayerPrefs.get().volume, 0.25, 'volume persists in the preferences');
});

test('deinterlacing restarts the stream through the transcode path from the same position; a probe-reported interlaced title deinterlaces in Auto', async () => {
  const info = { duration: 2000, container: 'mpegts', video: { codec: 'h264', width: 1920, height: 1080, fps: 25, interlaced: true, fieldOrder: 'tt' }, audio: [{ index: 0, codec: 'aac', channels: 2, lang: 'eng', label: 'English' }], subtitles: [], plan: { mode: 'direct', audio: 0 } };
  const e = env({ root: desktopRoot({ live: false, title: 'Film', kind: 'movie', sid: 1, ext: 'mkv' }), live: { vodUrl: () => 'app://relay/stream/movie/1.mkv' }, shell: { media: { info: async () => info } } });
  e.tick(); await flush(); e.tick();
  assert.match(e.created.at(-1).src, /deint=1/, 'Auto deinterlaces a title whose probe reports interlaced fields');
  assert.equal(e.player.info().engine, 'transcode');
  e.created.at(-1).currentTime = 100; e.tick();
  e.player.setDeinterlace('off'); e.tick();
  assert.equal(e.created.at(-1).src, 'app://relay/stream/movie/1.mkv', 'Off goes back to the direct stream');
  e.player.setDeinterlace('on'); e.tick();
  assert.match(e.created.at(-1).src, /audio=0&t=100&deint=1$/, 'On restarts the transcode at the kept position');
  assert.equal(e.player.info().engine, 'transcode');
});

test('lock, downloaded subtitles and OpenSubtitles search use the shell plumbing and keep the design state in step', async () => {
  const requests = [];
  const info = { duration: 2000, container: 'matroska', video: { codec: 'h264', width: 1920, height: 1080 }, audio: [{ index: 0, codec: 'aac', channels: 2, lang: 'eng', label: 'English' }], subtitles: [{ index: 0, codec: 'subrip', lang: 'eng', label: 'English' }], plan: { mode: 'direct', audio: 0 } };
  const shell = { media: { info: async () => info, hash: async () => ({ hash: 'abcdef0123456789', size: 1 }) }, net: { request: async (req) => { requests.push(req); if (/\/subtitles\?/.test(req.url)) return { status: 200, headers: {}, data: { data: [{ id: '1', attributes: { language: 'en', release: 'Match', moviehash_match: true, download_count: 5, files: [{ file_id: 9 }] } }] } }; if (/\/download$/.test(req.url)) return { status: 200, headers: {}, data: { link: 'https://dl.opensubtitles.com/9.srt' } }; return { status: 200, headers: {}, data: '1\n00:00:01,000 --> 00:00:02,000\nHi\n' }; } } };
  const root = desktopRoot({ live: false, title: 'Film (2021)', kind: 'movie', sid: 1, ext: 'mkv' });
  const e = env({ root, live: { vodUrl: () => 'app://relay/stream/movie/1.mkv' }, shell });
  const locks = []; e.player.on('lock', (on) => locks.push(on));
  e.tick(); await flush(); e.tick();
  e.player.setLocked(true); assert.equal(e.player.locked(), true); assert.equal(JSON.stringify(locks), '[true]');
  root.state.player = null; e.tick();
  assert.equal(e.player.locked(), false, 'closing the player unlocks it');
  root.state.player = { live: false, title: 'Film (2021)', kind: 'movie', sid: 1, ext: 'mkv' }; e.tick();
  await assert.rejects(e.player.searchSubtitles(), /API key/);
  e.player.setPrefs({ osKey: 'KEY', osLang: 'en,fr' });
  const found = await e.player.searchSubtitles();
  assert.equal(found.hashed, true); assert.equal(found.results[0].release, 'Match');
  assert.match(requests[0].url, /query=Film/); assert.match(requests[0].url, /year=2021/); assert.match(requests[0].url, /moviehash=abcdef0123456789/); assert.match(requests[0].url, /languages=en%2Cfr/);
  const added = await e.player.applySubtitle(found.results[0]);
  assert.match(added.id, /^ext-/);
  assert.equal(typeof added.cueCount, 'number', 'the panel uses the cue count to flag forced/partial tracks');
  const list = e.player.tracks().subtitles;
  assert.equal(JSON.stringify(list.map((t) => [t.label, t.current])), JSON.stringify([['Off', false], ['English', false], ['Match · English', true]]));
  assert.equal(root.state.subs, true, 'the design shows CC as on');
  assert.equal(e.created.at(-1).children.at(-1).attrs.src, 'blob:sub');
  list[0].select(); assert.equal(root.state.subs, false); assert.equal(e.player.tracks().subtitles[0].current, true);
  assert.equal(e.player.info().subtitleCount, 2);
});

test('the mobile design gets real landscape skip/time labels, Subtitles/Audio buttons open the overlay and live skip zaps channels', async () => {
  const opened = [], zaps = [];
  const root = { state: { tab: 'home', P: {}, player: { live: false, title: 'Film', kind: 'movie', sid: 1, ext: 'mp4' }, paused: false, vodPct: 0.5, land: true, landCtl: true }, setState(p) { Object.assign(this.state, typeof p === 'function' ? p(this.state) : p); }, acc: () => '#007aff', stepCh(d) { zaps.push(d); },
    renderVals() { return { pBtns: [{ label: 'Full Screen', run: () => {} }, { label: 'Subtitles', fg: '#fff', run: () => {} }, { label: 'Audio', fg: '#fff', run: () => {} }], landTop: [{ icon: 'c' }, { icon: 'a' }, { icon: 'air' }], landBack: () => {}, landFwd: () => {}, landLeft: '0:38:12', landRight: '−1:13:48' }; } };
  const e = env({ root, live: { vodUrl: () => 'http://p.test/movie/u/p/1.mp4' }, window: { __relayPlayerUI: { open: (s) => opened.push(s), toast() {} } } });
  e.tick();
  const v = e.created[0]; v.duration = 1000; v.currentTime = 500; e.tick();
  const vals = root.renderVals();
  assert.equal(vals.landLeft, '8:20'); assert.equal(vals.landRight, '−8:20');
  vals.pBtns[1].run({ stopPropagation() {} }); vals.pBtns[2].run({ stopPropagation() {} }); vals.landTop[0].run({ stopPropagation() {} });
  assert.equal(JSON.stringify(opened), JSON.stringify(['subtitles', 'audio', 'subtitles']));
  vals.landFwd({ stopPropagation() {} }); e.tick();
  assert.ok(Math.abs(v.currentTime - 510) < 0.01, 'landscape skip forward moves the real element by 10 s, got ' + v.currentTime);
  assert.equal(e.player.isMobile(), true);
  root.state.player = { live: true, ch: 0 }; e.window.__relayLive.streamUrl = () => 'http://p.test/live/u/p/1.m3u8'; e.tick();
  e.player.skip(1); assert.equal(JSON.stringify(zaps), '[1]', 'skipping on live TV steps channels');
  assert.equal(e.player.rate(), 1, 'live always reports 1×');
  assert.equal(root.renderVals().landLeft.includes(':'), true, 'live shows the wall clock');
});

test('the kill switch stops playback while the VPN is down and explains why', () => {
  let block = true;
  const root = desktopRoot({ live: false, title: 'Film', kind: 'movie', sid: 1, ext: 'mkv' });
  const e = env({ root, live: { vodUrl: () => 'app://relay/stream/movie/1.mkv' }, shell: {}, window: { __relayVpn: { shouldBlockStreams: () => block } } });
  e.tick();
  assert.equal(e.created.length, 0, 'no video element starts while blocked');
  assert.equal(root.state.streamErr, 'vpn');
  const vals = root.renderVals();
  assert.equal(vals.streamErr, true);
  assert.match(vals.streamErrMsg, /kill switch/);
  block = false; e.tick();
  assert.equal(e.created.length, 1, 'the stream starts once the tunnel is up');
  assert.equal(root.state.streamErr, false, 'a started stream clears the block marker');
});
