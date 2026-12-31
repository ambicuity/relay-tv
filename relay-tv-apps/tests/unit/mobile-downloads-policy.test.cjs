'use strict';
// Phone downloads with the Wi-Fi only / Data saver policy and the per-profile quota wired in
// (shell/mobile-downloads.js + shell/network-policy.js + shell/download-quota.js), against fake
// RelayDownloads and Network plugins.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = (n) => fs.readFileSync(path.join(__dirname, '../../shell', n), 'utf8');
const SOURCES = ['network-policy.js', 'download-quota.js', 'setting-rows.js', 'mobile-downloads.js'].map(read);
const GB = 1073741824;
const flush = () => new Promise((resolve) => setImmediate(resolve));

function load({ items = [], network = { connected: true, connectionType: 'wifi' }, stored: extra = {}, profile = { id: 'p1', name: 'Me' } } = {}) {
  const calls = [];
  const listeners = {};
  const netListeners = {};
  const stored = Object.assign({ 'relay.mobile.downloads.v1': JSON.stringify({ folder: null, items }) }, extra);
  const downloads = {
    addListener: (name, fn) => { listeners[name] = fn; },
    info: async () => ({ defaultLabel: 'Relay TV (app storage)', free: 31 * GB }),
    playUrl: async () => ({ url: 'http://127.0.0.1:1/d/t/x.mp4' }),
    stat: async () => ({ size: 3 * GB }),
    remove: async () => {},
    prepare: async () => ({ location: 'file:/x' }),
    start: async (a) => { calls.push(['start', a.id]); },
    cancel: async (a) => { calls.push(['cancel', a.id]); },
    liveBase: async () => ({}),
  };
  const net = { getStatus: async () => network, addListener: (n, fn) => { netListeners[n] = fn; } };
  const timers = [];
  const dialogs = [];
  const root = { state: { tab: 'home', player: null }, __relayMobileFeatures: true, settingsGroups() {}, renderVals: () => ({}), setState() {}, confirm: (t, m) => dialogs.push([t, m]), toastMsg() {} };
  const window = {
    Capacitor: { isNativePlatform: () => true, isPluginAvailable: () => true, getPlatform: () => 'android', registerPlugin: (n) => (n === 'Network' ? net : downloads) },
    __relayDesign: { findRoot: (match) => (match(root) ? root : null) },
    __relayLive: {},
    __relayProfiles: { active: () => profile },
    relayShell: { streamUrl: () => 'http://provider/x.mp4' },
  };
  window.globalThis = window;
  const localStorage = { getItem: (k) => stored[k] ?? null, setItem: (k, v) => { stored[k] = v; } };
  const ctx = vm.createContext({
    window, localStorage, document: { baseURI: 'https://relay/' }, URL, Promise, JSON, Object, Number, String, Math, Date, Array, Infinity,
    setInterval: (fn) => { timers.push(fn); return timers.length; }, clearInterval() {}, setTimeout: () => 0,
  });
  // The UMD modules attach to `globalThis` (the context); expose them on `window` as the browser does.
  for (const src of SOURCES.slice(0, 3)) vm.runInContext(src, ctx);
  window.RelayNetworkPolicy = ctx.RelayNetworkPolicy;
  window.RelayDownloadQuota = ctx.RelayDownloadQuota;
  window.RelaySettingRows = ctx.RelaySettingRows;
  vm.runInContext(SOURCES[3], ctx);
  timers[0]();
  const row = (label, icon, x) => Object.assign({ label }, x);
  return {
    ctx, window, root, calls, dialogs, api: window.__relayMobileDownloads, stored,
    netChange: (s) => netListeners.networkStatusChange(s),
    emit: (name, e) => listeners[name](e),
    rows: () => window.__relayMobileDownloads.settingsGroup(row).rows,
  };
}
const queued = (over) => Object.assign({ id: 'movie:1', kind: 'movie', sid: 1, state: 'queued', title: 'Film', received: 0, size: 0 }, over);

test('on cellular with Wi-Fi only (default) a queued download waits with "Waiting for Wi-Fi"', async () => {
  const f = load({ items: [queued()], network: { connected: true, connectionType: 'cellular' } });
  await flush(); await flush();
  assert.equal(f.calls.filter((c) => c[0] === 'start').length, 0);
  assert.equal(f.root.renderVals().dlRows[0].meta, 'Waiting for Wi-Fi');
  assert.equal(f.root.renderVals().dlRows[0].metaFg, '#ff9500');
});

test('an active download is held when the phone moves to cellular and resumes on Wi-Fi', async () => {
  const f = load({ items: [queued()] });
  await flush(); await flush(); await flush();
  assert.deepEqual(f.calls.filter((c) => c[0] === 'start'), [['start', 'movie:1']]);
  f.netChange({ connected: true, connectionType: 'cellular' });
  assert.ok(f.calls.some((c) => c[0] === 'cancel' && c[1] === 'movie:1'));
  assert.equal(f.api.list().items[0].state, 'queued');
  assert.equal(f.api.network().blocked.reason, 'wifi-only');
  f.netChange({ connected: true, connectionType: 'wifi' });
  await flush(); await flush();
  assert.equal(f.calls.filter((c) => c[0] === 'start').length, 2);
});

test('Wi-Fi only off: cellular downloads run; Data saver on holds them again and flags low bitrate', async () => {
  const f = load({ items: [queued()], network: { connected: true, connectionType: 'cellular' }, stored: { 'relay.mobile.network.v1': JSON.stringify({ wifiOnly: false, dataSaver: false }) } });
  await flush(); await flush(); await flush();
  assert.equal(f.calls.filter((c) => c[0] === 'start').length, 1);
  assert.equal(f.window.__relayDataSaver.lowBitrate, false);
  const dataSaver = f.rows().find((r) => r.label === 'Data saver');
  assert.equal(dataSaver.isToggle, true);
  assert.equal(dataSaver.isOn, false);
  dataSaver.click();
  assert.equal(f.api.network().blocked.reason, 'data-saver');
  assert.equal(f.window.__relayDataSaver.lowBitrate, true);
  assert.equal(JSON.parse(f.stored['relay.mobile.network.v1']).dataSaver, true);
  assert.equal(f.rows().find((r) => r.label === 'Download over Wi-Fi only').isOn, false);
});

test('new downloads are tagged with the active profile', async () => {
  const f = load({ profile: { id: 'pkid', name: 'Kid' } });
  await flush();
  f.root.download = f.root.download; // installed by mobile-downloads
  f.root.state.detail = { kind: 'MOVIE', sid: 9, title: 'Cartoon' };
  f.root.download();
  assert.equal(f.api.list().items[0].profile, 'pkid');
});

test('a profile over its download limit cannot start new downloads and is told why', async () => {
  const done = { id: 'movie:2', kind: 'movie', sid: 2, state: 'done', title: 'Big', location: 'file:/big', size: 1 * GB, received: 1 * GB, profile: 'p1' };
  const f = load({ items: [done], stored: { 'relay.mobile.downloads.quota.v1': JSON.stringify({ p1: 2 * GB }) } });
  await flush(); await flush();
  // The real file size from the file system (3 GB) replaces the recorded 1 GB.
  assert.equal(f.api.list().items[0].size, 3 * GB);
  assert.equal(f.api.quota().allowed, false);
  f.root.state.detail = { kind: 'MOVIE', sid: 9, title: 'Another' };
  f.root.download();
  assert.equal(f.api.list().items.length, 1);
  assert.equal(f.dialogs[0][0], 'Download limit reached');
  assert.match(f.dialogs[0][1], /Me’s downloads use 3 GB of the 2 GB limit/);
  const limit = f.rows().find((r) => /^Download limit/.test(r.label));
  assert.equal(limit.value, '3 GB of 2 GB');
  let list = null;
  f.ctx.__relayDropdown = { open: (config) => { list = config; } };
  limit.click(); // opens the list, changes nothing yet
  assert.equal(JSON.parse(f.stored['relay.mobile.downloads.quota.v1']).p1, 2 * GB);
  assert.equal(list.current, 2 * GB);
  assert.deepEqual(Array.from(list.options, (o) => o.label), ['Unlimited', '2 GB', '5 GB', '10 GB', '20 GB']);
  list.onPick(5 * GB);
  assert.equal(JSON.parse(f.stored['relay.mobile.downloads.quota.v1']).p1, 5 * GB);
  assert.equal(f.api.quota().allowed, true);
});
