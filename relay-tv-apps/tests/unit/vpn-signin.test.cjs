'use strict';
// VPN sign-in with a subscription: the provider catalog (automatic location names, the FastestVPN
// server list, the .ovpn safety filter), the three setup methods in shell/vpn.js, and the desktop
// OpenVPN runner (desktop/vpn-openvpn.cjs) with a fake OpenVPN that writes its log like the real one.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { createOpenVpn } = require('../../desktop/vpn-openvpn.cjs');

const ROOT = path.join(__dirname, '../..');
const CATALOG = fs.readFileSync(path.join(ROOT, 'shell/vpn-catalog.js'), 'utf8');
const SOURCE = fs.readFileSync(path.join(ROOT, 'shell/vpn.js'), 'utf8');
const TEMPLATE = fs.readFileSync(path.join(ROOT, 'desktop/vpn-profiles/fastestvpn.ovpn'), 'utf8');
const PRIV = 'A'.repeat(42) + 'A=';
const PUB = 'B'.repeat(42) + 'Q=';
// Shaped like a FastestVPN member-area download, including the stray tab after the key.
const FASTEST_WG = `[Interface]\nPrivateKey = ${PRIV}\t\nAddress = 172.16.0.2/32\nDNS = 10.8.8.8\n\n[Peer]\nPublicKey = ${PUB}\nAllowedIPs = 0.0.0.0/1, 128.0.0.0/1, ::/1, 8000::/1\nEndpoint = us-at.jumptoserver.com:51820\n`;

function catalog() {
  const window = {};
  vm.runInContext(CATALOG, vm.createContext({ self: window, Intl, String, Object, Number, Math }), { filename: 'vpn-catalog.js' });
  return window.__relayVpnCatalog;
}

function load({ bridge } = {}) {
  const secrets = new Map(), store = new Map();
  const localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)); }, removeItem: (k) => { store.delete(k); } };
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
const desktopBridge = (extra = {}) => Object.assign({ status: async () => ({ backend: true, wireguard: true, openvpn: true, up: false }), connect: async () => ({ up: true }), disconnect: async () => ({ up: false }) }, extra);
const settle = () => new Promise((r) => setImmediate(r));

// ---- catalog ---------------------------------------------------------------------------------------
test('server hosts are named automatically, with the flag of the country', () => {
  const C = catalog();
  assert.deepEqual(JSON.parse(JSON.stringify(C.describeEndpoint('us-at.jumptoserver.com:51820'))), { country: 'US', city: 'Atlanta', label: 'Atlanta, United States', flag: '🇺🇸', host: 'us-at.jumptoserver.com' });
  assert.equal(C.describeEndpoint('at-01.jumptoserver.com').label, 'Vienna, Austria', 'a known server wins over the country-code guess');
  assert.equal(C.describeEndpoint('uk1234.nordvpn.com').label, 'United Kingdom');
  assert.equal(C.describeEndpoint('203.0.113.7:51820').label, '203.0.113.7', 'an IP address is shown as is');
  assert.equal(C.describeEndpoint('').label, 'Custom server');
});

test('every provider has a logo file and FastestVPN offers account sign-in with its server list', () => {
  const C = catalog();
  for (const p of C.PROVIDERS) if (p.id !== 'custom') assert.ok(fs.existsSync(path.join(ROOT, p.logo)), `${p.label} logo ${p.logo}`);
  assert.equal(C.PROVIDERS[0].id, 'fastestvpn');
  assert.deepEqual([...C.provider('fastestvpn').methods], ['signin', 'wireguard', 'ovpn']);
  const list = C.servers('fastestvpn');
  assert.ok(list.length >= 50);
  assert.equal(new Set(list.map((s) => s.id)).size, list.length, 'location ids are unique');
  for (const s of list) assert.match(s.host, /^[a-z0-9-]+\.jumptoserver\.com$/);
});

test('the .ovpn filter keeps a provider file and refuses ones that would run programs', () => {
  const C = catalog();
  const ok = C.sanitizeOvpn(TEMPLATE + 'remote us-ny1.jumptoserver.com 4443\nproto tcp\n');
  assert.deepEqual(JSON.parse(JSON.stringify(ok.remotes)), [{ host: 'us-ny1.jumptoserver.com', port: 4443, proto: 'tcp' }]);
  assert.match(ok.config, /<ca>[\s\S]*<\/ca>/);
  assert.match(ok.config, /^auth-user-pass$/m);
  for (const [bad, why] of [
    [TEMPLATE + 'remote a.example 1194\nscript-security 2\nup /tmp/evil.sh\n', /start programs/],
    [TEMPLATE + 'remote a.example 1194\nplugin /tmp/x.so\n', /start programs/],
    ['client\nremote a.example 1194\nca /etc/ssl/ca.pem\n', /certificate files on disk/],
    [TEMPLATE, /no server/],
    ['client\nremote a.example 1194\n', /no <ca>/],
  ]) assert.throws(() => C.sanitizeOvpn(bad), why);
  // An unknown block is dropped whole: its lines are never read as settings.
  const odd = C.sanitizeOvpn('client\n<script>\nup /tmp/evil.sh\n</script>\nremote a.example 1194\n' + TEMPLATE.slice(TEMPLATE.indexOf('<ca>')));
  assert.ok(!/script|evil/.test(odd.config));
});

// ---- setup methods ---------------------------------------------------------------------------------
test('a FastestVPN WireGuard file is accepted (stray tab after the key) and named Atlanta', async () => {
  const { vpn, store } = load({ bridge: desktopBridge() });
  await vpn.saveSetup({ providerId: 'fastestvpn', method: 'wireguard', configText: FASTEST_WG });
  const st = vpn.status();
  assert.equal(st.setup.protocol, 'WireGuard');
  assert.equal(st.location.label, 'Atlanta, United States');
  assert.equal(st.location.flag, '🇺🇸');
  assert.ok(!store.get('relay.vpn.v1').includes(PRIV));
});

test('signing in keeps the login only in protected storage and needs both fields', async () => {
  const { vpn, secrets, store } = load({ bridge: desktopBridge() });
  await settle();
  await assert.rejects(vpn.saveSetup({ providerId: 'fastestvpn', method: 'signin', username: 'me', password: '' }), /password/);
  await assert.rejects(vpn.saveSetup({ providerId: 'fastestvpn', method: 'signin', username: 'me\nx', password: 'p' }), /line breaks/);
  await assert.rejects(vpn.saveSetup({ providerId: 'fastestvpn', method: 'signin', location: 'nowhere', username: 'me', password: 'p' }), /Choose a location/);
  await vpn.saveSetup({ providerId: 'fastestvpn', method: 'signin', username: ' me@example.com ', password: 's3cret-pass' });
  const saved = JSON.parse(secrets.get('vpn'));
  assert.deepEqual(saved.openvpn, { source: 'catalog', location: 'auto', proto: 'udp', username: 'me@example.com', password: 's3cret-pass' });
  const prefs = store.get('relay.vpn.v1');
  assert.ok(!prefs.includes('s3cret-pass') && !prefs.includes('me@example.com'), 'the login never reaches localStorage');
  assert.equal(vpn.location().label, 'Automatic (fastest)');
  assert.match(vpn.summary(), /Off · ⚡\u2002Automatic/);
});

test('Automatic shows the server the bridge picked once connected', async () => {
  const { vpn } = load({ bridge: desktopBridge({ connect: async () => ({ up: true, server: { id: 'de-frankfurt', host: 'de-01.jumptoserver.com' } }) }) });
  await settle();
  await vpn.saveSetup({ providerId: 'fastestvpn', method: 'signin', username: 'u', password: 'p' });
  await vpn.connect();
  assert.equal(vpn.summary(), 'Connected · 🇩🇪\u2002Frankfurt, Germany');
  assert.equal(vpn.location().auto, true);
});

test('changing the location or protocol keeps the saved login and reconnects a live tunnel', async () => {
  const calls = [];
  const { vpn, secrets } = load({ bridge: desktopBridge({ connect: async () => { calls.push('connect'); return { up: true }; }, disconnect: async () => { calls.push('disconnect'); return { up: false }; } }) });
  await settle();
  await vpn.saveSetup({ providerId: 'fastestvpn', method: 'signin', username: 'u', password: 'p' });
  await vpn.connect();
  await vpn.updateSignIn({ location: 'gb-1' });
  assert.deepEqual(calls, ['connect', 'disconnect', 'connect']);
  await vpn.updateSignIn({ proto: 'tcp' });
  const o = JSON.parse(secrets.get('vpn')).openvpn;
  assert.deepEqual([o.location, o.proto, o.username, o.password], ['gb-1', 'tcp', 'u', 'p']);
  assert.equal(vpn.location().label, 'London 1, United Kingdom');
  assert.equal(vpn.location().flag, '🇬🇧');
});

test('an imported .ovpn file is cleaned, named from its server, and saved with the login', async () => {
  const { vpn, secrets } = load({ bridge: desktopBridge() });
  await settle();
  await vpn.saveSetup({ providerId: 'nordvpn', method: 'ovpn', configText: TEMPLATE + 'remote de123.nordvpn.com 1194\n', username: 'svc', password: 'pw' });
  const o = JSON.parse(secrets.get('vpn')).openvpn;
  assert.equal(o.source, 'file');
  assert.ok(!/^#/m.test(o.configText), 'comments are dropped');
  assert.equal(vpn.location().label, 'Germany');
  await assert.rejects(vpn.saveSetup({ providerId: 'nordvpn', method: 'ovpn', configText: TEMPLATE + 'remote a.b 1\nup /bin/sh\n', username: 'u', password: 'p' }), /start programs/);
});

test('sign-in is refused clearly where this device cannot run OpenVPN (phones, TV)', async () => {
  const { vpn } = load({ bridge: { status: async () => ({ backend: true }), connect: async () => ({ up: true }), disconnect: async () => ({}) } });
  await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(vpn.capabilities())), { bridge: true, wireguard: true, openvpn: false, probed: true });
  await vpn.saveSetup({ providerId: 'fastestvpn', method: 'signin', username: 'u', password: 'p' });
  await assert.rejects(vpn.connect(), /Mac and Windows apps/);
  assert.match(vpn.summary(), /managed outside Relay/);
});

test('toggling one automation setting never resets the kill switch', async () => {
  const { vpn } = load({ bridge: desktopBridge() });
  vpn.setPrefs({ killSwitch: true });
  vpn.togglePref('autoConnect');
  vpn.togglePref('autoDisconnect');
  assert.deepEqual(JSON.parse(JSON.stringify(vpn.getPrefs())), { autoConnect: true, autoDisconnect: true, killSwitch: true });
  vpn.setPrefs({ autoConnect: false });
  assert.equal(vpn.getPrefs().killSwitch, true);
});

// ---- desktop OpenVPN runner --------------------------------------------------------------------------
function fakeOpenVpn({ result = 'ok', latencies = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-ovpn-'));
  const calls = [];
  let child = null;
  const C = catalog();
  const net = { connect: ({ host }) => {
    const s = new EventEmitter();
    s.setTimeout = () => {}; s.destroy = () => {};
    setImmediate(() => (host in latencies ? setTimeout(() => s.emit('connect'), latencies[host]) : s.emit('error', new Error('refused'))));
    return s;
  } };
  const ov = createOpenVpn({
    fs, path, net, catalog: C, dir: () => dir, sleep: () => new Promise((r) => setTimeout(r, 5)),
    template: (id) => (id === 'fastestvpn' ? TEMPLATE : null),
    run: async (bin, args) => { calls.push([bin, ...args]); if (args[0] === '--version' && bin === '/opt/homebrew/sbin/openvpn') return 'OpenVPN 2.7.8'; throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); },
    elevate: async (bin, args) => {
      calls.push(['elevate', bin, ...args]);
      if (bin === '/bin/kill') { child = null; fs.writeFileSync(path.join(dir, 'vpn-openvpn.log'), 'SIGTERM[hard,] received, process exiting\n'); return; }
      const log = args[args.indexOf('--log') + 1], pid = args[args.indexOf('--writepid') + 1];
      child = process.pid; // a live pid stands in for the root daemon
      fs.writeFileSync(pid, String(child));
      fs.writeFileSync(log, result === 'ok' ? 'TLS: Initial packet\nInitialization Sequence Completed\n' : 'AUTH: Received control message: AUTH_FAILED\n');
    },
  });
  return { ov, calls, dir };
}

test('OpenVPN connects to the chosen location with a 0600 config and login file, and cleans up', async (t) => {
  const { ov, calls, dir } = fakeOpenVpn();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const res = await ov.connect({ providerId: 'fastestvpn', protocol: 'OpenVPN', openvpn: { source: 'catalog', location: 'us-newyork', proto: 'tcp', username: 'u', password: 'p' } }, 'FastestVPN');
  assert.equal(res.server.host, 'us-ny1.jumptoserver.com');
  const conf = fs.readFileSync(path.join(dir, 'vpn-openvpn.conf'), 'utf8');
  assert.match(conf, /^remote us-ny1\.jumptoserver\.com 4443$/m);
  assert.match(conf, /^proto tcp$/m);
  assert.match(conf, new RegExp(`^auth-user-pass ${path.join(dir, 'vpn-openvpn.auth').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm'));
  assert.match(conf, /^data-ciphers-fallback AES-256-CBC$/m, 'old CBC servers still negotiate');
  assert.match(conf, /^allow-compression asym$/m, 'OpenVPN 2.6+ accepts the server’s compression');
  assert.equal(conf.match(/^remote /gm).length, 1, 'only the chosen server');
  for (const f of ['vpn-openvpn.conf', 'vpn-openvpn.auth']) assert.equal(fs.statSync(path.join(dir, f)).mode & 0o777, 0o600, f);
  assert.equal(fs.readFileSync(path.join(dir, 'vpn-openvpn.auth'), 'utf8'), 'u\np\n');
  const start = calls.find((c) => c[0] === 'elevate' && c[1].endsWith('openvpn'));
  assert.ok(start.includes('--daemon') && !start.join(' ').includes(' p '), 'the password is never on the command line');
  assert.equal(ov.isUp(), true);
  await ov.disconnect();
  assert.ok(calls.some((c) => c[0] === 'elevate' && c[1] === '/bin/kill'));
  for (const f of ['vpn-openvpn.conf', 'vpn-openvpn.auth', 'vpn-openvpn.pid']) assert.equal(fs.existsSync(path.join(dir, f)), false, f + ' removed');
});

test('a wrong FastestVPN login is reported as such and nothing is left behind', async (t) => {
  const { ov, dir } = fakeOpenVpn({ result: 'auth' });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  await assert.rejects(ov.connect({ providerId: 'fastestvpn', openvpn: { source: 'catalog', location: 'gb-1', proto: 'udp', username: 'u', password: 'wrong' } }, 'FastestVPN'), /FastestVPN did not accept that username and password/);
  assert.equal(fs.existsSync(path.join(dir, 'vpn-openvpn.auth')), false, 'the login file is deleted');
});

test('Automatic picks the server that answers fastest', async (t) => {
  const { ov, dir } = fakeOpenVpn({ latencies: { 'us-ny1.jumptoserver.com': 40, 'de-01.jumptoserver.com': 5, 'uk-01.jumptoserver.com': 20 } });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const res = await ov.connect({ providerId: 'fastestvpn', openvpn: { source: 'catalog', location: 'auto', proto: 'udp', username: 'u', password: 'p' } }, 'FastestVPN');
  assert.equal(res.server.id, 'de-frankfurt');
  assert.ok(res.ms >= 0);
  await ov.disconnect();
});

test('without OpenVPN installed the runner says how to install it and writes nothing', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-ovpn-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const ov = createOpenVpn({ fs, path, net: {}, catalog: catalog(), dir: () => dir, template: () => TEMPLATE, run: async () => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); }, elevate: async () => { throw new Error('must not elevate'); } });
  assert.equal(await ov.available(), false);
  await assert.rejects(ov.connect({ providerId: 'fastestvpn', openvpn: { source: 'catalog', location: 'auto', username: 'u', password: 'p' } }), /brew install openvpn/);
  assert.equal(fs.readdirSync(dir).length, 0);
});
