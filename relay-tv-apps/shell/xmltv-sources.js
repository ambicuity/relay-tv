// Custom XMLTV guide sources (Settings ▸ TV Guide / EPG) for every app. Each source is downloaded and
// parsed as a stream (shell/xmltv.js) — in the desktop main process, from a native download on Android,
// with fetch elsewhere — keeping only programmes for this playlist's channels. The matched listings are
// cached per playlist in IndexedDB and refreshed every 12 hours; shell/epg.js shows them for channels
// the provider has no guide for. Source URLs often embed account details, so the list lives in
// protected storage (shell/secrets.js).
(function () {
  'use strict';
  var SLOT = 'xmltv-sources';
  var REFRESH_MS = 12 * 3600 * 1000, START_DELAY_MS = 15000;
  var PAST_S = 6 * 3600, AHEAD_S = 48 * 3600, PER_CHANNEL = 200;
  var sources = [], states = Object.create(null), listeners = [], cached = Object.create(null);
  function changed() { listeners.slice().forEach(function (fn) { try { fn(); } catch (e) {} }); }
  function library() { var L = window.__relayLive; return L && L.playlist ? String(L.libraryId || L.playlist.host || '') : ''; }

  // ---- cache (IndexedDB: one record per source URL) ---------------------------------------------------
  var opening = null;
  function db() {
    if (!window.indexedDB) return Promise.reject(new Error('No IndexedDB'));
    return opening || (opening = new Promise(function (resolve, reject) {
      var r = indexedDB.open('relay-xmltv', 1);
      r.onupgradeneeded = function () { r.result.createObjectStore('results'); };
      r.onsuccess = function () { resolve(r.result); };
      r.onerror = function () { reject(r.error); };
    }));
  }
  function cacheOp(mode, fn) {
    return db().then(function (d) {
      return new Promise(function (resolve, reject) {
        var tx = d.transaction('results', mode), req = fn(tx.objectStore('results'));
        tx.oncomplete = function () { resolve(req && req.result); };
        tx.onerror = tx.onabort = function () { reject(tx.error); };
      });
    });
  }

  // ---- loading ------------------------------------------------------------------------------------------
  function parse(stream) {
    var X = window.RelayXmltv, L = window.__relayLive;
    if (!X || !L || !L.guideChannels) return Promise.reject(new Error('Connect a playlist first: guide sources fill in its channels.'));
    var channels = L.guideChannels();
    var epgIds = Object.create(null), nameKeys = Object.create(null);
    channels.forEach(function (c) { if (c.epg) epgIds[String(c.epg).toLowerCase()] = 1; var k = X.nameKey(c.name); if (k) nameKeys[k] = 1; });
    var now = Math.floor(Date.now() / 1000);
    return X.loadFromStream(stream, {
      wanted: function (id, ch) { return !!epgIds[String(id).toLowerCase()] || !!(ch && ch.names.some(function (n) { return nameKeys[X.nameKey(n)]; })); },
      from: now - PAST_S, to: now + AHEAD_S, maxProgrammesPerChannel: PER_CHANNEL,
    }).then(function (result) {
      var map = X.matchChannels(channels, result.channels), listings = {}, programmes = 0;
      Object.keys(map).forEach(function (sid) { var l = result.listings[map[sid]]; if (l && l.length) { listings[sid] = l; programmes += l.length; } });
      return { listings: listings, stats: { channels: Object.keys(result.channels).length, matched: Object.keys(listings).length, programmes: programmes } };
    });
  }
  function download(url) {
    var shell = window.relayShell, C = window.Capacitor;
    if (shell && shell.xmltv) return shell.xmltv.load(url); // desktop: parsed in the main process
    var http = C && C.isNativePlatform && C.isNativePlatform() && C.isPluginAvailable && C.isPluginAvailable('RelayHttp') && (C.Plugins.RelayHttp || C.registerPlugin('RelayHttp'));
    if (http && C.convertFileSrc) {
      return http.download({ url: url, readTimeout: 300000, headers: { 'User-Agent': (window.__relayUserAgent && window.__relayUserAgent()) || 'RelayTV/2.0' } }).then(function (r) {
        var done = function () { return http.remove({ path: r.path }).catch(function () {}); };
        if (r.status < 200 || r.status >= 300) return done().then(function () { throw new Error('The guide server answered ' + r.status + '.'); });
        return fetch(C.convertFileSrc(r.path)).then(function (res) { return parse(res.body); }).then(function (out) { return done().then(function () { return out; }); }, function (err) { return done().then(function () { throw err; }); });
      });
    }
    return fetch(url).then(function (res) {
      if (!res.ok || !res.body) throw new Error('The guide server answered ' + res.status + '.');
      return parse(res.body);
    });
  }

  // ---- applying -----------------------------------------------------------------------------------------
  function applyAll() {
    var E = window.__relayEpg;
    if (!E || !E.addExternal) return;
    E.clearExternal();
    // Earlier sources win: apply the list in reverse so they overwrite later ones.
    sources.slice().reverse().forEach(function (s) { var c = cached[s.url]; if (c && c.lib === library()) E.addExternal(c.listings); });
  }
  function refresh(url) {
    states[url] = { state: 'loading' }; changed();
    return download(url).then(function (out) {
      var entry = { listings: out.listings, stats: out.stats, at: Date.now(), lib: library() };
      cached[url] = entry;
      states[url] = { state: 'ok', stats: out.stats, at: entry.at };
      applyAll(); changed();
      return cacheOp('readwrite', function (st) { return st.put(entry, url); }).catch(function () {});
    }).catch(function (err) {
      states[url] = { state: 'error', error: err && err.message || 'The guide could not be loaded.', stats: cached[url] && cached[url].stats, at: cached[url] && cached[url].at };
      changed();
    });
  }
  function save() { return window.__relaySecrets ? window.__relaySecrets.setJson(SLOT, sources.length ? sources : null) : Promise.resolve(); }
  function add(url) {
    var u = String(url || '').trim(), parsed;
    try { parsed = new URL(u); } catch (e) { return Promise.reject(new Error('That is not a valid URL.')); }
    if (!/^https?:$/.test(parsed.protocol)) return Promise.reject(new Error('Guide URLs must start with http:// or https://.'));
    if (sources.some(function (s) { return s.url === u; })) return Promise.reject(new Error('That guide source is already added.'));
    sources = sources.concat([{ url: u, addedAt: Date.now() }]);
    return save().then(function () { changed(); refresh(u); });
  }
  function remove(url) {
    sources = sources.filter(function (s) { return s.url !== url; });
    delete cached[url]; delete states[url];
    applyAll(); changed();
    return Promise.all([save(), cacheOp('readwrite', function (st) { return st.delete(url); }).catch(function () {})]);
  }
  function label(url) { try { var u = new URL(url); return u.host + (u.pathname.length > 1 ? u.pathname.replace(/^(.{0,28}).*$/, '$1') : ''); } catch (e) { return url; } }
  function describe(url) {
    var st = states[url] || {}, stats = st.stats || cached[url] && cached[url].stats, at = st.at || cached[url] && cached[url].at;
    if (st.state === 'loading') return 'Downloading and matching…';
    if (st.state === 'error') return st.error;
    if (!stats) return 'Not loaded yet';
    return stats.matched + ' channels matched · ' + stats.programmes.toLocaleString() + ' programmes' + (at ? ' · ' + new Date(at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
  }

  // Startup: show cached listings at once, refresh stale sources a little later.
  var ready = (window.__relaySecrets ? window.__relaySecrets.getJson(SLOT) : Promise.resolve(null)).then(function (list) {
    sources = Array.isArray(list) ? list.filter(function (s) { return s && typeof s.url === 'string'; }) : [];
    return Promise.all(sources.map(function (s) { return cacheOp('readonly', function (st) { return st.get(s.url); }).then(function (v) { if (v) cached[s.url] = v; }, function () {}); }));
  }).then(function () {
    var tries = 0;
    (function whenLibrary() {
      if (!window.__relayLive || !window.__relayEpg) { if (++tries < 120) setTimeout(whenLibrary, 500); return; }
      applyAll(); changed();
      setTimeout(function () { var O = window.__relayIosPrefs; if (O && !O.get('epgAuto')) return; sources.forEach(function (s) { var c = cached[s.url]; if (!c || c.lib !== library() || Date.now() - c.at > REFRESH_MS) refresh(s.url); }); }, START_DELAY_MS);
    })();
  }).catch(function (err) { console.warn('[relay-xmltv] guide sources unavailable: ' + (err && err.message)); });

  // Settings dialogs shared by both apps (shell/dropdown.js).
  function style() { return window.relayShell && window.relayShell.kind === 'electron' ? 'menu' : 'sheet'; }
  function addDialog() {
    if (!window.__relayDropdown) return;
    window.__relayDropdown.dialog({ style: style(), title: 'Add XMLTV source',
      message: 'An XMLTV guide URL (.xml or .xml.gz). Its programmes fill in channels your provider has no guide for, matched by guide id or channel name.',
      fields: [{ name: 'url', label: 'Guide URL', placeholder: 'https://example.com/guide.xml.gz' }],
      primary: { label: 'Add', run: function (v) { return add(v.url); } } });
  }
  function sourceDialog(url) {
    if (!window.__relayDropdown) return;
    window.__relayDropdown.dialog({ style: style(), title: label(url), message: url.replace(/([?&](?:username|password|user|pass|token|key)=)[^&]*/gi, '$1•••') + '\n' + describe(url),
      secondary: { label: 'Remove', run: function () { return remove(url); } }, primary: { label: 'Refresh now', run: function () { refresh(url); } } });
  }

  // Settings ▸ Clean up storage: the cached listings count as TV Guide data. Clearing keeps the
  // sources themselves; they download again on the next refresh.
  function cacheBytes() {
    return ready.then(function () { return Object.keys(cached).reduce(function (n, url) { try { return n + JSON.stringify(cached[url].listings).length; } catch (e) { return n; } }, 0); });
  }
  function clearCache() {
    Object.keys(cached).forEach(function (url) { delete cached[url]; delete states[url]; });
    applyAll(); changed();
    return cacheOp('readwrite', function (st) { return st.clear(); }).catch(function () {});
  }

  window.__relayXmltvSources = Object.freeze({ addDialog: addDialog, sourceDialog: sourceDialog, cacheBytes: cacheBytes, clearCache: clearCache,
    ready: ready, list: function () { return sources.slice(); }, add: add, remove: remove, refresh: refresh,
    refreshAll: function () { return Promise.all(sources.map(function (s) { return refresh(s.url); })); },
    label: label, describe: describe, isLoading: function (url) { return (states[url] || {}).state === 'loading'; },
    onChange: function (fn) { listeners.push(fn); },
  });
})();
