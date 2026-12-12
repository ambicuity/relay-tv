// API keys for integrations (SubSource, OpenSubtitles, TMDB) in one place: a key saved in Settings
// (protected storage, shell/secrets.js) wins over the one built into this app (config.js). Keys that
// older builds kept in player preferences (localStorage) move into protected storage once.
(function () {
  'use strict';
  var SLOT = 'api-keys';
  var NAMES = { subsource: 'subsourceApiKey', opensubtitles: 'openSubtitlesApiKey', tmdb: 'tmdbApiKey' };
  var LEGACY_PREFS = { subsource: 'ssKey', opensubtitles: 'osKey', tmdb: 'tmdbKey' };
  var saved = {}, listeners = [];

  function config(name) { var c = window.__relayConfig || {}; return String(c[NAMES[name]] || '').trim(); }
  function prefs() { var p = window.__relayPlayerPrefs; return p && p.get ? p.get() : {}; }
  function notify() { listeners.slice().forEach(function (fn) { try { fn(); } catch (e) {} }); }

  var ready = Promise.resolve().then(function () {
    var S = window.__relaySecrets;
    return S ? S.getJson(SLOT) : null;
  }).then(function (stored) {
    saved = stored && typeof stored === 'object' ? stored : {};
    var p = prefs(), moved = false;
    Object.keys(LEGACY_PREFS).forEach(function (name) {
      var legacy = String(p[LEGACY_PREFS[name]] || '').trim();
      if (legacy && !saved[name]) { saved[name] = legacy; moved = true; }
    });
    if (moved && window.__relaySecrets) {
      return window.__relaySecrets.setJson(SLOT, saved).then(function () {
        var patch = {}; Object.keys(LEGACY_PREFS).forEach(function (n) { patch[LEGACY_PREFS[n]] = ''; });
        if (window.__relayPlayerPrefs && window.__relayPlayerPrefs.set) window.__relayPlayerPrefs.set(patch);
      });
    }
  }).catch(function (err) { console.warn('[relay-keys] saved keys unavailable: ' + (err && err.message)); }).then(notify);

  /** The key to use: saved in Settings, else built in; '' when there is none. */
  function get(name) { return String(saved[name] || '').trim() || config(name); }
  /** 'saved' | 'built-in' | '' — for the Settings rows. */
  function source(name) { return String(saved[name] || '').trim() ? 'saved' : config(name) ? 'built-in' : ''; }
  /** Saves (or with '' removes) a key; the built-in key applies again once a saved one is removed. */
  function save(name, value) {
    if (!NAMES[name]) return Promise.reject(new Error('Unknown key.'));
    var next = Object.assign({}, saved);
    var v = String(value || '').trim();
    if (v) next[name] = v; else delete next[name];
    return window.__relaySecrets.setJson(SLOT, Object.keys(next).length ? next : null).then(function () { saved = next; notify(); });
  }
  window.__relayKeys = Object.freeze({ ready: ready, get: get, source: source, save: save, onChange: function (fn) { listeners.push(fn); } });
})();
