'use strict';
// Desktop tunnel bridge (desktop/vpn.cjs): wg-quick up/down driven from the main process, the
// saved setup read from protected storage, the config file living only while the tunnel is up.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const SOURCE = fs.readFileSync(path.join(__dirname, '../../desktop/vpn.cjs'), 'utf8');
const PRIV = 'A'.repeat(42) + 'A=';
const PUB = 'B'.repeat(42) + 'Q=';
const SETUP = JSON.stringify({
  providerId: 'mullvad', protocol: 'WireGuard',
  wireguard: { privateKey: PRIV, address: '10.0.0.2/32', dns: '1.1.1.1', publicKey: PUB, endpoint: 'vpn.example.com:51820', allowedIps: '0.0.0.0/0', presharedKey: '', keepalive: 0 },
});

function load({ setup = SETUP, handle }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-vpn-'));
  const calls = [];
  const electron = { app: { getPath: (name) => { assert.equal(name, 'userData'); return dir; } } };
  const secrets = { get: (slot) => (slot === 'vpn' ? setup : null) };
  const execFile = (bin, args, _opts, cb) => {
    calls.push({ bin, args });
    Promise.resolve().then(() => handle(bin, args)).then(
      (out) => cb(null, out || ''),
      (err) => { const e = new Error(err.message || 'failed'); e.code = err.code; cb(e); },
    );
  };
  const module = { exports: {} };
  const stub = (id) => id === 'electron' ? electron : id === './secrets.cjs' ? secrets : id === 'node:child_process' ? { execFile } : id === './vpn-openvpn.cjs' ? require('../../desktop/vpn-openvpn.cjs') : require(id);
  vm.runInNewContext(SOURCE, { require: stub, module, console, Buffer, Promise, JSON, Object, String, Number, Math }, { filename: 'vpn.cjs' });
  return { vpn: module.exports, calls, dir, conf: path.join(dir, 'vpn-relay0.conf') };
}

function stateful() {
  let up = false;
  return (bin, args) => {
    if ((bin.endsWith('/wg') || bin === 'wg') && args[0] === '--version') return 'wireguard-tools 1.0';
    if ((bin.endsWith('/wg') || bin === 'wg') && args[0] === 'show') { if (!up) throw { code: 1, message: 'down' }; return 'handshake'; }
    if ((bin.endsWith('/wg-quick') || bin === 'wg-quick') && args[0] === 'up') { up = true; return ''; }
    if ((bin.endsWith('/wg-quick') || bin === 'wg-quick') && args[0] === 'down') { up = false; return ''; }
    throw { code: 1, message: 'unexpected call' };
  };
}

test('without the WireGuard tools the bridge reports honestly and writes nothing', async (t) => {
  const { vpn, calls, dir } = load({ handle: () => { throw { code: 'ENOENT', message: 'spawn wg ENOENT' }; } });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.deepEqual(JSON.parse(JSON.stringify(await vpn.status())), { backend: false, wireguard: false, openvpn: false, up: false, interface: 'relay0' });
  await assert.rejects(vpn.connect(), /not installed/);
  assert.equal(fs.readdirSync(dir).length, 0, 'no config file is written');
  assert.ok(!calls.some((c) => (c.bin.endsWith('/wg-quick') || c.bin === 'wg-quick')), 'wg-quick is never attempted');
});

test('connect writes a locked-down config and disconnect removes it', async (t) => {
  const { vpn, calls, dir, conf } = load({ handle: stateful() });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const st = await vpn.connect();
  assert.equal(st.up, true);
  const body = fs.readFileSync(conf, 'utf8');
  assert.ok(body.includes(`PrivateKey = ${PRIV}`) && body.includes('[Peer]') && body.includes('Endpoint = vpn.example.com:51820'));
  assert.equal(fs.statSync(conf).mode & 0o777, 0o600);
  assert.ok(calls.some((c) => (c.bin.endsWith('/wg-quick') || c.bin === 'wg-quick') && c.args[0] === 'up'), 'the tunnel is brought up');
  const down = await vpn.disconnect();
  assert.equal(down.up, false);
  assert.equal(fs.existsSync(conf), false, 'the config is deleted on disconnect');
});

test('an already-up tunnel is not brought up twice; a permission denial retries with sudo', async (t) => {
  const { vpn, calls, dir, conf } = load({ handle: (() => {
    let up = true;
    return (bin, args) => {
      if ((bin.endsWith('/wg') || bin === 'wg') && args[0] === '--version') return 'v';
      if ((bin.endsWith('/wg') || bin === 'wg') && args[0] === 'show') { if (!up) throw { code: 1, message: 'down' }; return 'h'; }
      if ((bin.endsWith('/wg-quick') || bin === 'wg-quick') && args[0] === 'down') { up = false; return ''; }
      if ((bin.endsWith('/wg-quick') || bin === 'wg-quick')) throw { code: 1, message: 'must not run up while already up' };
      throw { code: 1, message: 'unexpected' };
    };
  })() });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  await vpn.connect();
  assert.ok(!calls.some((c) => c.args[0] === 'up'), 'no second up while already up');
  await vpn.disconnect();
  assert.equal(fs.existsSync(conf), false);
});

test('a refused up retries non-interactively with sudo and cleans up on failure', async (t) => {
  const sudoCalls = [];
  const { vpn, calls, dir, conf } = load({ handle: (bin, args) => {
    if ((bin.endsWith('/wg') || bin === 'wg') && args[0] === '--version') return 'v';
    if ((bin.endsWith('/wg') || bin === 'wg') && args[0] === 'show') throw { code: 1, message: 'down' };
    if ((bin.endsWith('/wg-quick') || bin === 'wg-quick') && args[0] === 'up') throw { code: 1, message: 'RTNETLINK answers: Operation not permitted' };
    if (bin === 'sudo') { sudoCalls.push(args); throw { code: 1, message: 'sudo: a password is required' }; }
    throw { code: 1, message: 'unexpected' };
  } });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const err = await vpn.connect().catch((e) => e);
  assert.ok(/permission denied/i.test(err.message), 'the failure is explained, got: ' + err.message);
  assert.ok(!err.message.includes(PRIV), 'no key material in errors');
  assert.equal(sudoCalls[0][0], '-n', 'sudo is non-interactive');
  assert.match(sudoCalls[0][1], /wg-quick$/, 'sudo uses the resolved absolute path');
  assert.equal(fs.existsSync(conf), false, 'a failed up leaves no config behind');
  assert.ok(calls.some((c) => c.bin === 'sudo'), 'sudo is attempted before giving up');
});

test('connect without a saved setup refuses before touching the system', async (t) => {
  const { vpn, calls, dir } = load({ setup: null, handle: stateful() });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  await assert.rejects(vpn.connect(), /Set up a VPN first/);
  assert.ok(!calls.some((c) => (c.bin.endsWith('/wg-quick') || c.bin === 'wg-quick')), 'nothing is attempted without a setup');
});

test('a system password prompt is the last resort before giving up', async (t) => {
  const prompts = [];
  let up = false;
  const { vpn, calls, dir, conf } = load({ handle: (bin, args) => {
    if (/\/wg$/.test(bin) && args[0] === '--version') return 'v';
    if (/\/wg$/.test(bin) && args[0] === 'show') { if (!up) throw { code: 1, message: 'down' }; return 'handshake'; }
    if (/wg-quick$/.test(bin)) throw { code: 1, message: 'RTNETLINK answers: Operation not permitted' };
    if (bin === 'sudo') throw { code: 1, message: 'sudo: a password is required' };
    if (bin === '/usr/bin/osascript') { prompts.push(args); up = true; return ''; }
    throw { code: 1, message: 'unexpected ' + bin };
  } });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const st = await vpn.connect();
  assert.equal(st.up, true);
  assert.equal(prompts.length, 1, 'one approval prompt');
  assert.ok(prompts[0][1].includes('with administrator privileges'), 'osascript asks for admin rights');
  assert.ok(prompts[0][1].includes(conf), 'the prompt runs this setup only');
  assert.ok(!prompts[0][1].includes('A'.repeat(42)), 'no key material in the prompt');
  assert.ok(calls.some((c) => c.bin === 'sudo'), 'silent sudo is tried before prompting');
});

test('cancelling the system prompt explains the approval instead of failing cryptically', async (t) => {
  const { vpn, dir } = load({ handle: (bin, args) => {
    if (/\/wg$/.test(bin)) { if (args[0] === 'show') throw { code: 1, message: 'down' }; return 'v'; }
    if (/wg-quick$/.test(bin) || bin === 'sudo') throw { code: 1, message: 'nope' };
    if (bin === '/usr/bin/osascript') throw { code: 1, message: 'User canceled.' };
    throw { code: 1, message: 'unexpected' };
  } });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  await assert.rejects(vpn.connect(), /admin approval/);
});
