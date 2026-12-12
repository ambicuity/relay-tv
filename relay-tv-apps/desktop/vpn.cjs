'use strict';
// Desktop tunnel bridge behind `window.relayShell.vpn` (see shell/vpn.js): brings the saved
// WireGuard setup up and down with the system `wg-quick` tool (install it with your OS package
// manager: `brew install wireguard-tools` on macOS, your distro's `wireguard-tools` on Linux).
// Key material is read from protected storage here in the main process — the renderer never holds
// it — and the generated config file lives only while the tunnel is up (0600, deleted on down or
// on a failed up). Nothing secret is logged: errors carry commands and exit codes, never the config.
// With no `wg` backend, or on Windows without wg-quick, every op reports honestly instead of
// pretending, and the renderer falls back to "managed outside Relay".
const { app } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const net = require('node:net');
const secrets = require('./secrets.cjs');
const { createOpenVpn } = require('./vpn-openvpn.cjs');

const INTERFACE = 'relay0';
const SLOT = 'vpn';
const confFile = () => path.join(app.getPath('userData'), `vpn-${INTERFACE}.conf`);

function run(bin, args) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { windowsHide: true }, (error, stdout) => {
      if (error) { error.command = `${bin} ${args.join(' ')}`; reject(error); }
      else resolve(String(stdout || ''));
    });
  });
}

let backend = null; // null = unchecked, true = `wg` answers, false = missing
let WG = null, WG_QUICK = null;
// Finder-launched apps do not inherit the shell PATH, so Homebrew's /opt/homebrew/bin is
// invisible to a bare `wg` lookup. Probe the well-known locations explicitly instead.
const WG_DIRS = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', ''];
async function resolveBackend() {
  if (WG) { backend = true; return true; }
  for (const dir of WG_DIRS) {
    const wg = dir ? `${dir}/wg` : 'wg';
    try { await run(wg, ['--version']); WG = wg; WG_QUICK = dir ? `${dir}/wg-quick` : 'wg-quick'; backend = true; return true; }
    catch (err) { /* not here — try the next location */ }
  }
  WG = null; WG_QUICK = null; backend = false; return false;
}
async function hasBackend() {
  if (backend === false) return false;
  if (WG) { backend = true; return true; }
  return resolveBackend();
}

function readSetup() {
  let saved = null;
  try { saved = secrets.get(SLOT); } catch (err) { throw new Error(err && err.message || 'Secure storage is unavailable.'); }
  if (!saved) return null;
  try { saved = JSON.parse(saved); } catch (err) { return null; }
  if (!saved || !saved.wireguard || !saved.wireguard.privateKey) return null;
  return saved;
}

function renderConf(saved) {
  const w = saved.wireguard;
  const lines = ['[Interface]', `PrivateKey = ${w.privateKey}`, `Address = ${w.address}`];
  if (w.dns) lines.push(`DNS = ${w.dns}`);
  lines.push('[Peer]', `PublicKey = ${w.publicKey}`, `Endpoint = ${w.endpoint}`, `AllowedIPs = ${w.allowedIps || '0.0.0.0/0, ::/0'}`);
  if (w.presharedKey) lines.push(`PresharedKey = ${w.presharedKey}`);
  if (w.keepalive > 0) lines.push(`PersistentKeepalive = ${w.keepalive}`);
  return lines.join('\n') + '\n';
}

function removeConf() { try { fs.unlinkSync(confFile()); } catch (err) { if (err.code !== 'ENOENT') throw err; } }

async function isUp() {
  if (!WG && !(await resolveBackend())) return false;
  try { await run(WG, ['show', INTERFACE, 'latest-handshakes']); return true; }
  catch (err) { if (err && err.code === 'ENOENT') { WG = null; WG_QUICK = null; backend = false; } return false; }
}

// `wg-quick up/down` needs admin rights. Escalation ladder, each step only when the last
// fails: direct attempt, non-interactive sudo (a NOPASSWD rule authorizes it silently), then
// the system password prompt via osascript (the user approves in a macOS dialog; the password
// never touches the app). The resolved absolute path is used throughout so neither the app's
// PATH nor sudo's secure_path matters. Nothing secret is logged: commands carry paths only.
function shQuote(s) { return `'${String(s).replace(/'/g, `'\\''`)}'`; }
// `direct` tries the command without elevation first (wg-quick may already be allowed); OpenVPN skips
// it because its daemon reports success before failing to open the tunnel device.
async function elevateCmd(bin, args, direct = true) {
  const cmd = [bin].concat(args).map(shQuote).join(' ');
  let first = null;
  if (direct) {
    try { await run(bin, args); return; }
    catch (err) { first = err; if (err && (err.code === 'EACCES' || err.code === 'EPERM')) throw err; }
  }
  try { await run('sudo', ['-n', bin].concat(args)); return; }
  catch (second) {
    try { await run('/usr/bin/osascript', ['-e', `do shell script ${JSON.stringify(cmd)} with administrator privileges`]); return; }
    catch (third) {
      const cancelled = /user canceled|cancelled/i.test((third && third.message) || '');
      const err = new Error(cancelled
        ? 'The tunnel needs admin approval: approve the system prompt to connect, or connect with your provider’s app.'
        : 'Relay could not bring the tunnel up (permission denied). Approve the system prompt, allow it once with admin rights, or connect with your provider’s app.');
      err.cause = (first || second) && (first || second).message;
      throw err;
    }
  }
}
function elevate(op, file) { return elevateCmd(WG_QUICK, [op, file]); }
async function bringUp(file) {
  if (!WG_QUICK && !(await resolveBackend())) throw new Error('The WireGuard tools are not installed.');
  return elevate('up', file);
}

// Shared catalog (shell/vpn-catalog.js) from the bundled web app, like provider.cjs's shared modules.
let catalogCache = null;
function catalog() {
  if (catalogCache) return catalogCache;
  for (const dir of [path.join(__dirname, 'www'), path.join(__dirname, '..', 'www', 'desktop')]) {
    const file = path.join(dir, 'shell', 'vpn-catalog.js');
    if (fs.existsSync(file)) { catalogCache = require(file); return catalogCache; }
  }
  throw new Error('Relay TV: shared module vpn-catalog.js not found. Run `npm run build:www` in relay-tv-apps first.');
}
function template(providerId) {
  if (!/^[a-z0-9-]+$/.test(String(providerId || ''))) return null;
  try { return fs.readFileSync(path.join(__dirname, 'vpn-profiles', `${providerId}.ovpn`), 'utf8'); } catch (err) { return null; }
}
const openvpn = createOpenVpn({
  run, fs, path, net,
  elevate: (bin, args) => elevateCmd(bin, args, false),
  dir: () => app.getPath('userData'),
  get catalog() { return catalog(); },
  template,
});
function protocolOf(saved) { return saved && saved.protocol === 'OpenVPN' ? 'OpenVPN' : 'WireGuard'; }

async function status() {
  const wg = await hasBackend();
  const ov = await openvpn.available();
  const up = (wg && await isUp()) || openvpn.isUp();
  return { backend: wg || ov, wireguard: wg, openvpn: ov, up, interface: INTERFACE };
}

function readAnySetup() {
  let saved = null;
  try { saved = secrets.get(SLOT); } catch (err) { throw new Error(err && err.message || 'Secure storage is unavailable.'); }
  if (!saved) return null;
  try { return JSON.parse(saved); } catch (err) { return null; }
}

async function connect() {
  const saved = readAnySetup();
  if (!saved || !(saved.wireguard || saved.openvpn)) throw new Error('Set up a VPN first: choose a provider, then sign in or import its configuration.');
  if (protocolOf(saved) === 'OpenVPN') {
    if ((await hasBackend()) && (await isUp())) await disconnectWireGuard();
    let label = 'Your provider';
    try { const p = catalog().provider(saved.providerId); if (p) label = p.label; } catch (err) { /* label stays generic */ }
    const res = await openvpn.connect(saved, label);
    return { backend: true, up: true, interface: INTERFACE, protocol: 'OpenVPN', server: res.server ? { id: res.server.id, host: res.server.host } : null, ms: res.ms };
  }
  if (openvpn.isUp()) await openvpn.disconnect();
  return connectWireGuard();
}

async function connectWireGuard() {
  if (!(await hasBackend())) throw new Error('The WireGuard tools are not installed. Install wireguard-tools, or connect with your provider’s app.');
  const saved = readSetup();
  if (!saved) throw new Error('Set up a VPN first: choose a provider and import its WireGuard configuration.');
  if (await isUp()) return { backend: true, up: true, interface: INTERFACE, protocol: 'WireGuard' };
  fs.writeFileSync(confFile(), renderConf(saved), { mode: 0o600 });
  try {
    await bringUp(confFile());
  } catch (err) { removeConf(); throw err; }
  if (!(await isUp())) { try { await disconnectWireGuard(); } catch (err2) { removeConf(); } throw new Error('The tunnel did not come up. Check the configuration with your provider.'); }
  return { backend: true, up: true, interface: INTERFACE, protocol: 'WireGuard' };
}

async function disconnectWireGuard() {
  if (!(await hasBackend())) { removeConf(); return; }
  if (!(await isUp())) { removeConf(); return; }
  try { await elevate('down', confFile()); }
  finally { removeConf(); }
}

async function disconnect() {
  if (openvpn.isUp() || (await openvpnRunning())) await openvpn.disconnect();
  await disconnectWireGuard();
  return { backend: (await hasBackend()) || (await openvpn.available()), up: false, interface: INTERFACE };
}
async function openvpnRunning() { try { return fs.existsSync(path.join(app.getPath('userData'), 'vpn-openvpn.pid')); } catch (err) { return false; } }

/** Fastest servers first for a provider with a built-in list (FastestVPN): [{ id, ms }]. */
async function rank(providerId) {
  const list = catalog().servers(providerId);
  if (!list.length) return [];
  const ranked = await openvpn.rank(list);
  return ranked.map((r) => ({ id: r.server.id, ms: Number.isFinite(r.ms) ? r.ms : null }));
}

module.exports = { status, connect, disconnect, rank };
