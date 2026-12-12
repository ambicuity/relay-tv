// VPN live-tunnel precondition gate (see docs/VPN-LIVE-CHECK.md): verifies THIS machine can run
// a real WireGuard tunnel through desktop/vpn.cjs and that the bridge code is wired. Prints
// redacted JSON only (no keys, paths outside userData, or server names) and exits nonzero
// unless everything passes. Needs wireguard-tools and non-interactive admin on the machine;
// the actual connect/geo/background/disconnect run is manual, on a device with a real server.
import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DESKTOP = path.join(ROOT, 'desktop');

const run = (bin, args) => new Promise((resolve) => {
  let settled = false;
  const done = (value) => { if (!settled) { settled = true; resolve(value); } };
  try {
    execFile(bin, args, { timeout: 15000 }, (error, stdout) => done({ ok: !error, out: String(stdout || '').trim().slice(0, 80) }));
  } catch (error) { done({ ok: false, out: 'spawn refused: ' + (error && error.code || error) }); }
});
const has = (file, needle) => { try { return readFileSync(file, 'utf8').includes(needle); } catch { return false; } };

const wg = await run('wg', ['--version']);
const sudo = await run('sudo', ['-n', 'true']);
const bridge = {
  module: existsSync(path.join(DESKTOP, 'vpn.cjs')),
  mainHandler: has(path.join(DESKTOP, 'main.cjs'), "ipcMain.handle('relay:vpn'"),
  preloadBridge: has(path.join(DESKTOP, 'preload.cjs'), 'relay:vpn'),
  packaged: has(path.join(DESKTOP, 'electron-builder.yml'), '- vpn.cjs'),
};
const result = { backend: { wireguardTools: wg.ok, nonInteractiveAdmin: sudo.ok }, bridge, shell: { module: existsSync(path.join(ROOT, 'shell/vpn.js')) } };
result.verdict = result.backend.wireguardTools && result.backend.nonInteractiveAdmin && Object.values(result.bridge).every(Boolean) && result.shell.module ? 'ready' : 'not-ready';
console.log(JSON.stringify(result));
process.exitCode = result.verdict === 'ready' ? 0 : 1;
