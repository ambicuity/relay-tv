// Profiles (every app): up to four people per device, each with their own favorites, watchlist,
// Continue Watching, player settings and Trakt sign-in. The playlist (provider account), API keys and
// guide sources are shared. A profile can be a children's profile (family categories only) and can be
// locked with a 4-digit PIN (stored as a salted SHA-256 hash).
//
// Loaded before every other shell script: in the browser it maps the per-profile storage keys of the
// active profile, so the rest of the app keeps using its usual keys. The first profile keeps the
// original (unsuffixed) keys, so existing data needs no migration. shell/profiles-ui.js draws the screens.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else {
    root.RelayProfiles = factory();
    if (root.localStorage && root.Storage) root.__relayProfiles = root.RelayProfiles.install(root);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  var STORE_KEY = 'relay.profiles.v1';
  var DEFAULT_ID = 'p1';
  var MAX_PROFILES = 4, MAX_NAME = 20, AVATARS = 8;
  // Data that belongs to a person. The library key is split: playlists stay shared (see mergeLibrary).
  var PER_PROFILE = ['relay.progress.v1', 'relay.progress.pending.v1', 'relay.player.v1', 'relay.continue.v1', 'relay.phone.v1', 'relay.look.v1'];
  var LIBRARY_KEY = 'relay.library.v1';
  var LIBRARY_PERSONAL = ['desktop', 'mobile'];
  var KIDS = /\b(kids?|child(ren)?|enfants?|ni[nñ]os|kinder|bambini|cartoons?|toons?|family|famil(le|ia)|disney|junior|bab(y|ies)|nick(elodeon)?|pixar|animation|animated|jeunesse)\b/i;
  var ADULT = /adult|xxx|18\+|porn|erotic/i;

  function kidsCategory(name) { var n = String(name || ''); return KIDS.test(n) && !ADULT.test(n); }
  function suffix(key, id) { return id === DEFAULT_ID ? key : key + '::' + id; }

  // ---- shared library <-> per-profile layout --------------------------------------------------------
  function parse(json) { try { var v = json ? JSON.parse(json) : null; return v && typeof v === 'object' ? v : null; } catch (e) { return null; } }
  /** The shared library with this profile's own layout (or none yet: defaults, no favorites). */
  function mergeLibrary(baseJson, overlayJson) {
    var base = parse(baseJson);
    if (!base) return baseJson;
    var overlay = parse(overlayJson) || {}, out = {};
    Object.keys(base).forEach(function (k) { if (LIBRARY_PERSONAL.indexOf(k) < 0) out[k] = base[k]; });
    LIBRARY_PERSONAL.forEach(function (k) { if (overlay[k] !== undefined) out[k] = overlay[k]; });
    return JSON.stringify(out);
  }
  /** Splits what a non-first profile writes: shared part (keeping the first profile's layout) + its own layout. */
  function splitLibrary(valueJson, previousBaseJson) {
    var value = parse(valueJson);
    if (!value) return { base: valueJson, overlay: null };
    var previous = parse(previousBaseJson) || {}, base = {}, overlay = {};
    Object.keys(value).forEach(function (k) { if (LIBRARY_PERSONAL.indexOf(k) < 0) base[k] = value[k]; else overlay[k] = value[k]; });
    LIBRARY_PERSONAL.forEach(function (k) { if (previous[k] !== undefined) base[k] = previous[k]; });
    return { base: JSON.stringify(base), overlay: JSON.stringify(overlay) };
  }

  // ---- PIN ------------------------------------------------------------------------------------------
  function hex(buf) { return Array.prototype.map.call(new Uint8Array(buf), function (b) { return ('0' + b.toString(16)).slice(-2); }).join(''); }
  function hashPin(pin, salt, cryptoImpl) {
    var subtle = cryptoImpl && cryptoImpl.subtle;
    if (!subtle) return Promise.reject(new Error('This device cannot lock profiles.'));
    return subtle.digest('SHA-256', new TextEncoder().encode(salt + ':' + pin)).then(hex);
  }
  function randomSalt(cryptoImpl) {
    var bytes = new Uint8Array(16);
    if (cryptoImpl && cryptoImpl.getRandomValues) cryptoImpl.getRandomValues(bytes); else for (var i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
    return hex(bytes.buffer);
  }
  function constantEqual(a, b) { if (a.length !== b.length) return false; var d = 0; for (var i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; }

  // ---- the profile list -----------------------------------------------------------------------------
  /** storage: a localStorage-like object (raw, unmapped). cryptoImpl: Web Crypto (for PIN hashes). */
  function createStore(storage, cryptoImpl) {
    cryptoImpl = cryptoImpl || (typeof crypto !== 'undefined' ? crypto : null);
    function read() {
      var v = parse(storage.getItem(STORE_KEY));
      var profiles = v && Array.isArray(v.profiles) ? v.profiles.filter(function (p) { return p && typeof p.id === 'string' && typeof p.name === 'string'; }).slice(0, MAX_PROFILES) : [];
      if (!profiles.length) profiles = [{ id: DEFAULT_ID, name: 'Me', avatar: 0, kids: false, autoplayNext: true, createdAt: 0 }];
      var active = v && profiles.some(function (p) { return p.id === v.active; }) ? v.active : profiles[0].id;
      return { profiles: profiles, active: active, ask: v && typeof v.ask === 'boolean' ? v.ask : null };
    }
    var state = read();
    function write() { storage.setItem(STORE_KEY, JSON.stringify(state)); }
    function publicView(p) { return { id: p.id, name: p.name, avatar: p.avatar, kids: !!p.kids, locked: !!p.pinHash, autoplayNext: p.autoplayNext !== false }; }
    function find(id) { var p = state.profiles.filter(function (x) { return x.id === id; })[0]; if (!p) throw new Error('That profile no longer exists.'); return p; }
    function cleanName(name, exceptId) {
      var n = String(name || '').trim().replace(/\s+/g, ' ');
      if (!n) throw new Error('Enter a profile name.');
      if (n.length > MAX_NAME) throw new Error('Profile names can be up to ' + MAX_NAME + ' characters.');
      if (state.profiles.some(function (p) { return p.id !== exceptId && p.name.toLowerCase() === n.toLowerCase(); })) throw new Error('A profile called “' + n + '” already exists.');
      return n;
    }
    function avatarOf(v) { var n = Number(v); return Number.isInteger(n) && n >= 0 && n < AVATARS ? n : 0; }
    function newId() { var id; do { id = 'p' + Math.random().toString(36).slice(2, 8); } while (state.profiles.some(function (p) { return p.id === id; })); return id; }
    var api = {
      list: function () { return state.profiles.map(publicView); },
      get: function (id) { return publicView(find(id)); },
      active: function () { return publicView(find(state.active)); },
      setActive: function (id) { find(id); state.active = id; write(); },
      /** Until chosen, asking starts with the second profile. */
      askOnLaunch: function () { return state.ask === null ? state.profiles.length > 1 : state.ask; },
      setAskOnLaunch: function (on) { state = { profiles: state.profiles, active: state.active, ask: !!on }; write(); },
      canAdd: function () { return state.profiles.length < MAX_PROFILES; },
      add: function (input) {
        if (state.profiles.length >= MAX_PROFILES) throw new Error('You can have up to ' + MAX_PROFILES + ' profiles on this device.');
        var p = { id: newId(), name: cleanName(input && input.name), avatar: avatarOf(input && input.avatar), kids: !!(input && input.kids), autoplayNext: !(input && input.autoplayNext === false), createdAt: Date.now() };
        state.profiles.push(p); write();
        return publicView(p);
      },
      update: function (id, patch) {
        var p = find(id);
        if ('name' in patch) p.name = cleanName(patch.name, id);
        if ('avatar' in patch) p.avatar = avatarOf(patch.avatar);
        if ('kids' in patch) p.kids = !!patch.kids;
        if ('autoplayNext' in patch) p.autoplayNext = !!patch.autoplayNext;
        write();
        return publicView(p);
      },
      remove: function (id) {
        if (state.profiles.length <= 1) throw new Error('A device needs at least one profile; you cannot delete the last profile.');
        find(id);
        state.profiles = state.profiles.filter(function (p) { return p.id !== id; });
        if (state.active === id) state.active = state.profiles[0].id;
        write();
        if (id !== DEFAULT_ID) PER_PROFILE.concat([LIBRARY_KEY]).forEach(function (k) { storage.removeItem(suffix(k, id)); });
        return id;
      },
      setPin: function (id, pin) {
        var p = find(id);
        if (pin === null || pin === '') { delete p.pinHash; delete p.pinSalt; write(); return Promise.resolve(); }
        if (!/^\d{4}$/.test(String(pin))) return Promise.reject(new Error('Your PIN must be 4 numbers.'));
        var salt = randomSalt(cryptoImpl);
        return hashPin(String(pin), salt, cryptoImpl).then(function (h) { p.pinSalt = salt; p.pinHash = h; write(); });
      },
      verifyPin: function (id, pin) {
        var p = find(id);
        if (!p.pinHash) return Promise.resolve(true);
        return hashPin(String(pin || ''), p.pinSalt, cryptoImpl).then(function (h) { return constantEqual(h, p.pinHash); });
      },
      keyFor: function (key) { return PER_PROFILE.indexOf(key) >= 0 ? suffix(key, state.active) : key; },
      /** Secret slot names (shell/secrets.js): the first profile keeps the plain name. */
      slot: function (name) { return state.active === DEFAULT_ID ? name : (name + '-' + state.active).slice(0, 32); },
      isKids: function () { return !!find(state.active).kids; },
      kidsCategory: kidsCategory,
      MAX: MAX_PROFILES, AVATARS: AVATARS,
    };
    return api;
  }

  // ---- browser: map the active profile's keys on localStorage ----------------------------------------
  function install(win) {
    var proto = win.Storage.prototype, raw = { get: proto.getItem, set: proto.setItem, remove: proto.removeItem };
    var ls = win.localStorage;
    var rawStore = { getItem: function (k) { return raw.get.call(ls, k); }, setItem: function (k, v) { return raw.set.call(ls, k, v); }, removeItem: function (k) { return raw.remove.call(ls, k); } };
    // For backups, which cover every profile (shell/backup.js).
    win.__relayRawStorage = Object.freeze(Object.defineProperty({ key: function (i) { return ls.key(i); }, getItem: rawStore.getItem, setItem: rawStore.setItem }, 'length', { get: function () { return ls.length; } }));
    var store = createStore(rawStore, win.crypto);
    function mine(storage) { return storage === ls; }
    proto.getItem = function (key) {
      if (!mine(this)) return raw.get.call(this, key);
      var id = store.active().id;
      if (key === LIBRARY_KEY && id !== DEFAULT_ID) return mergeLibrary(raw.get.call(this, key), raw.get.call(this, suffix(key, id)));
      return raw.get.call(this, store.keyFor(key));
    };
    proto.setItem = function (key, value) {
      if (!mine(this)) return raw.set.call(this, key, value);
      var id = store.active().id;
      if (key === LIBRARY_KEY && id !== DEFAULT_ID) {
        var parts = splitLibrary(String(value), raw.get.call(this, key));
        raw.set.call(this, key, parts.base);
        if (parts.overlay !== null) raw.set.call(this, suffix(key, id), parts.overlay);
        return;
      }
      return raw.set.call(this, store.keyFor(key), value);
    };
    proto.removeItem = function (key) {
      if (!mine(this)) return raw.remove.call(this, key);
      var id = store.active().id;
      if (key === LIBRARY_KEY && id !== DEFAULT_ID) return raw.remove.call(this, suffix(key, id));
      return raw.remove.call(this, store.keyFor(key));
    };
    return store;
  }

  return { DEFAULT_ID: DEFAULT_ID, MAX: MAX_PROFILES, createStore: createStore, install: install, mergeLibrary: mergeLibrary, splitLibrary: splitLibrary, kidsCategory: kidsCategory };
});
