// Encrypted backup of this device's Relay library: favourites, watchlist and library choices,
// Continue Watching, profiles, reminders, recording timers, playlists list, guide sources and
// channel overrides (every `relay.*` localStorage key except secrets, VPN set-up, downloads and
// diagnostics). The file is sealed with a passphrase the user chooses — PBKDF2-SHA-256
// (250 000 rounds) → AES-256-GCM through WebCrypto — so it can be kept in any cloud drive or sent
// to another device and restored there. Provider passwords, API keys and VPN credentials live in
// the OS-protected store and are never in the file. There is no Relay server: "cloud" backup
// means the user's own drive, and restoring is explicit.
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.RelayBackup = api; api.install(); }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var FORMAT = 'relay-tv-backup', VERSION = 1, ITERATIONS = 250000;
  var MIN_PASSPHRASE = 8, MAX_FILE_BYTES = 20 * 1024 * 1024;
  var EXCLUDED = [/^relay\.secret\./, /^relay\.vpn\./, /^relay\.mobile\.downloads/, /^relay\.error-reports/, /^relay\.onboarding/, /^relay\.(adfree|ads|mac)\./];

  function included(key) { return /^relay\./.test(key) && !EXCLUDED.some(function (re) { return re.test(key); }); }
  function cryptoApi() { var c = (typeof globalThis !== 'undefined' && globalThis.crypto) || null; if (!c || !c.subtle) throw new Error('Encryption is not available on this device.'); return c; }
  function b64(bytes) { var s = ''; for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]); return btoa(s); }
  function unb64(text) { var s = atob(text), out = new Uint8Array(s.length); for (var i = 0; i < s.length; i++) out[i] = s.charCodeAt(i); return out; }

  function keyFrom(passphrase, salt, usage) {
    var c = cryptoApi();
    return c.subtle.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveKey']).then(function (base) {
      return c.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: salt, iterations: ITERATIONS }, base, { name: 'AES-GCM', length: 256 }, false, [usage]);
    });
  }

  /** Snapshot of the included keys from a Storage-like object ({ length, key(i), getItem(k) }). */
  function collect(storage) {
    var out = {};
    for (var i = 0; i < storage.length; i++) { var k = storage.key(i); if (k && included(k)) out[k] = storage.getItem(k); }
    return out;
  }

  /** Seals a { key: string } map → backup file text (JSON). */
  function seal(entries, passphrase, nowMs) {
    if (String(passphrase || '').length < MIN_PASSPHRASE) return Promise.reject(new Error('Use a passphrase of at least ' + MIN_PASSPHRASE + ' characters.'));
    var c = cryptoApi(), salt = c.getRandomValues(new Uint8Array(16)), iv = c.getRandomValues(new Uint8Array(12));
    var plain = new TextEncoder().encode(JSON.stringify({ createdAt: nowMs || Date.now(), entries: entries }));
    return keyFrom(passphrase, salt, 'encrypt').then(function (key) { return c.subtle.encrypt({ name: 'AES-GCM', iv: iv }, key, plain); }).then(function (cipher) {
      return JSON.stringify({ format: FORMAT, version: VERSION, kdf: { name: 'PBKDF2-SHA-256', iterations: ITERATIONS, salt: b64(salt) }, cipher: { name: 'AES-256-GCM', iv: b64(iv) }, data: b64(new Uint8Array(cipher)) });
    });
  }

  /** Opens backup file text → { createdAt, entries }; rejects on a wrong passphrase or bad file. */
  function open(text, passphrase) {
    var file;
    try {
      if (String(text).length > MAX_FILE_BYTES) throw new Error('size');
      file = JSON.parse(text);
    } catch (e) { return Promise.reject(new Error('That is not a Relay TV backup file.')); }
    if (!file || file.format !== FORMAT || !file.kdf || !file.cipher || typeof file.data !== 'string') return Promise.reject(new Error('That is not a Relay TV backup file.'));
    if (file.version !== VERSION) return Promise.reject(new Error('This backup was made by a newer version of Relay TV.'));
    var iterations = Number(file.kdf.iterations);
    if (iterations !== ITERATIONS) return Promise.reject(new Error('This backup uses settings this version cannot read.'));
    var c = cryptoApi();
    return keyFrom(String(passphrase || ''), unb64(file.kdf.salt), 'decrypt')
      .then(function (key) { return c.subtle.decrypt({ name: 'AES-GCM', iv: unb64(file.cipher.iv) }, key, unb64(file.data)); })
      .catch(function () { throw new Error('Wrong passphrase, or the backup file is damaged.'); })
      .then(function (plain) {
        var body = JSON.parse(new TextDecoder().decode(plain));
        var entries = {};
        Object.keys(body && body.entries || {}).forEach(function (k) { if (included(k) && typeof body.entries[k] === 'string') entries[k] = body.entries[k]; });
        return { createdAt: Number(body.createdAt) || 0, entries: entries };
      });
  }

  /** Writes restored entries; keys not in the backup are left as they are. Returns the count. */
  function apply(storage, entries) {
    var n = 0;
    Object.keys(entries).forEach(function (k) { if (included(k)) { storage.setItem(k, entries[k]); n += 1; } });
    return n;
  }

  // ---- app wiring ------------------------------------------------------------------------------
  function fileName() { return 'Relay TV backup ' + new Date().toISOString().slice(0, 10) + '.relaybackup'; }
  function download(text) {
    if (window.__relayShareFile) return window.__relayShareFile(fileName(), text, 'application/json'); // iPhone (shell/ios-ui.js)
    var blob = new Blob([text], { type: 'application/json' }), a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = fileName();
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000);
  }
  // The real keys of every profile: localStorage itself is mapped to the active one (shell/profiles.js).
  function rawStorage() { return window.__relayRawStorage || localStorage; }
  function install() {
    if (typeof window === 'undefined' || typeof localStorage === 'undefined' || window.__relayBackup) return;
    window.__relayBackup = Object.freeze({
      exportTo: function (passphrase) { return seal(collect(rawStorage()), passphrase).then(function (text) { return Promise.resolve(download(text)).then(function () { return text.length; }); }); },
      /** `translate(entries)` may adjust the entries before they are written. */
      restoreFrom: function (text, passphrase, translate) { return open(text, passphrase).then(function (body) { return { createdAt: body.createdAt, restored: apply(rawStorage(), translate ? translate(body.entries) : body.entries) }; }); },
      count: function () { return Object.keys(collect(rawStorage())).length; },
    });
  }

  return { install: install, seal: seal, open: open, collect: collect, apply: apply, included: included, ITERATIONS: ITERATIONS };
});
