'use strict';
// Settings ▸ Network ▸ VPN: WireGuard parsing, credential hygiene (secrets slot only, never
// localStorage), the connect state machine and the UHF-style automation hooks.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SOURCE = fs.readFileSync(path.join(__dirname, '../../shell/vpn.js'), 'utf8');
const CATALOG = fs.readFileSync(path.join(__dirname, '../../shell/vpn-catalog.js'), 'utf8');
const PRIV = 'A'.repeat(42) + 'A=';
const PUB = 'B'.repeat(42) + 'Q=';
const GOOD_CONF = [
  '[Interface]',
  'PrivateKey = ' + PRIV,
  'Address = 10.0.0.2/32',
  'DNS = 1.1.1.1',
  '',
  '[Peer]',
  'PublicKey = ' + PUB,
  'Endpoint = vpn.example.com:51820',
  'AllowedIPs = 0.0.0.0/0',
].join('\n');

function load({ bridge } = {}) {
  const secrets = new Map();
  const store = new Map();
  const localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); },
  };
  const window = {
    relayShell: bridge ? { vpn: bridge } : {},
    __relaySecrets: {
      getJson: async (slot) => (secrets.has(slot) ? JSON.parse(secrets.get(slot)) : null),
      setJson: async (slot, value) => { secrets.set(slot, JSON.stringify(value)); },
      set: async (slot, value) => { if (value == null) secrets.delete(slot); else secrets.set(slot, value); },
    },
  };
  const context = vm.createContext({ window, self: window, localStorage, Date, Promise, JSON, Object, String, Number, Math, Intl });
  vm.runInContext(CATALOG, context, { filename: 'vpn-catalog.js' });
  vm.runInContext(SOURCE, context, { filename: 'vpn.js' });
  return { vpn: window.__relayVpn, secrets, store };
}

test('the provider lineup covers the UHF set plus manual WireGuard', () => {
  const { vpn } = load();
  assert.ok(Object.isFrozen(vpn.PROVIDERS));
  for (const id of ['nordvpn', 'protonvpn', 'surfshark', 'mullvad', 'expressvpn', 'custom']) {
    assert.ok(vpn.providerById(id), id + ' is offered');
  }
  assert.equal(vpn.summary(), 'Not set up');
});

test('a valid WireGuard configuration parses and normalizes', () => {
  const { vpn } = load();
  const parsed = vpn.parseWireGuard(GOOD_CONF);
  assert.equal(parsed.privateKey, PRIV);
  assert.equal(parsed.endpoint, 'vpn.example.com:51820');
  assert.equal(parsed.dns, '1.1.1.1');
  const minimal = vpn.parseWireGuard('[Interface]\nPrivateKey = ' + PRIV + '\nAddress = 10.0.0.2/32\n[Peer]\nPublicKey = ' + PUB + '\nEndpoint = 203.0.113.7:51820\n');
  assert.equal(minimal.allowedIps, '0.0.0.0/0, ::/0');
});

test('invalid configurations are rejected without leaking key material', () => {
  const { vpn } = load();
  const badKey = GOOD_CONF.replace(PRIV, 'NOT-A-REAL-KEY');
  assert.throws(() => vpn.parseWireGuard('[Peer]\nPublicKey = ' + PUB + '\nEndpoint = x:1\n'), /\[Interface\]/);
  for (const conf of [badKey, GOOD_CONF.replace(':51820', ':99999'), GOOD_CONF.replace('Endpoint = vpn.example.com:51820', 'Endpoint = vpn.example.com')]) {
    let message = '';
    try { vpn.parseWireGuard(conf); } catch (err) { message = err.message; }
    assert.ok(message, 'rejected');
    assert.ok(!message.includes('NOT-A-REAL-KEY') && !message.includes(PRIV), 'no key material in: ' + message);
  }
});

test('setup keeps secrets in protected storage and only prefs in localStorage', async () => {
  const { vpn, secrets, store } = load();
  // The location is named automatically from the Endpoint (de-fra… → Frankfurt, Germany).
  await vpn.saveSetup({ providerId: 'mullvad', configText: GOOD_CONF.replace('vpn.example.com', 'de-fra-wg-001.relays.mullvad.net') });
  assert.equal(vpn.hasSetup(), true);
  const saved = secrets.get('vpn');
  assert.ok(saved && saved.includes(PRIV), 'keys are in the secrets slot');
  const prefs = JSON.parse(store.get('relay.vpn.v1'));
  assert.equal(prefs.providerId, 'mullvad');
  assert.equal(prefs.serverLabel, 'Frankfurt, Germany');
  assert.equal(prefs.country, 'DE');
  for (const value of store.values()) assert.ok(!value.includes(PRIV), 'no key material in localStorage');
  assert.match(vpn.summary(), /managed outside Relay/);
  await vpn.removeSetup();
  assert.equal(vpn.hasSetup(), false);
  assert.equal(secrets.has('vpn'), false);
  await assert.rejects(vpn.saveSetup({ providerId: 'nope', configText: GOOD_CONF }), /Choose a VPN provider/);
  await assert.rejects(vpn.saveSetup({ providerId: 'mullvad', configText: 'garbage' }), /\[Interface\]/);
});

test('connect without a tunnel bridge stays honest and records no error automation', async () => {
  const { vpn } = load();
  await vpn.saveSetup({ providerId: 'mullvad', serverLabel: '', configText: GOOD_CONF });
  await assert.rejects(vpn.connect(), /cannot open the tunnel/);
  assert.equal(vpn.status().phase, 'error');
  assert.match(vpn.summary(), /managed outside Relay/);
  // Automation without a bridge is a silent no-op.
  const { vpn: fresh } = load();
  await fresh.saveSetup({ providerId: 'mullvad', serverLabel: '', configText: GOOD_CONF });
  fresh.setPrefs({ autoConnect: true, autoDisconnect: true });
  await fresh.handleForeground();
  assert.equal(fresh.status().phase, 'off');
});

test('a platform bridge drives connect, automation and disconnect', async () => {
  let calls = 0;
  const bridge = { connect: async () => { calls++; }, disconnect: async () => { calls--; } };
  const { vpn } = load({ bridge });
  await vpn.saveSetup({ providerId: 'protonvpn', configText: GOOD_CONF.replace('vpn.example.com', 'us-nyc-01.protonvpn.net') });
  vpn.setPrefs({ autoConnect: true, autoDisconnect: true });
  var prefs = JSON.parse(JSON.stringify(vpn.getPrefs())); // vm-context object: compare by value
  assert.deepEqual(prefs, { autoConnect: true, autoDisconnect: true, killSwitch: false });
  await vpn.handleForeground();
  assert.equal(vpn.status().phase, 'on');
  assert.equal(calls, 1);
  assert.match(vpn.summary(), /Connected · 🇺🇸\u2002New York, United States/);
  await vpn.handleBackground();
  assert.equal(vpn.status().phase, 'off');
  assert.equal(calls, 0);
  await vpn.connect();
  await vpn.connect();
  assert.equal(calls, 1, 'connecting twice does not open two tunnels');
  await vpn.disconnect();
  assert.equal(vpn.status().phase, 'off');
});

test('the kill switch blocks streams unless the tunnel is up', async () => {
  const bridge = { connect: async () => {}, disconnect: async () => {} };
  const { vpn } = load({ bridge });
  assert.equal(vpn.shouldBlockStreams(), false, 'off by default');
  vpn.setPrefs({ killSwitch: true });
  assert.equal(vpn.shouldBlockStreams(), false, 'no setup, nothing to protect');
  await vpn.saveSetup({ providerId: 'mullvad', serverLabel: '', configText: GOOD_CONF });
  assert.equal(vpn.shouldBlockStreams(), true, 'tunnel down while required');
  await vpn.connect();
  assert.equal(vpn.shouldBlockStreams(), false, 'tunnel up, streams flow');
  await vpn.disconnect();
  assert.equal(vpn.shouldBlockStreams(), true, 'tunnel dropped, streams stop again');
  vpn.setPrefs({ killSwitch: false });
  assert.equal(vpn.shouldBlockStreams(), false, 'switch off, streams flow again');
});
