// Persist user library choices while replacing the prototype's demo content at launch.
(function () {
  var STORAGE_KEY = 'relay.library.v1';
  var TAG = '[relay-library]';
  // Only implemented appearance / layout choices belong here. In particular, never
  // serialize the whole prefs object: it contains integration credentials and demos.
  var PREFS = {
    theme: ['System', 'Light', 'Dark'], art: ['Small', 'Medium', 'Large'],
    rowSize: ['Small', 'Medium', 'Large'], epgStyle: ['Colorful', 'Greyscale'],
    epgLayout: ['Grid', 'List'], skip: ['10', '15', '30'], accent: 'color', rank: 'boolean', autoHero: 'boolean',
    expand: 'boolean', showFavs: 'boolean'
  };
  function object(x) { return !!x && typeof x === 'object' && !Array.isArray(x); }
  function safeKey(k) { return k !== '__proto__' && k !== 'constructor' && k !== 'prototype'; }
  function preferences(input) {
    var out = {};
    if (!object(input)) return out;
    Object.keys(PREFS).forEach(function (k) {
      var rule = PREFS[k], v = input[k];
      if (Array.isArray(rule) ? rule.indexOf(v) >= 0 : rule === 'boolean' ? typeof v === 'boolean' : typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v)) out[k] = v;
    });
    return out;
  }
  function truthMap(input) {
    var out = {};
    if (object(input)) Object.keys(input).forEach(function (k) { if (safeKey(k) && input[k]) out[k] = true; });
    return out;
  }
  function hostOf(playlist) {
    var host = playlist && playlist.host;
    if (typeof host !== 'string' || !host) return '';
    try { var url = new URL(host); return url.protocol + '//' + url.host.toLowerCase() + url.pathname.replace(/\/$/, ''); } catch (_) { return ''; }
  }
  function sections(input) {
    return Array.isArray(input) ? input.filter(function (x) { return object(x) && typeof x.id === 'string' && safeKey(x.id) && typeof x.on === 'boolean'; }).map(function (x) { return { id: x.id, on: x.on }; }) : [];
  }
  function load() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY), lib = raw ? JSON.parse(raw) : null;
      if (!object(lib) || !Array.isArray(lib.playlists) || !lib.playlists.length) return null;
      var playlists = lib.playlists.filter(function (p) { return object(p) && typeof p.name === 'string' && p.name.trim(); }).map(function (p) {
        var out = { name: p.name, meta: typeof p.meta === 'string' ? p.meta : '', h: Number.isFinite(p.h) ? p.h : 330 };
        var host = hostOf(p); if (host) out.host = host;
        return out;
      });
      if (!playlists.length) return null;
      var d = object(lib.desktop) ? lib.desktop : {};
      return { playlists: playlists, host: typeof lib.host === 'string' ? hostOf({ host: lib.host }) : hostOf(playlists[0]), libraryId: typeof lib.libraryId === 'string' ? lib.libraryId : '', desktop: {
        favorites: Array.isArray(d.favorites) ? d.favorites.filter(function (id) { return typeof id === 'string' || Number.isFinite(id); }) : [],
        watch: truthMap(d.watch), prefs: preferences(d.prefs), sections: sections(d.sections), sidebar: typeof d.sidebar === 'boolean' ? d.sidebar : undefined
      } };
    } catch (err) { console.warn(TAG + ' cannot read saved library', err); return null; }
  }
  function save(lib) { try { localStorage.setItem(STORAGE_KEY, JSON.stringify(lib)); } catch (err) { console.warn(TAG + ' cannot save library', err); } }
  function clear() { try { localStorage.removeItem(STORAGE_KEY); } catch (err) { console.warn(TAG + ' cannot clear saved library', err); } }
  var isDesktop = function (root) { return Array.isArray(root.state.playlists); };

  // The look is kept beside the library: it can be chosen before there is a playlist, and stays when one is added.
  var LOOK_KEY = 'relay.look.v1';
  function look() { try { return preferences(JSON.parse(localStorage.getItem(LOOK_KEY))); } catch (err) { return {}; } }
  function saveLook(prefs) {
    var p = preferences(prefs), next = {}; ['theme', 'accent'].forEach(function (k) { if (p[k]) next[k] = p[k]; });
    try { localStorage.setItem(LOOK_KEY, JSON.stringify(next)); } catch (err) { console.warn(TAG + ' cannot save the look', err); }
  }

  function freshPatch(root, playlists) {
    // Continue Watching shows real progress now (shell/progress.js; catalog-ui.js hides it while empty).
    if (isDesktop(root)) {
      clearTimeout(root.tt);
      return { playlists: playlists, pl: 0, favs: {}, downloads: [], recs: [], watch: {}, toast: null, toastText: '', sections: root.state.sections };
    }
    clearTimeout(root.st);
    // The picker now lists only the saved playlists, so the selection must point at one of them.
    return { pl: 0, favs: {}, downloads: [], recs: [], sync: null, syncDismissed: true, secs: showContinueOnce(root.state.secs, 'cont') };
  }
  // Earlier builds switched Continue Watching off (they had no progress to show) and saved that; switch
  // it back on once. A later choice in Customize Home is kept.
  var CONTINUE_MIGRATION = 'relay.continue.v1';
  function showContinueOnce(list, id) {
    var done = false;
    try { done = localStorage.getItem(CONTINUE_MIGRATION) === 'done'; localStorage.setItem(CONTINUE_MIGRATION, 'done'); } catch (e) {}
    return done || !Array.isArray(list) ? list : list.map(function (x) { return x.id === id ? Object.assign({}, x, { on: true }) : x; });
  }
  function restore(root, lib) {
    var patch = freshPatch(root, lib.playlists), d = lib.desktop;
    if (isDesktop(root) && d) {
      patch.prefs = Object.assign({}, root.state.prefs, look(), preferences(d.prefs));
      if (typeof d.sidebar === 'boolean') patch.sidebar = d.sidebar;
      var defaults = patch.sections || [];
      // Save only IDs/visibility, then merge into current definitions (including new sections).
      var ordered = [];
      sections(d.sections).forEach(function (saved) { var found = defaults.find(function (x) { return x.id === saved.id; }); if (found && !ordered.some(function (x) { return x.id === saved.id; })) ordered.push(Object.assign({}, found, { on: saved.on })); });
      patch.sections = ordered.concat(defaults.filter(function (x) { return !ordered.some(function (y) { return x.id === y.id; }); }));
      patch.sections = showContinueOnce(patch.sections, 'continue');
      patch.watch = truthMap(d.watch);
      var live = window.__relayLive;
      if (live && typeof live.restoreFavorites === 'function') patch.favs = live.restoreFavorites(d.favorites || []);
    }
    root.__relayRestoring = true;
    try { root.setState(patch); } finally { root.__relayRestoring = false; }
    installPersistence(root);
    if (window.__relayMacPro) window.__relayMacPro.keepFree();
  }
  function snapshot(root, previous) {
    var live = window.__relayLive, s = root.state, d = previous.desktop || {};
    var favorites = d.favorites || [];
    if (live && live.registry) {
      // Preserve temporarily unavailable IDs (e.g. an offline catalog) until removed
      // explicitly, while reflecting removals for every registered channel.
      var registered = Object.keys(live.registry).map(function (i) { return String(live.registry[i]); });
      favorites = favorites.filter(function (id) { return registered.indexOf(String(id)) < 0; });
      Object.keys(s.favs || {}).forEach(function (i) { var sid = live.registry[i]; if (s.favs[i] && sid !== undefined && !favorites.some(function (id) { return String(id) === String(sid); })) favorites.push(sid); });
    }
    return { favorites: favorites, watch: truthMap(s.watch), prefs: preferences(s.prefs), sections: sections(s.sections), sidebar: s.sidebar };
  }
  function installPersistence(root) {
    if (!isDesktop(root) || root.__relayLibraryInstalled) return;
    root.__relayLibraryInstalled = true;
    var setState = root.setState.bind(root);
    root.setState = function (update, cb) {
      var before = root.state;
      var result = setState(update, cb);
      var after = root.state;
      if (root.__relayRestoring || before === after) return result;
      if (before.favs === after.favs && before.watch === after.watch && before.prefs === after.prefs && before.sections === after.sections && before.sidebar === after.sidebar && before.playlists === after.playlists) return result;
      if (before.prefs !== after.prefs) saveLook(after.prefs);
      var lib = load();
      if (!lib) return result;
      // An import may already have committed the next provider before reload.
      if (lib.host !== hostOf(window.__relayLive && window.__relayLive.playlist)) return result;
      if (lib.libraryId && window.__relayLive && window.__relayLive.libraryId && lib.libraryId !== window.__relayLive.libraryId) return result;
      var next = snapshot(root, lib);
      if (JSON.stringify(next) !== JSON.stringify(lib.desktop)) { lib.desktop = next; save(lib); }
      return result;
    };
  }
  function withProvider(lib, playlist, counts, libraryId, replacesLibrary) {
    lib = lib || { desktop: {} };
    var host = hostOf(playlist);
    if (lib.host !== host || libraryId && lib.libraryId !== libraryId && (lib.libraryId || replacesLibrary)) lib.desktop = Object.assign({}, lib.desktop, { favorites: [], watch: {} });
    lib.host = host;
    if (typeof libraryId === 'string' && libraryId) lib.libraryId = libraryId;
    var p = { name: playlist.name, meta: ['plex', 'jellyfin', 'emby'].indexOf(playlist.kind) >= 0 ? counts.movies + ' movies · ' + counts.series + ' series' : String(counts.live) + ' channels', h: 330 };
    if (host) p.host = host;
    lib.playlists = [p];
    return lib;
  }
  function adoptFromDesign(root, enteredName) {
    var lib = load();
    var added = isDesktop(root) ? root.state.playlists[root.state.pl] : window.__relayMobilePlaylists && window.__relayMobilePlaylists[root.state.pl];
    var name = added && added.name || enteredName || 'New Playlist';
    var current = lib && lib.playlists && lib.playlists[0];
    if (lib && current && current.name === name) { installPersistence(root); return lib; }
    // First playlist, or a replacement: the library holds exactly the playlist the user just added.
    var playlist = Object.assign({}, current, { name: name, meta: added && typeof added.meta === 'string' ? added.meta : current && current.meta || '', h: added && Number.isFinite(added.h) ? added.h : 330 });
    lib = Object.assign({ host: '', desktop: {} }, lib, { playlists: [playlist] });
    save(lib);
    if (!isDesktop(root) && window.__relayMobilePlaylists) window.__relayMobilePlaylists.splice(0, window.__relayMobilePlaylists.length, playlist);
    restore(root, lib);
    return lib;
  }
  function applySaved(root) {
    var lib = load(), live = window.__relayLive;
    if (live && live.playlist) {
      // A placeholder for a library that could not be opened only names the playlist: the saved
      // library (counts, favorites, history) is kept as it is for when it opens again.
      if (window.__relayCatalogUnavailable) lib = lib || withProvider(null, live.playlist, live.counts, live.libraryId, live.replacesLibrary);
      else { lib = withProvider(lib, live.playlist, live.counts, live.libraryId, live.replacesLibrary); save(lib); }
    }
    if (!lib) {
      if (isDesktop(root)) { root.setState(function (s) { return { prefs: Object.assign({}, s.prefs, look()) }; }); installPersistence(root); }
      return false;
    }
    if (!isDesktop(root) && window.__relayMobilePlaylists) window.__relayMobilePlaylists.splice.apply(window.__relayMobilePlaylists, [0, window.__relayMobilePlaylists.length].concat(lib.playlists));
    restore(root, lib);
    return true;
  }
  function mobilePlaylists(demo) {
    var lib = load();
    window.__relayMobilePlaylists = lib ? lib.playlists : demo;
    return window.__relayMobilePlaylists;
  }
  function saveProvider(summary) {
    if (!summary || !summary.playlist || typeof summary.playlist.name !== 'string' || !summary.counts) return;
    save(withProvider(load(), summary.playlist, summary.counts, summary.libraryId, summary.replacesLibrary));
  }
  function start() {
    var tries = 0;
    var timer = setInterval(function () {
      tries += 1;
      var root = window.__relayDesign && window.__relayDesign.findRoot(function (l) { return typeof l.openAdd === 'function'; });
      if (root) {
        clearInterval(timer); applySaved(root);
        var shell = window.relayShell;
        if (window.__relayCatalogLocked && typeof root.confirm === 'function' && shell && shell.provider && shell.provider.relaunch) {
          root.confirm('Allow Keychain access', window.__relayCatalogError, shell.isStoreBuild ? 'Quit' : 'Relaunch', function () { shell.provider.relaunch(); });
        } else if (window.__relayCatalogError && typeof root.confirm === 'function') root.confirm('Reconnect your playlist', window.__relayCatalogError, 'OK', function () {});
      } else if (tries > 200) clearInterval(timer);
    }, 50);
  }
  window.__relayLibrary = Object.freeze({ load: load, clear: clear, adoptFromDesign: adoptFromDesign, applySaved: applySaved, mobilePlaylists: mobilePlaylists, saveProvider: saveProvider });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
