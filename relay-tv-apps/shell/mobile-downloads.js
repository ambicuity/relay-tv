// Offline downloads on phones (Android and iOS apps). The native RelayDownloads plugin moves the
// bytes to storage; this module keeps the queue (one download at a time over the provider's single
// connection, paused while the player streams something else), persists it, and drives the mobile
// design's Downloads screen, detail-page button and Settings rows. The desktop app has its own
// implementation (desktop/downloads.cjs + shell/downloads.js).
// Network policy (shell/network-policy.js): "Download over Wi-Fi only" (default on) and "Data saver"
// hold downloads on cellular ("Waiting for Wi-Fi") and resume them on Wi-Fi, via @capacitor/network.
// Quota (shell/download-quota.js): each download belongs to the profile that started it; a profile
// with a download limit cannot start new downloads once its files (real sizes, from the native file
// system) reach it.
(function () {
  'use strict';
  var C = window.Capacitor;
  var native = !!(C && C.isNativePlatform && C.isNativePlatform() && C.isPluginAvailable && C.isPluginAvailable('RelayDownloads'));
  var STORE = 'relay.mobile.downloads.v1';
  var MAX_ATTEMPTS = 4, RETRY_MS = [3000, 10000, 30000];
  var plugin = native ? C.registerPlugin('RelayDownloads') : null;
  var android = native && C.getPlatform && C.getPlatform() === 'android';
  var state = { folder: null, items: [] }, active = null, yielded = false, root = null, info = { defaultLabel: '', free: -1 };
  var playUrls = Object.create(null);
  var L = function () { return window.__relayLive; };
  var TD = function () { return window.__relayTitleDetails; };
  var NP = function () { return window.RelayNetworkPolicy; };
  var DQ = function () { return window.RelayDownloadQuota; };
  var NET_STORE = 'relay.mobile.network.v1', QUOTA_STORE = 'relay.mobile.downloads.quota.v1';
  var netPrefs = { wifiOnly: true, dataSaver: false }, netStatus = null, netPending = false, quotas = {};

  // ---- persistence (no credentials: stream URLs are made when a download starts) -------------------
  function load() {
    try {
      var saved = JSON.parse(localStorage.getItem(STORE) || 'null');
      if (saved && Array.isArray(saved.items)) state = { folder: saved.folder || null, items: saved.items.map(function (x) { return Object.assign({}, x, { state: x.state === 'downloading' ? 'queued' : x.state, speed: 0 }); }) };
    } catch (e) { /* a damaged list starts empty */ }
  }
  function loadPolicy() {
    try { if (NP()) netPrefs = NP().readPrefs(localStorage.getItem(NET_STORE)); } catch (e) { /* defaults */ }
    try { if (DQ()) quotas = DQ().readQuotas(localStorage.getItem(QUOTA_STORE)); } catch (e) { /* unlimited */ }
  }
  function savePolicy() { try { localStorage.setItem(NET_STORE, JSON.stringify(netPrefs)); localStorage.setItem(QUOTA_STORE, JSON.stringify(quotas)); } catch (e) { /* in memory only */ } }
  function blocked() { var d = NP() ? NP().downloadDecision(netPrefs, netStatus) : { allowed: true }; return d.allowed ? null : d; }
  function profile() { var P = window.__relayProfiles; try { return P ? P.active() : null; } catch (e) { return null; } }
  function quotaCheck() {
    var q = DQ(), p = profile();
    if (!q) return { allowed: true, message: '' };
    var id = p ? p.id : q.DEFAULT_PROFILE;
    return q.check({ items: state.items, profileId: id, quota: q.quotaFor(quotas, id), profileName: p ? p.name : '' });
  }
  function save() { try { localStorage.setItem(STORE, JSON.stringify({ folder: state.folder, items: state.items.map(function (x) { var c = Object.assign({}, x); delete c.speed; return c; }) })); } catch (e) { /* storage full: the list stays in memory */ } }
  function render() { if (root) root.setState({}); }
  function update(id, patch) { state = Object.assign({}, state, { items: state.items.map(function (x) { return x.id === id ? Object.assign({}, x, patch) : x; }) }); save(); render(); return find(id); }
  function find(id) { return state.items.find(function (x) { return x.id === id; }); }
  function keyOf(kind, sid) { return (kind === 'episode' ? 'episode:' : 'movie:') + Number(sid); }

  // ---- the single worker ---------------------------------------------------------------------------
  function pump() {
    if (!native || active || yielded || netPending || blocked()) return;
    var now = Date.now();
    var next = state.items.find(function (x) { return x.state === 'queued' && !(x.notBefore > now); });
    if (next) { run(next.id); return; }
    var later = state.items.filter(function (x) { return x.state === 'queued' && x.notBefore > now; }).map(function (x) { return x.notBefore; });
    if (later.length) setTimeout(pump, Math.min.apply(null, later) - now + 10);
  }
  function run(id) {
    var item = find(id); if (!item || !window.relayShell) return;
    active = id;
    update(id, { state: 'downloading', error: '' });
    Promise.resolve().then(function () {
      if (item.location) return item.location;
      var dest = { name: fileName(item), subdir: item.kind === 'episode' ? item.series : '', mime: item.ext === 'mkv' ? 'video/x-matroska' : 'video/mp4' };
      if (state.folder && state.folder.tree) dest.tree = state.folder.tree;
      return plugin.prepare({ dest: dest }).then(function (r) { update(id, { location: r.location, folderLabel: folderLabel() }); return r.location; });
    }).then(function (location) {
      var url = window.relayShell.streamUrl(item.kind === 'episode' ? 'series' : 'movie', item.sid, item.ext);
      if (!url) throw Object.assign(new Error('Connect your playlist to download.'), { permanent: true });
      return plugin.start({ id: id, url: url, location: location, headers: { 'User-Agent': (window.__relayUserAgent && window.__relayUserAgent()) || 'RelayTV/2.0' } });
    }).catch(function (err) { failed(id, err && err.message || 'The download could not start.', err && err.permanent); });
  }
  function failed(id, message, permanent) {
    if (active === id) active = null;
    var item = find(id); if (!item) return pump();
    var attempts = (item.attempts || 0) + 1;
    if (permanent || attempts >= MAX_ATTEMPTS) update(id, { state: 'failed', error: message, attempts: attempts, speed: 0 });
    else update(id, { state: 'queued', error: message, attempts: attempts, speed: 0, notBefore: Date.now() + RETRY_MS[Math.min(attempts - 1, RETRY_MS.length - 1)] });
    pump();
  }
  if (native) {
    plugin.addListener('downloadProgress', function (e) { if (find(e.id)) update(e.id, { received: e.received, size: e.total > 0 ? e.total : (find(e.id).size || 0), speed: e.speed || 0, attempts: 0 }); });
    plugin.addListener('downloadDone', function (e) {
      if (active === e.id) active = null;
      if (find(e.id)) { update(e.id, { state: 'done', location: e.location, size: e.size, received: e.size, speed: 0, error: '' }); preparePlayUrl(find(e.id)); }
      pump();
    });
    plugin.addListener('downloadError', function (e) { failed(e.id, e.message, e.permanent); });
  }
  function fileName(item) {
    var ext = /^[a-z0-9]{1,8}$/i.test(item.ext || '') ? item.ext.toLowerCase() : 'mp4';
    if (item.kind === 'episode') return 'S' + pad(item.season) + 'E' + pad(item.episode) + (item.episodeTitle ? ' - ' + item.episodeTitle : '') + '.' + ext;
    return item.title + (item.year ? ' (' + item.year + ')' : '') + '.' + ext;
  }
  function pad(n) { return String(Math.max(0, Number(n) || 0)).padStart(2, '0'); }

  // Playback of something not downloaded takes the one connection; downloads wait for it to close.
  function watchPlayer() {
    setInterval(function () {
      if (!root) return;
      var p = root.state.player;
      var streaming = !!p && !(p.kind && p.sid && offlineItem(p));
      if (streaming && !yielded) {
        yielded = true;
        if (active) { var id = active; active = null; plugin.cancel({ id: id }).catch(function () {}); update(id, { state: 'queued', speed: 0 }); }
        render();
      } else if (!streaming && yielded) { yielded = false; render(); pump(); }
    }, 1000);
  }

  // ---- network: Wi-Fi only / Data saver ------------------------------------------------------------
  function holdForNetwork() {
    if (!active || !blocked()) return;
    var id = active; active = null;
    plugin.cancel({ id: id }).catch(function () {});
    update(id, { state: 'queued', speed: 0 });
  }
  function networkChanged(status) {
    netStatus = status || null; netPending = false;
    publishDataSaver();
    if (blocked()) holdForNetwork(); else pump();
    render();
  }
  function watchNetwork() {
    if (!C.isPluginAvailable('Network')) return;
    var net = C.registerPlugin('Network');
    if (!net || typeof net.getStatus !== 'function') return;
    // Nothing starts until the first status is known, so a launch on mobile data never begins a download.
    netPending = true;
    if (typeof net.addListener === 'function') net.addListener('networkStatusChange', networkChanged);
    net.getStatus().then(networkChanged).catch(function () { netPending = false; pump(); /* unknown: downloads are not held */ });
  }
  // Data saver flag for the player: the WebView picks HLS variants itself, so this is advisory only.
  function publishDataSaver() {
    var hints = NP() ? NP().playbackHints(netPrefs, netStatus) : { lowBitrate: false, dataSaver: netPrefs.dataSaver, metered: false };
    window.__relayDataSaver = Object.freeze({ enabled: hints.dataSaver, metered: hints.metered, lowBitrate: hints.lowBitrate });
  }
  function setNetPref(key, value) {
    if (!NP()) return;
    netPrefs = NP().withPref(netPrefs, key, value); savePolicy(); publishDataSaver();
    if (blocked()) holdForNetwork(); else pump();
    render();
  }
  // Real sizes of finished files (the native file system), so quota accounting matches the disk.
  function refreshSizes() {
    state.items.filter(function (x) { return x.state === 'done' && x.location; }).forEach(function (item) {
      plugin.stat({ location: item.location }).then(function (r) { if (r && r.size > 0 && r.size !== item.size && find(item.id)) update(item.id, { size: r.size }); }).catch(function () {});
    });
  }

  // ---- offline playback ----------------------------------------------------------------------------
  function offlineItem(p) {
    var kind = String(p.kind || '').toLowerCase() === 'episode' ? 'episode' : 'movie';
    var item = find(keyOf(kind, p.sid));
    return item && item.state === 'done' ? item : null;
  }
  /** A title may hold # or %, which end or garble an address. */
  function addressPath(path) { return String(path).split('/').map(encodeURIComponent).join('/'); }
  function preparePlayUrl(item) {
    if (!item || item.state !== 'done' || !item.location) return;
    plugin.playUrl({ location: item.location, name: fileName(item) }).then(function (r) {
      playUrls[item.id] = r.url || (r.path && C.convertFileSrc ? C.convertFileSrc(addressPath(r.path)) : '');
    }).catch(function () {
      // Never delete anything here: only forget the entry when the file is really gone (deleted in
      // Files or by a cleaner). Any other failure keeps it, and the next start tries again.
      plugin.stat({ location: item.location }).then(function (r) { if (r && r.size < 0) forget(item.id); }).catch(function () {});
    });
  }
  window.__relayOfflineUrl = function (p) { if (!native || !p || p.live) return null; var item = offlineItem(p); return item ? playUrls[item.id] || null : null; };

  // ---- actions -------------------------------------------------------------------------------------
  function add(spec) {
    var id = keyOf(spec.kind, spec.sid);
    if (find(id)) return false;
    var p = profile();
    state = Object.assign({}, state, { items: state.items.concat([Object.assign({ id: id, state: 'queued', received: 0, size: 0, addedAt: Date.now(), profile: p ? p.id : 'p1' }, spec)]) });
    save(); render(); pump();
    return true;
  }
  function pause(id) { if (active === id) { active = null; plugin.cancel({ id: id }).catch(function () {}); } update(id, { state: 'paused', speed: 0 }); pump(); }
  function resume(id) { update(id, { state: 'queued', error: '', attempts: 0, notBefore: 0 }); pump(); }
  function forget(id) { state = Object.assign({}, state, { items: state.items.filter(function (x) { return x.id !== id; }) }); delete playUrls[id]; save(); render(); }
  function remove(id, silently) {
    var item = find(id); if (!item) return;
    if (active === id) { active = null; plugin.cancel({ id: id }).catch(function () {}); }
    state = Object.assign({}, state, { items: state.items.filter(function (x) { return x.id !== id; }) });
    delete playUrls[id];
    save(); render();
    if (item.location) plugin.remove({ location: item.location }).catch(function () { if (!silently && root) root.toastMsg('The file could not be deleted'); });
    pump();
  }
  // The saved list never holds a server's token (shell/media-server.js).
  function savedArt(url) { return window.RelayMediaServer ? window.RelayMediaServer.storedArt(url) : url || ''; }
  function movieSpec(entry) { return { kind: 'movie', sid: entry.sid, ext: entry.ext || 'mp4', title: entry.title, year: entry.year || '', art: savedArt(entry.icon) }; }
  function episodeSpec(series, ep) {
    var name = TD() ? TD().episodeTitle(ep) : ep.title;
    return { kind: 'episode', sid: ep.id, ext: ep.ext || 'mp4', seriesId: series.sid, series: series.title, title: series.title, season: ep.season, episode: ep.number, episodeTitle: name, sub: 'S' + ep.season + ', E' + ep.number + ' · ' + name, art: savedArt((window.__relayTitleDetails ? window.__relayTitleDetails.stillUrl(ep.image) : ep.image) || series.icon) };
  }
  function downloadDetail(c, detail) {
    var quota = quotaCheck();
    if (!quota.allowed) return c.confirm('Download limit reached', quota.message, 'OK', function () {});
    if (String(detail.kind).toUpperCase() !== 'SERIES') {
      var added = add(movieSpec(detail));
      return c.toastMsg(added ? 'Downloading “' + detail.title + '”' : 'Already in Downloads');
    }
    window.relayShell.series.get(detail.sid).then(function (data) {
      var season = data.seasons[Math.min(c.state.season || 0, data.seasons.length - 1)] || data.seasons[0];
      var eps = season ? season.episodes.filter(function (ep) { return !(TD() && TD().isUpcoming(ep)); }) : [];
      if (!eps.length) return c.confirm('Nothing to download', 'This season has no released episodes yet.', 'OK', function () {});
      c.confirm('Download ' + (season.name || 'this season') + '?', eps.length + (eps.length === 1 ? ' episode' : ' episodes') + ' of “' + detail.title + '” download one after another to ' + folderLabel() + '.', 'Download', function () {
        if (!quotaCheck().allowed) return c.confirm('Download limit reached', quotaCheck().message, 'OK', function () {});
        var n = eps.filter(function (ep) { return add(episodeSpec(detail, ep)); }).length;
        c.toastMsg(n ? 'Downloading ' + n + ' episodes' : 'Already in Downloads');
      });
    }).catch(function () { c.confirm('Episodes unavailable', 'The episode list could not be loaded. Try again.', 'OK', function () {}); });
  }
  function folderLabel() { return state.folder && state.folder.label ? state.folder.label : info.defaultLabel || 'Relay TV'; }
  function chooseFolder(c) {
    if (!android) return c.confirm('Download location', 'Downloads are saved in ' + folderLabel() + '.', 'OK', function () {});
    plugin.pickFolder().then(function (r) {
      if (!r || !r.tree) return;
      state = Object.assign({}, state, { folder: { tree: r.tree, label: r.label } }); save(); render();
      c.toastMsg('New downloads go to ' + r.label);
    }).catch(function (err) { c.confirm('Folder not available', err && err.message || 'Choose another folder.', 'OK', function () {}); });
  }
  function useDefaultFolder(c) { state = Object.assign({}, state, { folder: null }); save(); render(); c.toastMsg('New downloads go to ' + info.defaultLabel); }

  // ---- design values -------------------------------------------------------------------------------
  function gb(bytes) { var g = (Number(bytes) || 0) / 1073741824; return g >= 10 ? g.toFixed(0) + ' GB' : g >= 1 ? g.toFixed(1) + ' GB' : Math.max(0, Math.round((Number(bytes) || 0) / 1048576)) + ' MB'; }
  function rate(bytes) { var m = (Number(bytes) || 0) / 1048576; return (m >= 10 ? m.toFixed(0) : m.toFixed(1)) + ' MB/s'; }
  function pct(item) { return item.size ? Math.min(100, Math.floor(item.received / item.size * 100)) : 0; }
  function meta(item) {
    var size = item.size ? gb(item.size) : '';
    if (item.state === 'done') return [(size ? size + ' · ' : '') + 'Ready to watch offline', '#34c759'];
    if (item.state === 'failed') return ['Failed · ' + item.error, '#ff3b30'];
    if (item.state === 'paused') return ['Paused · ' + pct(item) + '%' + (size ? ' of ' + size : ''), '#8e8e93'];
    var held = (item.state === 'queued' || item.state === 'downloading') && blocked();
    if (held) return [held.label + (item.received ? ' · ' + pct(item) + '%' : ''), '#ff9500'];
    if (item.state === 'queued' && yielded) return ['Waiting · resumes after playback', '#ff9500'];
    if (item.state === 'queued') return [item.error ? 'Retrying · ' + item.error : 'Queued', '#8e8e93'];
    var eta = item.speed && item.size ? Math.round((item.size - item.received) / item.speed / 60) : 0;
    return ['Downloading · ' + pct(item) + '%' + (size ? ' of ' + size : '') + (item.speed ? ' · ' + rate(item.speed) + (eta ? ' · ' + eta + ' min left' : '') : ''), '#8e8e93'];
  }
  function screenValues(c, values) {
    var I = function (n) { return new URL('vendor/lucide/icons/' + n + '.svg', document.baseURI).href; };
    var used = state.items.reduce(function (n, x) { return n + (x.state === 'done' ? x.size : x.received || 0); }, 0);
    values.dlEmpty = !state.items.length;
    // Finished files stay where they were saved when the folder changes, so name a place only when all share it.
    // Items not started yet will use the current folder; older saved items without a label count as elsewhere.
    var shared = state.items.every(function (x) { return x.location ? x.folderLabel === folderLabel() : true; });
    values.dlUsed = gb(used) + (shared ? ' in ' + folderLabel() : ' used by downloads');
    values.dlFree = info.free > 0 ? gb(info.free) + ' free' : '';
    values.dlPct = info.free > 0 ? Math.min(100, used / (used + info.free) * 100).toFixed(1) + '%' : '0%';
    values.dlRows = state.items.map(function (item, i) {
      var m = meta(item), done = item.state === 'done', running = item.state === 'downloading' || item.state === 'queued';
      var art = TD() && TD().cssUrl(window.RelayMediaServer ? window.RelayMediaServer.shownArt(item.art) : item.art);
      return { title: item.kind === 'episode' ? item.title + ' · ' + item.sub : item.title, meta: m[0], metaFg: m[1], active: !done, pct: pct(item) + '%', border: i ? '.5px solid #e5e5ea' : 'none',
        bg: art ? art + ' center/cover no-repeat, #d1d1d6' : '#d1d1d6',
        icon: I(done ? 'play' : item.state === 'failed' ? 'rotate-cw' : running ? 'pause' : 'download'),
        play: function () { done ? play(c, item) : c.toastMsg('Still downloading'); },
        primary: function () { if (done) return play(c, item); running ? pause(item.id) : resume(item.id); },
        remove: function () { c.confirm('Remove download?', '“' + (item.kind === 'episode' ? item.title + ' · ' + item.sub : item.title) + '” will be deleted from this device.', 'Remove', function () { remove(item.id); }, true); } };
    });
    var detail = c.state.detail;
    if (detail && L()) {
      var it = String(detail.kind).toUpperCase() === 'SERIES' ? null : find(keyOf('movie', detail.sid));
      values.dlDetail = function () { if (it && it.state === 'done') return play(c, it); if (it) return c.setState({ screen: 'downloads', detail: null }); downloadDetail(c, detail); };
      values.dlDetailIcon = I(it && it.state === 'done' ? 'circle-check' : it ? 'arrow-down-to-line' : 'download');
    }
    return values;
  }
  function play(c, item) {
    c.setState({ player: item.kind === 'episode'
      ? { live: false, kind: 'episode', sid: item.sid, ext: item.ext, seriesId: item.seriesId, title: item.title, sub: item.sub + ' · Downloaded' }
      : { live: false, kind: 'movie', sid: item.sid, ext: item.ext, title: item.title, sub: 'Downloaded' }, paused: false, vodPct: 0, streamErr: false });
  }
  // Settings ▸ (main list): where downloads go.
  function settingsGroup(row) {
    var R = window.RelaySettingRows;
    var rows = [row('Download location', 'folder-down', { value: android ? folderLabel() : 'Files app', isLink: true, click: function () { chooseFolder(root); } })];
    if (state.folder) rows.push(row('Use app storage', 'rotate-ccw', { value: info.defaultLabel, isLink: true, click: function () { useDefaultFolder(root); } }));
    rows.push(row('Storage', 'hard-drive', { value: info.free > 0 ? gb(info.free) + ' free' : '' }));
    var footer = 'Downloads use your provider’s one connection: they pause while you stream something else and continue afterwards.' + (android ? '' : ' Files appear in the Files app under Relay TV.');
    if (NP()) {
      rows.push(row('Download over Wi-Fi only', 'wifi', R.toggle(netPrefs.wifiOnly, function (on) { setNetPref('wifiOnly', on); })));
      rows.push(row('Data saver', 'gauge', R.toggle(netPrefs.dataSaver, function (on) { setNetPref('dataSaver', on); })));
      footer += ' On mobile data, downloads wait for Wi-Fi while “Wi-Fi only” or Data saver is on.';
    }
    var q = DQ(), p = profile();
    if (q) {
      var pid = p ? p.id : q.DEFAULT_PROFILE, limit = q.quotaFor(quotas, pid), used = q.usageByProfile(state.items)[pid] || 0;
      rows.push(row('Download limit' + (p ? ' · ' + p.name : ''), 'hard-drive-download', { value: q.formatBytes(used) + ' of ' + q.quotaLabel(limit), isLink: true, click: function () {
        R.choose('Download limit', q.CHOICES.map(function (n) { return { label: q.quotaLabel(n), value: n }; }), limit, function (n) { quotas = q.withQuota(quotas, pid, n); savePolicy(); render(); });
      } }));
      footer += ' The download limit applies to the current profile’s downloads.';
    }
    return { title: 'Downloads', footer: footer, rows: rows };
  }

  function refreshInfo() { if (!native) return; plugin.info({ tree: state.folder && state.folder.tree || '' }).then(function (r) { info = r; render(); }).catch(function () {}); }
  function install(c) {
    if (!native || !c || c.__relayMobileDownloads) return !!c;
    c.__relayMobileDownloads = true; root = c;
    var renderVals = c.renderVals.bind(c);
    c.renderVals = function () { return L() ? screenValues(c, renderVals()) : renderVals(); };
    c.download = function () { if (c.state.detail && L()) downloadDetail(c, c.state.detail); };
    watchPlayer(); refreshInfo(); setInterval(refreshInfo, 30000);
    watchNetwork(); refreshSizes();
    state.items.filter(function (x) { return x.state === 'done'; }).forEach(preparePlayUrl);
    pump();
    return true;
  }
  load(); loadPolicy(); publishDataSaver();
  // Android: live streams play through mpegts.js from the plugin's loopback server (CORS-free, and MSE
  // decodes HEVC where the WebView's own HLS player shows no picture). shell/provider-runtime.js reads this.
  if (android) window.__relayLiveBaseReady = plugin.liveBase().then(function (r) { if (r && r.base) window.__relayLiveProxyBase = r.base; }).catch(function () { /* HLS stays the live path */ });
  /** The movie or episode that is playing (the iPhone's video screen). */
  function addPlaying(c, p, item, series) {
    var quota = quotaCheck(), ep = null;
    if (!quota.allowed) return c.confirm('Download limit reached', quota.message, 'OK', function () {});
    ((series && series.seasons) || []).forEach(function (s) { s.episodes.forEach(function (e) { if (String(e.id) === String(p.sid)) ep = e; }); });
    if (p.kind === 'episode' && !ep) return c.toastMsg('Episodes are still loading');
    c.toastMsg(add(ep ? episodeSpec(item, ep) : movieSpec(item)) ? 'Downloading “' + item.title + '”' : 'Already in Downloads');
  }
  window.__relayMobileDownloads = Object.freeze({ available: native, addPlaying: addPlaying, install: install, settingsGroup: settingsGroup, list: function () { return state; },
    network: function () { return { prefs: netPrefs, status: netStatus, blocked: blocked() }; }, quota: quotaCheck, setNetworkPref: setNetPref });
  if (!native) return;
  var tries = 0;
  var timer = setInterval(function () {
    var c = window.__relayDesign && window.__relayDesign.findRoot(function (x) { return typeof x.settingsGroups === 'function' && typeof x.state.tab === 'string' && x.__relayMobileFeatures; });
    if (install(c) || ++tries > 400) clearInterval(timer);
  }, 50);
})();
