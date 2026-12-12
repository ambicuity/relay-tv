'use strict';
// VPN app lifecycle (shell/vpn-lifecycle.js): the saved setup connects when Relay opens and drops
// when Relay goes to the background. Everything no-ops without a setup or a tunnel bridge.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const VPN = fs.readFileSync(path.join(__dirname, '../../shell/vpn.js'), 'utf8');
const LIFECYCLE = fs.readFileSync(path.join(__dirname, '../../shell/vpn-lifecycle.js'), 'utf8');
const CATALOG = fs.readFileSync(path.join(__dirname, '../../shell/vpn-catalog.js'), 'utf8');
const PRIV = 'A'.repeat(42) + 'A=';
const PUB = 'B'.repeat(42) + 'Q=';
const CONF = ['[Interface]', 'PrivateKey = ' + PRIV, 'Address = 10.0.0.2/32', '[Peer]', 'PublicKey = ' + PUB, 'Endpoint = vpn.example.com:51820'].join('\n');

function load({ setup }) {
  const calls = [];
  const store = new Map();
  const localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); },
  };
  const secrets = new Map();
  const appHandlers = {};
  const window = {
    relayShell: { vpn: { connect: async () => { calls.push('connect'); }, disconnect: async () => { calls.push('disconnect'); } } },
    Capacitor: { Plugins: { App: { addListener(ev, fn) { appHandlers[ev] = fn; return Promise.resolve(); } } } },
    __relaySecrets: {
      getJson: async (slot) => (secrets.has(slot) ? JSON.parse(secrets.get(slot)) : null),
      setJson: async (slot, value) => { secrets.set(slot, JSON.stringify(value)); },
      set: async (slot, value) => { if (value == null) secrets.delete(slot); else secrets.set(slot, value); },
    },
    listeners: {},
    addEventListener(t, f) { this.listeners[t] = f; },
  };
  const document = { readyState: 'complete', hidden: false, listeners: {}, addEventListener(t, f) { this.listeners[t] = f; } };
  const context = vm.createContext({ window, self: window, document, localStorage, Date, Promise, JSON, Object, String, Number, Math, Intl });
  vm.runInContext(CATALOG, context, { filename: 'vpn-catalog.js' });
  vm.runInContext(VPN, context, { filename: 'vpn.js' });
  const ready = setup
    ? vm.runInContext(`window.__relayVpn.saveSetup(${JSON.stringify({ providerId: 'mullvad', serverLabel: '', configText: CONF })}).then(() => window.__relayVpn.setPrefs({ autoConnect: true, autoDisconnect: true }))`, context)
    : Promise.resolve();
  return ready.then(() => { vm.runInContext(LIFECYCLE, context, { filename: 'vpn-lifecycle.js' }); return { window, document, calls, appHandlers }; });
}

test('launch connects and backgrounding disconnects when automation is on', async () => {
  const { document, calls } = await load({ setup: true });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(calls, ['connect'], 'launch connects once');
  document.hidden = true;
  document.listeners.visibilitychange();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(calls, ['connect', 'disconnect'], 'hiding disconnects');
  document.hidden = false;
  document.listeners.visibilitychange();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(calls, ['connect', 'disconnect', 'connect'], 'returning reconnects');
});

test('without a setup the lifecycle never touches the tunnel', async () => {
  const { document, calls } = await load({ setup: false });
  await new Promise((r) => setImmediate(r));
  document.hidden = true;
  document.listeners.visibilitychange();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(calls, [], 'no setup, no bridge calls');
});

test('the Capacitor App plugin drives background disconnect and foreground connect', async () => {
  const { appHandlers, calls } = await load({ setup: true });
  await new Promise((r) => setImmediate(r));
  assert.ok(appHandlers.appStateChange, 'subscribed to appStateChange');
  appHandlers.appStateChange({ isActive: false });
  await new Promise((r) => setImmediate(r));
  assert.ok(calls.includes('disconnect'), 'backgrounding disconnects');
  appHandlers.appStateChange({ isActive: true });
  await new Promise((r) => setImmediate(r));
  assert.equal(calls[calls.length - 1], 'connect', 'returning reconnects');
});
