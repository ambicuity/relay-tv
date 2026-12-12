'use strict';
// Small named secrets for integrations (user-entered API keys, Trakt sign-in tokens), sealed with
// Electron safeStorage (macOS Keychain / Windows DPAPI) like the provider login, one JSON file of
// ciphertexts in userData. Slots are fixed names; values are short strings.
const { app, safeStorage } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const SLOT = /^[a-z][a-z0-9-]{0,31}$/;
const MAX_VALUE = 64 * 1024;
const file = () => path.join(app.getPath('userData'), 'secrets.json');

function readAll() {
  try { const data = JSON.parse(fs.readFileSync(file(), 'utf8')); return data && typeof data === 'object' && !Array.isArray(data) ? data : {}; }
  catch (err) { if (err.code !== 'ENOENT') console.warn('[secrets] cannot read the secrets file:', err.message); return {}; }
}
function writeAll(data) {
  const staged = file() + '.tmp';
  fs.writeFileSync(staged, JSON.stringify(data), { mode: 0o600 });
  fs.renameSync(staged, file());
}
function checkSlot(slot) { if (!SLOT.test(String(slot))) throw new Error('Unknown secret slot.'); }

function get(slot) {
  checkSlot(slot);
  const sealed = readAll()[slot];
  if (!sealed) return null;
  if (!safeStorage.isEncryptionAvailable()) throw new Error('Secure storage is locked. Relaunch Relay TV and allow Keychain access.');
  return safeStorage.decryptString(Buffer.from(sealed, 'base64'));
}
function set(slot, value) {
  checkSlot(slot);
  const data = readAll();
  if (value === null || value === undefined || value === '') delete data[slot];
  else {
    if (typeof value !== 'string' || value.length > MAX_VALUE) throw new Error('That value cannot be stored.');
    if (!safeStorage.isEncryptionAvailable()) throw new Error('Secure storage is locked. Relaunch Relay TV and allow Keychain access.');
    data[slot] = safeStorage.encryptString(value).toString('base64');
  }
  writeAll(data);
  return true;
}

module.exports = { get, set };
