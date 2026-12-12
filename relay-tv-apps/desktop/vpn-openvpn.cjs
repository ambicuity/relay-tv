'use strict';
// OpenVPN tunnel for desktop/vpn.cjs: signing in with a VPN account (FastestVPN's built-in server
// list, or any provider's imported .ovpn file plus its login). OpenVPN needs admin rights, so it is
// started through the same approval ladder as wg-quick (passed in as `elevate`). The config and the
// login file live in the app's data folder with 0600 permissions only while the tunnel is up.
// `openvpn --daemon` returns before it has connected, so success is read from OpenVPN's own log:
// "Initialization Sequence Completed" means up, "AUTH_FAILED" means the login was refused.
// Nothing secret is logged or returned: errors name the server and the reason, never the login.

const LOG_DONE = /Initialization Sequence Completed/;
const LOG_AUTH = /AUTH_FAILED|auth-failure/i;
const LOG_FATAL = /Exiting due to fatal error|process exiting|Cannot resolve host address|SIGTERM\[soft,/i;
const CONNECT_TIMEOUT_MS = 30000;
const POLL_MS = 250;
const PROBE_TIMEOUT_MS = 2500;
const OPENVPN_DIRS = ['/opt/homebrew/sbin', '/usr/local/sbin', '/opt/homebrew/bin', '/usr/local/bin', '/usr/sbin', ''];
// Modern OpenVPN negotiates ciphers; older provider servers only speak the cipher in their file.
const CIPHER_COMPAT = ['data-ciphers AES-256-GCM:AES-128-GCM:CHACHA20-POLY1305:AES-256-CBC', 'data-ciphers-fallback AES-256-CBC'];

/**
 * deps: { run(bin,args) → Promise<stdout>, elevate(bin,args) → Promise, fs, path, net, dir() → app data
 * folder, catalog (shell/vpn-catalog.js), template(providerId) → template text or null, sleep(ms) }
 */
function createOpenVpn(deps) {
  const { run, elevate, fs, path, net } = deps;
  const catalog = { server: (p, id) => deps.catalog.server(p, id), servers: (p) => deps.catalog.servers(p), sanitizeOvpn: (t) => deps.catalog.sanitizeOvpn(t) };
  const sleep = deps.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const files = () => {
    const d = deps.dir();
    return { conf: path.join(d, 'vpn-openvpn.conf'), auth: path.join(d, 'vpn-openvpn.auth'), log: path.join(d, 'vpn-openvpn.log'), pid: path.join(d, 'vpn-openvpn.pid') };
  };
  let BIN = null;

  async function resolve() {
    if (BIN) return BIN;
    for (const dir of OPENVPN_DIRS) {
      const bin = dir ? `${dir}/openvpn` : 'openvpn';
      try { await run(bin, ['--version']); BIN = bin; return bin; }
      catch (err) { /* OpenVPN exits 1 after printing its version on some builds */ if (err && /OpenVPN \d/.test(String(err.stdout || ''))) { BIN = bin; return bin; } }
    }
    return null;
  }
  async function available() { return !!(await resolve()); }

  function readPid() {
    try { const n = Number(String(fs.readFileSync(files().pid, 'utf8')).trim()); return n > 1 ? n : 0; } catch (err) { return 0; }
  }
  function alive(pid) {
    if (!pid) return false;
    try { process.kill(pid, 0); return true; } catch (err) { return err && err.code === 'EPERM'; } // root-owned: exists
  }
  function readLog() { try { return String(fs.readFileSync(files().log, 'utf8')); } catch (err) { return ''; } }
  function isUp() {
    const pid = readPid();
    return alive(pid) && LOG_DONE.test(readLog());
  }
  function remove(file) { try { fs.unlinkSync(file); } catch (err) { if (err.code !== 'ENOENT') throw err; } }
  function cleanup() { const f = files(); remove(f.conf); remove(f.auth); remove(f.pid); }

  // ---- choosing a server -----------------------------------------------------------------------
  function probe(host, port) {
    return new Promise((resolveProbe) => {
      const start = Date.now();
      const socket = net.connect({ host, port });
      const done = (ms) => { socket.destroy(); resolveProbe(ms); };
      socket.setTimeout(PROBE_TIMEOUT_MS, () => done(Infinity));
      socket.once('connect', () => done(Date.now() - start));
      socket.once('error', () => done(Infinity));
    });
  }
  /** Measures every server (TCP connect time) and returns them fastest first, unreachable ones last. */
  async function rank(list) {
    const timed = await Promise.all(list.map(async (s) => ({ server: s, ms: await probe(s.host, s.port) })));
    return timed.sort((a, b) => a.ms - b.ms);
  }

  // ---- building the configuration --------------------------------------------------------------
  async function buildConfig(saved) {
    const o = saved.openvpn || {};
    if (o.source === 'catalog') {
      const text = deps.template(saved.providerId);
      if (!text) throw new Error('Relay has no server list for this provider.');
      let chosen = o.location && o.location !== 'auto' ? catalog.server(saved.providerId, o.location) : null;
      if (o.location && o.location !== 'auto' && !chosen) throw new Error('The saved location is no longer offered. Choose another location.');
      let ms = null;
      if (!chosen) {
        const ranked = await rank(catalog.servers(saved.providerId));
        if (!ranked.length || ranked[0].ms === Infinity) throw new Error('No server answered. Check your internet connection.');
        chosen = ranked[0].server; ms = ranked[0].ms;
      }
      const proto = o.proto === 'tcp' ? 'tcp' : 'udp';
      const body = text.split('\n').filter((l) => !/^\s*(remote|proto)\s/.test(l)).join('\n');
      return { text: `${body.trim()}\nremote ${chosen.host} ${chosen.port}\nproto ${proto}\n`, server: chosen, ms };
    }
    if (o.source === 'file') {
      const clean = catalog.sanitizeOvpn(o.configText);
      const first = clean.remotes[0];
      return { text: clean.config, server: { id: '', host: first.host, port: first.port }, ms: null };
    }
    throw new Error('The saved OpenVPN setup is incomplete. Set it up again.');
  }
  function finalize(text, authFile) {
    let out = text.replace(/^auth-user-pass.*$/m, `auth-user-pass ${authFile}`);
    if (!/^auth-user-pass/m.test(out)) out += `auth-user-pass ${authFile}\n`;
    if (/^cipher\s/m.test(out) && !/^data-ciphers\s/m.test(out)) out += CIPHER_COMPAT.join('\n') + '\n';
    // OpenVPN 2.6+ refuses compression by default; accept what the server sends, never compress ours.
    if (/^(comp-lzo|compress)\b/m.test(out) && !/^allow-compression\s/m.test(out)) out += 'allow-compression asym\n';
    return out;
  }

  async function connect(saved, label) {
    const bin = await resolve();
    if (!bin) throw new Error('OpenVPN is not installed. Install it (on a Mac: brew install openvpn), or connect with your provider’s app.');
    const o = saved.openvpn || {};
    if (!o.username || !o.password) throw new Error('Sign in again: the saved login is incomplete.');
    if (isUp()) return { up: true };
    if (alive(readPid())) await stop();
    const built = await buildConfig(saved);
    const f = files();
    fs.writeFileSync(f.auth, `${o.username}\n${o.password}\n`, { mode: 0o600 });
    fs.writeFileSync(f.conf, finalize(built.text, f.auth), { mode: 0o600 });
    // Created by us so the root daemon writes into files this app can read.
    fs.writeFileSync(f.log, '', { mode: 0o600 });
    fs.writeFileSync(f.pid, '', { mode: 0o600 });
    try {
      await elevate(bin, ['--config', f.conf, '--daemon', 'relay-openvpn', '--writepid', f.pid, '--log', f.log]);
    } catch (err) { cleanup(); throw err; }
    const deadline = Date.now() + CONNECT_TIMEOUT_MS;
    while (Date.now() < deadline) {
      const log = readLog();
      if (LOG_DONE.test(log)) return { up: true, server: built.server, ms: built.ms };
      if (LOG_AUTH.test(log)) { await stop(); throw new Error(`${label || 'Your provider'} did not accept that username and password.`); }
      if (LOG_FATAL.test(log) || (readPid() && !alive(readPid()))) { await stop(); throw new Error(`The tunnel to ${built.server.host} could not start. Try another location or the TCP option.`); }
      await sleep(POLL_MS);
    }
    await stop();
    throw new Error(`${built.server.host} did not answer in time. Try another location or the TCP option.`);
  }

  async function stop() {
    const pid = readPid();
    if (alive(pid)) {
      try { await elevate('/bin/kill', [String(pid)]); }
      catch (err) { cleanup(); throw err; }
      for (let i = 0; i < 40 && alive(pid); i++) await sleep(POLL_MS);
    }
    cleanup();
  }

  return { available, isUp, connect, disconnect: stop, rank, buildConfig, finalize };
}

module.exports = { createOpenVpn };
