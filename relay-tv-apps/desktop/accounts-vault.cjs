// Saved playlist logins for switching between playlists (desktop). The active account still lives
// in provider.json; every successful import is also remembered here so the sidebar's "Switch to"
// can re-import another playlist without asking for its password again. Each login is encrypted
// with the OS keychain (Electron safeStorage); the file holds only names and display hosts in clear.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const MAX_ACCOUNTS = 12;
const MAX_FILE_CONTENT = 40 * 1024 * 1024;

function keyOf(creds) {
  if (!creds) return '';
  if (creds.kind === 'm3u') return String(creds.host);
  return (creds.kind || 'xtream') + '|' + String(creds.host) + '|' + String(creds.user);
}
function displayHost(creds) {
  if (creds.kind === 'm3u') { try { return creds.source ? new URL(creds.source).host : 'Playlist file'; } catch { return 'M3U playlist'; } }
  if (creds.kind) return creds.serverName || creds.kind;
  try { return new URL(creds.host).host; } catch { return ''; }
}

/** A vault over a file path and an { encrypt(str) -> base64, decrypt(base64) -> str } cipher. */
function createVault(file, cipher, now = Date.now) {
  function read() {
    try { const v = JSON.parse(fs.readFileSync(file, 'utf8')); return Array.isArray(v && v.accounts) ? v.accounts : []; }
    catch (err) { if (err.code !== 'ENOENT') console.warn('[accounts] cannot read saved playlists:', err.message); return []; }
  }
  function write(accounts) {
    const staged = file + '.tmp';
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(staged, JSON.stringify({ version: 1, accounts }), { mode: 0o600 });
      fs.renameSync(staged, file);
    } finally { fs.rmSync(staged, { force: true }); }
  }
  /** Remembers (or refreshes) a login; `content` keeps a file playlist's text for switching back. */
  function remember(creds, name, content) {
    const key = keyOf(creds);
    if (!key) return null;
    const secret = { ...creds, name: String(name || creds.name || '') };
    if (typeof content === 'string' && content && Buffer.byteLength(content) <= MAX_FILE_CONTENT) secret.content = content;
    const entry = { key, name: secret.name || 'Playlist', kind: creds.kind || 'xtream', host: displayHost(creds), usedAt: now(), enc: cipher.encrypt(JSON.stringify(secret)) };
    const rest = read().filter((a) => a.key !== key);
    write([entry].concat(rest).slice(0, MAX_ACCOUNTS));
    return entry.key;
  }
  function list(activeKey) { return read().map((a) => ({ key: a.key, name: a.name, kind: a.kind, host: a.host, usedAt: a.usedAt, active: a.key === activeKey })); }
  function get(key) {
    const a = read().find((x) => x.key === String(key));
    if (!a) return null;
    try { return JSON.parse(cipher.decrypt(a.enc)); }
    catch (err) { throw new Error('This saved playlist cannot be opened. Add it again.'); }
  }
  function remove(key) { write(read().filter((a) => a.key !== String(key))); }
  return Object.freeze({ remember, list, get, remove, keyOf });
}

module.exports = { createVault, keyOf, MAX_ACCOUNTS };
