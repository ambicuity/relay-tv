// Several playlists on the iPhone. The provider runtime keeps one open playlist; this keeps the login of
// every playlist added on this phone in the Keychain (shell/secrets.js) and reopens one on request.
// The public list has names and colours only: logins never leave this module.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else {
    root.RelayIosAccounts = factory();
    var SLOT = 'playlist-accounts';
    if (root.relayShell && root.relayShell.provider) root.__relayIosAccounts = root.RelayIosAccounts.create({
      provider: root.relayShell.provider,
      libraries: root.RelayIosAccounts.libraryCache(root.indexedDB),
      current: function () { return root.relayShell.catalog.stored(); },
      store: { read: function () { return root.__relaySecrets.getJson(SLOT); }, write: function (v) { return root.__relaySecrets.setJson(SLOT, v); } },
    });
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  var LOOKS = Object.freeze([
    { icon: 'tv', color: '#ff9f0a' }, { icon: 'zap', color: '#0a84ff' }, { icon: 'moon', color: '#bf5af2' },
    { icon: 'leaf', color: '#30d158' }, { icon: 'heart', color: '#ff375f' }, { icon: 'flame', color: '#ff3b30' },
    { icon: 'star', color: '#8e8e93' }, { icon: 'globe', color: '#14919b' }, { icon: 'crown', color: '#b8860b' }, { icon: 'music', color: '#5856d6' },
  ]);

  // The id is shown to the page, so it is a hash: the address and user name stay in here.
  function hash(text) {
    var a = 0x811c9dc5, b = 0x1000193;
    for (var i = 0; i < text.length; i++) { var c = text.charCodeAt(i); a = Math.imul(a ^ c, 0x01000193) >>> 0; b = Math.imul(b ^ c, 0x5bd1e995) >>> 0; }
    return 'p' + a.toString(36) + b.toString(36);
  }
  function kindOf(c) { return ['m3u', 'plex', 'jellyfin', 'emby'].indexOf(c.type) < 0 ? 'xtream' : c.type; }
  function identity(c) { return hash([kindOf(c), String(c.url || '').trim().toLowerCase().replace(/\/+$/, ''), String(c.user || '').trim().toLowerCase()].join('|')); }

  /** Downloaded libraries (no logins), so reopening a playlist does not download it again. */
  function libraryCache(indexedDB) {
    var opening = null;
    function open() {
      return opening || (opening = new Promise(function (resolve, reject) {
        var r = indexedDB.open('relay-saved-libraries', 1);
        r.onupgradeneeded = function () { r.result.createObjectStore('libraries'); };
        r.onsuccess = function () { resolve(r.result); };
        r.onerror = function () { reject(r.error); };
      }));
    }
    function run(mode, work) {
      return open().then(function (db) {
        return new Promise(function (resolve, reject) {
          var tx = db.transaction('libraries', mode), request = work(tx.objectStore('libraries'));
          tx.oncomplete = function () { resolve(request.result); };
          tx.onerror = tx.onabort = function () { reject(tx.error); };
        });
      });
    }
    return {
      get: function (id) { return run('readonly', function (s) { return s.get(id); }); },
      put: function (id, catalog) { return run('readwrite', function (s) { return s.put(catalog, id); }); },
      remove: function (id) { return run('readwrite', function (s) { return s.delete(id); }); },
    };
  }
  var ORIGINS_KEY = 'relay.phone.origins', LIBRARY_ID = /^[\w-]{8,64}$/;
  var FRESH_MS = 24 * 60 * 60 * 1000;
  function isFresh(catalog) { return !!catalog && Date.now() - Date.parse(catalog.importedAt || '') < FRESH_MS; }

  function create(options) {
    var provider = options.provider, store = options.store, listeners = [];
    var libraries = options.libraries || { get: function () { return Promise.resolve(null); }, put: function () { return Promise.resolve(); }, remove: function () { return Promise.resolve(); } };
    // The cache only saves a download: without it every switch still works.
    function cached(work, fallback) { return Promise.resolve().then(work).catch(function (e) { if (typeof console !== 'undefined') console.warn('[relay-ios] saved library unavailable', e && e.message); return fallback; }); }
    var state = { accounts: [], active: '' };

    function emit() { listeners.slice().forEach(function (fn) { fn(); }); }
    function commit(next) { return Promise.resolve(store.write(next)).then(function () { state = next; emit(); }); }
    function find(id) { var a = state.accounts.filter(function (x) { return x.id === id; })[0]; if (!a) throw new Error('That playlist is no longer saved on this iPhone.'); return a; }
    function freeLook(accounts) { for (var i = 0; i < LOOKS.length; i++) if (!accounts.some(function (a) { return a.look === i; })) return i; return accounts.length % LOOKS.length; }
    function without(accounts, id) { return accounts.filter(function (a) { return a.id !== id; }); }
    function upsert(accounts, connection, libraryId) {
      var id = identity(connection), old = accounts.filter(function (a) { return a.id === id; })[0];
      var entry = { id: id, name: connection.name, url: connection.url, user: connection.user || '', pass: connection.pass || '', type: kindOf(connection), libraryId: libraryId || old && old.libraryId || '', look: old ? old.look : freeLook(accounts), kept: old && old.kept || '' };
      return old ? accounts.map(function (a) { return a.id === id ? entry : a; }) : accounts.concat([entry]);
    }
    function connectionOf(a) { return { name: a.name, url: a.url, user: a.user, pass: a.pass, type: a.type, libraryId: a.libraryId }; }

    /** Saves the open library once per download, and only under the playlist it belongs to. */
    function keepLibrary(id) {
      return cached(function () {
        return options.current && Promise.resolve(options.current()).then(function (catalog) {
          var a = state.accounts.filter(function (x) { return x.id === id; })[0], stamp = catalog && String(catalog.importedAt || '');
          if (!a || !catalog || catalog.libraryId && a.libraryId !== catalog.libraryId || stamp && a.kept === stamp) return null;
          return libraries.put(id, catalog).then(function () {
            return commit(Object.assign({}, state, { accounts: state.accounts.map(function (x) { return x.id === id ? Object.assign({}, x, { kept: stamp }) : x; }) }));
          });
        });
      }, null);
    }
    function forgetLibrary(id) { return cached(function () { return libraries.remove(id); }, null); }
    /** Loads the saved list and makes sure the open playlist is in it. */
    function sync(libraryId) {
      return Promise.resolve(store.read()).then(function (saved) {
        if (saved && Array.isArray(saved.accounts)) state = { accounts: saved.accounts, active: String(saved.active || '') };
        return provider.exportConnection();
      }).then(function (connection) {
        if (!connection) { state = Object.assign({}, state, { active: '' }); return emit(); }
        var accounts = upsert(state.accounts, connection, libraryId), next = { accounts: accounts, active: identity(connection) };
        var saved = JSON.stringify(next) === JSON.stringify(state) ? emit() : commit(next);
        return Promise.resolve(saved).then(function () { return keepLibrary(next.active); });
      });
    }
    function switchTo(id) {
      return Promise.resolve().then(function () {
        var target = find(id);
        return cached(function () { return libraries.get(id); }, null).then(function (catalog) {
          var saved = function () { return provider.connect(Object.assign(connectionOf(target), { catalog: catalog })); };
          if (isFresh(catalog)) return saved();
          return provider.connect(connectionOf(target)).catch(function (err) { if (!catalog) throw err; return saved(); });
        }).then(function (summary) {
          return commit(Object.assign({}, state, { active: id })).then(function () { return summary; });
        });
      });
    }
    /** Opens the first of `list` that answers; null when none does. */
    function openFirst(list) {
      if (!list.length) return Promise.resolve(null);
      return switchTo(list[0].id).then(function (summary) { return { account: list[0], summary: summary }; }, function () { return openFirst(list.slice(1)); });
    }
    /** Resolves { next, summary }: the playlist opened instead ('' when none could be, null when it was not open). */
    function remove(id) {
      return Promise.resolve().then(function () {
        find(id);
        var rest = without(state.accounts, id);
        if (state.active !== id) return commit({ accounts: rest, active: state.active }).then(function () { return { next: null }; });
        return openFirst(rest).then(function (opened) {
          if (opened) return commit({ accounts: without(state.accounts, id), active: opened.account.id }).then(function () { return { next: opened.account.name, summary: opened.summary }; });
          return provider.forget().then(function () { return commit({ accounts: rest, active: '' }); }).then(function () { return { next: '' }; });
        });
      }).then(function (result) { return forgetLibrary(id).then(function () { return result; }); });
    }
    /** Changes a playlist and opens it. The provider's own form of the address decides its identity. */
    function edit(id, changes) {
      return Promise.resolve().then(function () {
        var old = find(id);
        var next = { name: String(changes.name || '').trim() || old.name, url: String(changes.url || '').trim() || old.url, user: old.type === 'm3u' ? '' : String(changes.user || '').trim() || old.user, pass: changes.pass || old.pass, type: old.type };
        // A media server's saved sign-in belongs to one user: another name signs in again.
        if (next.user !== old.user && ['jellyfin', 'emby'].indexOf(old.type) >= 0) next.pass = changes.pass || '';
        // As typed: the scheme and port may be missing.
        if (['jellyfin', 'emby'].indexOf(old.type) >= 0) next.url = globalThis.RelayMediaServer.cleanAddress(next.url, old.type);
        next.libraryId = next.user === old.user ? old.libraryId : ''; // a moved server keeps favourites and history
        var isRename = next.url === old.url && next.user === old.user && next.pass === old.pass;
        return cached(function () { return isRename ? libraries.get(id) : null; }, null).then(function (catalog) {
          return provider.connect(isFresh(catalog) ? Object.assign({ catalog: catalog }, next) : next);
        }).then(function (summary) {
          return provider.exportConnection().then(function (connection) {
            var newId = identity(connection), others = newId === id ? state.accounts : without(state.accounts, newId);
            var renamed = others.map(function (a) { return a.id === id ? Object.assign({}, a, { id: newId, kept: newId === id ? a.kept : '' }) : a; });
            return commit({ accounts: upsert(renamed, connection, summary && summary.libraryId || next.libraryId), active: newId })
              .then(function () { return newId === id ? null : forgetLibrary(id); }).then(function () { return summary; });
          });
        });
      });
    }
    /** { libraryId: playlist id }: lets a backup find its playlists again on another phone. */
    function origins() { var out = {}; state.accounts.forEach(function (a) { if (a.libraryId) out[a.libraryId] = a.id; }); return out; }
    /** Backup entries with the other phone's library ids replaced by this phone's. */
    function adopt(entries) {
      var theirs = {};
      try { theirs = JSON.parse(entries[ORIGINS_KEY] || '{}') || {}; } catch (e) { theirs = {}; }
      var swaps = Object.keys(theirs).map(function (from) { var a = state.accounts.filter(function (x) { return x.id === theirs[from] && x.libraryId; })[0]; return a && LIBRARY_ID.test(from) ? [from, a.libraryId] : null; }).filter(Boolean);
      var out = {};
      Object.keys(entries).forEach(function (key) { out[key] = swaps.reduce(function (text, s) { return text.split(s[0]).join(s[1]); }, entries[key]); });
      return out;
    }
    function publicView(a) { var look = LOOKS[a.look] || LOOKS[0]; return { id: a.id, name: a.name, type: a.type, icon: look.icon, color: look.color, active: a.id === state.active }; }

    return Object.freeze({
      sync: sync, switchTo: switchTo, remove: remove, edit: edit, origins: origins, adopt: adopt,
      list: function () { return state.accounts.map(publicView); },
      active: function () { return state.accounts.filter(function (a) { return a.id === state.active; }).map(publicView)[0] || null; },
      /** The titles last downloaded for a playlist, or null (never opened on this phone). */
      library: function (id) { find(id); return cached(function () { return libraries.get(id); }, null); },
      /** For the edit form: the address and user name, never the password. */
      details: function (id) { var a = find(id); return { name: a.name, url: a.url, user: a.user, type: a.type }; },
      onChange: function (fn) { listeners.push(fn); },
    });
  }
  return Object.freeze({ create: create, libraryCache: libraryCache, ORIGINS_KEY: ORIGINS_KEY, LOOKS: LOOKS });
});
