'use strict';
// Phone downloads (shell/mobile-downloads.js) against a fake RelayDownloads plugin: files are only
// deleted when the person removes them, and the Downloads screen reports real numbers.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SOURCE = fs.readFileSync(path.join(__dirname, '../../shell/mobile-downloads.js'), 'utf8');
const MB = 1048576;
const flush = () => new Promise((resolve) => setImmediate(resolve));

function load({ items, folder = null, plugin = {} }) {
  const calls = [];
  const listeners = {};
  const stored = { 'relay.mobile.downloads.v1': JSON.stringify({ folder, items }) };
  const fake = Object.assign({
    addListener: (name, fn) => { listeners[name] = fn; },
    info: async () => ({ defaultLabel: 'Relay TV (app storage)', free: 31 * 1024 * MB }),
    playUrl: async () => ({ url: 'http://127.0.0.1:1/d/t/x.mp4' }),
    stat: async () => ({ size: 100 }),
    remove: async (args) => { calls.push(['remove', args.location]); },
    prepare: async () => ({ location: 'file:/x' }),
    start: async () => {},
    cancel: async () => {},
    liveBase: async () => ({ base: 'http://127.0.0.1:5555/p/secret/live.ts' }),
  }, plugin);
  const timers = [];
  const root = { state: { tab: 'home', player: null }, __relayMobileFeatures: true, settingsGroups() {}, renderVals: () => ({}), setState() {}, confirm() {}, toastMsg() {} };
  const window = {
    Capacitor: { isNativePlatform: () => true, isPluginAvailable: () => true, getPlatform: () => 'android', registerPlugin: () => fake },
    __relayDesign: { findRoot: (match) => (match(root) ? root : null) },
    __relayLive: {},
    relayShell: { streamUrl: () => 'http://provider/x.mp4' },
  };
  const localStorage = { getItem: (k) => stored[k] ?? null, setItem: (k, v) => { stored[k] = v; } };
  vm.runInNewContext(SOURCE, {
    window, localStorage, document: { baseURI: 'https://relay/' }, URL, Promise, JSON, Object, Number, String, Math, Date, Array,
    setInterval: (fn) => { timers.push(fn); return timers.length; }, clearInterval() {}, setTimeout: () => 0,
  });
  timers[0](); // the install poll finds the design root
  return { window, api: window.__relayMobileDownloads, root, calls, emit: (name, e) => listeners[name](e), saved: () => JSON.parse(stored['relay.mobile.downloads.v1']) };
}

const done = (over) => Object.assign({ id: 'episode:7', kind: 'episode', sid: 7, state: 'done', title: 'Crookhaven', sub: 'S1, E1 · Word to the Wise', location: 'content://tree/doc/E1', size: 780 * MB, received: 780 * MB }, over);

test('a failed offline-play setup never deletes the downloaded file', async () => {
  const { api, calls } = load({ items: [done()], plugin: { playUrl: async () => { throw new Error('busy'); }, stat: async () => ({ size: 780 * MB }) } });
  await flush(); await flush();
  assert.deepEqual(calls, []);
  assert.equal(api.list().items.length, 1);
});

test('a file deleted outside the app is forgotten without another delete call', async () => {
  const { api, calls, saved } = load({ items: [done()], plugin: { playUrl: async () => { throw new Error('missing'); }, stat: async () => ({ size: -1 }) } });
  await flush(); await flush();
  assert.deepEqual(calls, []);
  assert.equal(api.list().items.length, 0);
  assert.equal(saved().items.length, 0);
});

test('Downloads screen: real free space, decimal speed, and the folder named only when every file shares it', async () => {
  const folder = { tree: 'content://tree/Movies', label: 'Internal storage/Movies' };
  const downloading = done({ id: 'episode:8', sid: 8, state: 'downloading', folderLabel: 'Internal storage/Movies', received: 100 * MB });
  const mixed = load({ folder, items: [done({ id: 'movie:1', kind: 'movie', sid: 1, location: 'file:/app/Mickey.mp4' }), downloading] });
  await flush();
  mixed.emit('downloadProgress', { id: 'episode:8', received: 100 * MB, total: 780 * MB, speed: 0.53 * MB });
  const values = mixed.root.renderVals();
  assert.equal(values.dlFree, '31 GB free');
  assert.match(values.dlUsed, / used by downloads$/);
  assert.match(values.dlRows[1].meta, /· 0\.5 MB\/s ·/);

  const same = load({ folder, items: [downloading] });
  await flush();
  assert.match(same.root.renderVals().dlUsed, / in Internal storage\/Movies$/);
});

test('Android publishes the live proxy address that live streams use', async () => {
  const { window } = load({ items: [] });
  await flush();
  assert.equal(window.__relayLiveProxyBase, 'http://127.0.0.1:5555/p/secret/live.ts');
});
