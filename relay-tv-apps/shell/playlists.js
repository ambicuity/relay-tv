// Saved playlists registry: the foundation for multiple switchable playlists.
// Today an import replaces the single stored account; this module tracks every
// playlist the user added (Xtream accounts and M3U sources alike), which one is
// active, and derives per-playlist storage scopes so favourites, progress and
// reminders never leak across providers. The import/switch flow will drive it;
// until then it persists the registry and exposes the scopes the switch needs.
// Pure except for the injected store; fully unit-tested.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RelayPlaylists = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var ROOT = typeof globalThis !== 'undefined' ? globalThis : this;
  var MAX_PLAYLISTS = 10;

  function fail(message) { throw new Error(message); }

  function cleanName(name) {
    var n = String(name === undefined || name === null ? '' : name).trim();
    if (!n) fail('A playlist name is required.');
    if (n.length > 80) fail('The playlist name is too long.');
    return n;
  }

  function cleanHost(host) {
    var h = String(host === undefined || host === null ? '' : host).trim();
    if (!h) fail('A playlist address is required.');
    return h;
  }

  function cleanKind(kind) {
    var k = String(kind || 'xtream').trim().toLowerCase();
    if (['xtream', 'm3u', 'plex', 'jellyfin', 'emby'].indexOf(k) < 0) fail('Unknown playlist kind.');
    return k;
  }

  // Stable identity: same address (and user, when there is one) is the same playlist.
  // Trailing slashes and case do not make a new playlist (like library-state's host key).
  function identity(kind, host, user) {
    return kind + '|' + host.toLowerCase().replace(/\/+$/, '') + '|' + String(user || '').trim().toLowerCase();
  }

  function normalize(input) {
    if (!input || typeof input !== 'object') fail('A playlist with a name and address is required.');
    var kind = cleanKind(input.kind), host = cleanHost(input.host);
    return {
      id: identity(kind, host, input.user),
      name: cleanName(input.name),
      kind: kind, host: host,
      user: String(input.user || '').trim(),
      addedAt: 0, lastUsedAt: 0,
    };
  }

  function createRegistry(options) {
    options = options || {};
    var now = options.now || Date.now;
    var store = options.store || null; // { load(): array, save(array) }
    var listeners = [];
    function mem() { var items = []; return { load: function () { return items.slice(); }, save: function (next) { items = next.slice(); } }; }
    var backend = store || mem();

    function emit(type) { listeners.slice().forEach(function (fn) { try { fn({ type: type }); } catch (e) {} }); }
    function read() { var list = backend.load(); return Array.isArray(list) ? list.slice() : []; }

    function add(input) {
      var entry = normalize(input), t = now();
      var list = read();
      var at = -1;
      for (var i = 0; i < list.length; i++) if (list[i].id === entry.id) { at = i; break; }
      if (at >= 0) {
        // Re-adding refreshes the name without duplicating or losing timestamps.
        list[at] = Object.assign({}, list[at], { name: entry.name, user: entry.user, lastUsedAt: t });
      } else {
        if (list.length >= MAX_PLAYLISTS) fail('Too many playlists (up to ' + MAX_PLAYLISTS + '). Remove one first.');
        entry.addedAt = t; entry.lastUsedAt = t;
        list.push(entry);
      }
      backend.save(list);
      emit(at >= 0 ? 'updated' : 'added');
      return entry;
    }

    function remove(id) {
      var list = read().filter(function (e) { return e.id !== String(id); });
      if (list.length === read().length) fail('That playlist is not saved.');
      var wasActive = activeId() === String(id);
      backend.save(list);
      if (wasActive) backend.save(list.map(function (e, i) { return i === 0 ? Object.assign({}, e, { active: true }) : stripActive(e); }));
      emit('removed');
    }

    function stripActive(e) { var c = Object.assign({}, e); delete c.active; return c; }

    function rename(id, name) {
      var list = read(), found = false;
      var next = list.map(function (e) {
        if (e.id !== String(id)) return e;
        found = true;
        return Object.assign({}, e, { name: cleanName(name) });
      });
      if (!found) fail('That playlist is not saved.');
      backend.save(next);
      emit('renamed');
    }

    function activeId() {
      var list = read();
      for (var i = 0; i < list.length; i++) if (list[i].active) return list[i].id;
      return list.length ? list[0].id : '';
    }

    function setActive(id) {
      var list = read(), found = false;
      var next = list.map(function (e) {
        if (e.id !== String(id)) return stripActive(e);
        found = true;
        return Object.assign({}, e, { active: true, lastUsedAt: now() });
      });
      if (!found) fail('That playlist is not saved.');
      backend.save(next);
      emit('switched');
      return next.filter(function (e) { return e.id === String(id); })[0];
    }

    function list() { return read(); }
    function active() {
      var id = activeId(), list = read();
      for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
      return null;
    }

    /** Storage scope for per-playlist data (favourites, progress, reminders): base + playlist id. */
    function scopeKey(base, id) {
      var b = String(base || '').trim();
      if (!b) fail('A scope base is required.');
      return b + ':' + String(id === undefined ? activeId() || 'default' : id);
    }

    function onChange(fn) { listeners.push(fn); }

    return Object.freeze({
      add: add, remove: remove, rename: rename, list: list,
      setActive: setActive, active: active, scopeKey: scopeKey, onChange: onChange,
      MAX_PLAYLISTS: MAX_PLAYLISTS,
    });
  }

  // App wiring: one registry in localStorage, exposed as window.__relayPlaylists.
  // No credentials live here — only names, addresses and kinds.
  var STORE_KEY = 'relay.playlists.v1';
  function install() {
    if (!ROOT.localStorage || ROOT.__relayPlaylists) return;
    var storage = ROOT.localStorage;
    function readAll() {
      try {
        var v = JSON.parse(storage.getItem(STORE_KEY) || '[]');
        return Array.isArray(v) ? v : [];
      } catch (e) { return []; }
    }
    ROOT.__relayPlaylists = createRegistry({
      store: {
        load: readAll,
        save: function (list) { try { storage.setItem(STORE_KEY, JSON.stringify(list)); } catch (e) {} },
      },
    });
  }
  if (typeof ROOT.localStorage !== 'undefined') {
    if (typeof ROOT.document !== 'undefined') {
      if (ROOT.document.readyState === 'loading') ROOT.document.addEventListener('DOMContentLoaded', install);
      else install();
    } else install();
  }

  return { createRegistry: createRegistry, normalize: normalize };
});
