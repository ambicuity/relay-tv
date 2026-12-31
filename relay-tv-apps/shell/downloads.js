// Offline downloads in the desktop app (Electron): the design's Downloads screen, its "Download"
// actions and a Settings group, backed by desktop/downloads.cjs in the main process.
(function () {
  'use strict';
  var shell = window.relayShell;
  if (!shell || shell.kind !== 'electron' || !shell.downloads) return;
  var api = shell.downloads;
  var snap = { folder: '', defaultFolder: '', paused: false, items: [] }, usage = { used: 0, free: null }, root = null;
  var icon = function (name) { return new URL('vendor/lucide/icons/' + name + '.svg', document.baseURI).href; };
  var L = function () { return window.__relayLive; };
  // The OS file manager's own name (Finder on macOS, File Explorer on Windows).
  var REVEAL = shell.platform === 'win32' ? 'Show in File Explorer' : 'Show in Finder';

  function gb(bytes) { var g = (Number(bytes) || 0) / 1024 ** 3; return g >= 10 ? g.toFixed(0) + ' GB' : g >= 1 ? g.toFixed(1) + ' GB' : Math.max(1, Math.round((Number(bytes) || 0) / 1024 ** 2)) + ' MB'; }
  function eta(item) { if (!item.speed || !item.size) return ''; var s = (item.size - item.received) / item.speed; return s < 60 ? 'less than a minute left' : s < 3600 ? Math.round(s / 60) + ' min left' : Math.floor(s / 3600) + ' hr ' + Math.round(s % 3600 / 60) + ' min left'; }
  function prettyFolder(dir) { return String(dir || '').replace(/^\/Users\/[^/]+/, '~'); }
  function render() { if (root) root.setState({}); }
  function refreshUsage() { api.usage().then(function (u) { usage = u; render(); }).catch(function () {}); }
  function apply(next) { if (next && Array.isArray(next.items)) { snap = next; refreshUsage(); render(); } }
  function fail(err) { if (root) root.confirm('Download problem', err && err.message || 'The download could not be changed.', 'OK', function () {}); }
  api.onChange(apply);
  api.list().then(apply).catch(function () {});

  function byId(id) { return snap.items.find(function (x) { return x.id === id; }); }
  function itemFor(kind, sid) { return byId((kind === 'episode' ? 'episode:' : 'movie:') + Number(sid)); }

  // ---- adding -------------------------------------------------------------------------------------
  function addMovie(entry) {
    return api.add({ kind: 'movie', sid: entry.sid, ext: entry.ext, title: entry.title, year: entry.year || '', art: entry.icon || '' }).then(function (r) {
      apply(r.list); root.flash(r.added ? 'Downloading “' + entry.title + '”' : 'Already in Downloads');
    }).catch(fail);
  }
  function episodeSpec(series, ep) {
    var TD = window.__relayTitleDetails, name = TD ? TD.episodeTitle(ep) : ep.title;
    return { kind: 'episode', sid: ep.id, ext: ep.ext, seriesId: series.sid, series: series.title, title: series.title, season: ep.season, episode: ep.number, episodeTitle: name, sub: 'S' + ep.season + ', E' + ep.number + ' · ' + name, art: (window.__relayTitleDetails ? window.__relayTitleDetails.stillUrl(ep.image) : ep.image) || series.icon || '' };
  }
  function addEpisode(series, ep) {
    if (window.__relayTitleDetails && window.__relayTitleDetails.isUpcoming(ep)) return root.flash('This episode has not aired yet');
    return api.add(episodeSpec(series, ep)).then(function (r) { apply(r.list); root.flash(r.added ? 'Downloading ' + episodeSpec(series, ep).sub : 'Already in Downloads'); }).catch(fail);
  }
  // A series: every released episode of the chosen (or first) season, after confirmation.
  function addSeries(entry) {
    shell.series.get(entry.sid).then(function (data) {
      var season = data.seasons[Math.min(root.state.season || 0, data.seasons.length - 1)] || data.seasons[0];
      var TD = window.__relayTitleDetails;
      var eps = season ? season.episodes.filter(function (ep) { return !(TD && TD.isUpcoming(ep)); }) : [];
      if (!eps.length) return root.confirm('Nothing to download', 'This season has no released episodes yet.', 'OK', function () {});
      root.confirm('Download ' + (season.name || 'this season') + '?', eps.length + (eps.length === 1 ? ' episode' : ' episodes') + ' of “' + entry.title + '” will download one after another to ' + prettyFolder(snap.folder) + '.', 'Download', function () {
        eps.reduce(function (p, ep) { return p.then(function () { return api.add(episodeSpec(entry, ep)); }); }, Promise.resolve())
          .then(function () { return api.list(); }).then(function (next) { apply(next); root.flash('Downloading ' + eps.length + ' episodes'); }).catch(fail);
      });
    }).catch(function (err) { fail(new Error('Episodes could not be loaded: ' + (err && err.message || 'try again.'))); });
  }
  function download(title, kind, _sub, entry) {
    var lib = L();
    var item = entry && entry.sid ? entry : lib && lib.findTitle(title, kind === 'series' ? 'series' : 'movie');
    if (!item) return fail(new Error('“' + title + '” could not be found in your playlist.'));
    return String(item.kind || kind).toLowerCase() === 'series' ? addSeries(item) : addMovie(item);
  }

  // ---- playing ------------------------------------------------------------------------------------
  function play(item) {
    if (item.state !== 'done') return root.flash(item.state === 'failed' ? 'Retry the download first' : 'Still downloading');
    root.setState({ player: item.kind === 'episode'
      ? { live: false, kind: 'episode', sid: item.sid, ext: extOf(item), seriesId: item.seriesId, title: item.title, sub: item.sub }
      : { live: false, kind: 'movie', sid: item.sid, ext: extOf(item), title: item.title, sub: 'Downloaded' }, paused: false, streamErr: false, vodPct: 0, lastMove: Date.now(), menu: null });
  }
  function extOf(item) { var m = /\.([a-z0-9]+)$/i.exec(item.file || ''); return m ? m[1].toLowerCase() : 'mp4'; }

  // ---- Downloads screen ---------------------------------------------------------------------------
  function meta(item) {
    var size = item.size ? gb(item.size) : '';
    if (item.state === 'done') return { text: (size ? size + ' · ' : '') + 'Ready to watch offline', fg: '#30d158' };
    if (item.state === 'failed') return { text: 'Failed · ' + item.error, fg: '#ff453a' };
    if (item.state === 'paused') return { text: 'Paused · ' + pct(item) + '%' + (size ? ' of ' + size : ''), fg: '#8a8a92' };
    if (item.waiting) return { text: 'Waiting · resumes when playback stops (one connection)', fg: '#ff9f0a' };
    if (item.state === 'queued') return { text: item.error ? 'Retrying · ' + item.error : 'Queued', fg: '#8a8a92' };
    return { text: 'Downloading · ' + pct(item) + '%' + (size ? ' of ' + size : '') + (item.speed ? ' · ' + gb(item.speed) + '/s · ' + eta(item) : ''), fg: '#8a8a92' };
  }
  function pct(item) { return item.size ? Math.min(100, Math.floor(item.received / item.size * 100)) : 0; }
  function art(url) { return /^(https?|app):\/\//i.test(url || '') ? 'url("' + url.replace(/[()'"\s\\]/g, encodeURIComponent) + '")' : ''; }
  function rows() {
    return snap.items.map(function (item, i) {
      var m = meta(item), done = item.state === 'done', running = item.state === 'downloading' || item.state === 'queued';
      var primary = done ? ['play', 'Play'] : item.state === 'failed' ? ['rotate-cw', 'Retry'] : item.state === 'paused' ? ['download', 'Resume'] : ['pause', 'Pause'];
      var actions = {
        play: function () { play(item); },
        primary: function () { if (done) return play(item); (running ? api.pause(item.id) : api.resume(item.id)).then(apply).catch(fail); },
        remove: function () { root.confirm('Remove “' + item.title + (item.kind === 'episode' ? ' · ' + item.sub : '') + '”?', done ? 'The file is deleted from ' + prettyFolder(snap.folder) + '.' : 'The partial download is deleted.', 'Remove', function () { api.remove(item.id).then(apply).catch(fail); }, true); }
      };
      return { title: item.title, meta: (item.kind === 'episode' ? item.sub + ' · ' : '') + m.text, metaFg: m.fg, active: !done, pct: pct(item) + '%', border: i ? '1px solid rgba(255,255,255,.05)' : 'none', art: art(item.art), slotOp: item.art ? 0 : 1,
        primaryIcon: icon(primary[0]), primaryTip: primary[1], primary: actions.primary, play: actions.play, remove: actions.remove,
        ctx: function (e) { e.preventDefault(); e.stopPropagation(); root.menuAt(e.clientX, e.clientY, [{ label: 'Play', disabled: !done, run: actions.play }, { label: done ? REVEAL : 'Show Download Folder', run: function () { done ? api.reveal(item.file) : api.openFolder(); } }, { sep: 1 }].concat(done ? [] : [{ label: running ? 'Pause' : 'Resume', run: actions.primary }]).concat([{ label: 'Remove Download', run: actions.remove }])); } };
    });
  }
  function screenValues(values) {
    var used = usage.used || 0, free = usage.free;
    values.dlEmpty = !snap.items.length;
    values.dlRows = rows();
    values.dlStorage = gb(used) + ' in ' + prettyFolder(snap.folder) + (free != null ? ' · ' + gb(free) + ' available' : '');
    values.dlStoragePct = free != null && used + free > 0 ? Math.min(100, used / (used + free) * 100).toFixed(1) + '%' : '0%';
    values.dlClearAll = function () {
      if (!snap.items.length) return;
      root.confirm('Remove all downloads?', 'This deletes ' + gb(used) + ' of downloaded files from ' + prettyFolder(snap.folder) + '.', 'Remove All', function () { api.removeAll().then(apply).catch(fail); }, true);
    };
    return values;
  }

  // ---- detail page button --------------------------------------------------------------------------
  function detailValues(values) {
    var d = typeof root.route === 'function' && root.route().d;
    values.canDownload = !!(d && L() && d.sid && /^(movie|series)$/i.test(String(d.kind)));
    if (!values.canDownload) return values;
    var isSeries = /^series$/i.test(String(d.kind)), item = isSeries ? null : itemFor('movie', d.sid);
    values.downloadIcon = icon(item && item.state === 'done' ? 'circle-check' : item ? 'arrow-down-to-line' : 'download');
    values.downloadTip = isSeries ? 'Download Season' : !item ? 'Download' : item.state === 'done' ? 'Downloaded · ' + REVEAL : 'In Downloads · ' + meta(item).text;
    values.downloadFg = item && item.state === 'done' ? '#30d158' : '#ececee';
    values.downloadDetail = function () {
      if (item && item.state === 'done') return api.reveal(item.file);
      if (item) return root.nav('downloads');
      download(d.title, isSeries ? 'series' : 'movie', '', d);
    };
    return values;
  }

  // ---- Settings ▸ General ▸ Downloads ---------------------------------------------------------------
  function settingsGroup(link, info) {
    var rows = [
      link('Download folder', 'folder-down', function () { api.chooseFolder().then(apply).catch(fail); }, 'Where new downloads are saved. Click to choose another folder.', prettyFolder(snap.folder)),
      link(REVEAL, 'folder-open', function () { api.openFolder().catch(fail); })
    ];
    if (snap.defaultFolder && snap.folder !== snap.defaultFolder) rows.push(link('Use default folder', 'rotate-ccw', function () { api.setFolder(snap.defaultFolder).then(apply).catch(fail); }, prettyFolder(snap.defaultFolder)));
    rows.push(info('Storage', gb(usage.used || 0) + ' downloaded' + (usage.free != null ? ' · ' + gb(usage.free) + ' free on this disk' : '')));
    return { title: 'Downloads', footer: 'Downloads use your provider’s one connection: they pause while you stream something else and continue afterwards. Finished files stay where they were saved if you change the folder.', rows: rows };
  }

  function install(r) {
    if (!r || r.__relayDownloads) return !!r;
    r.__relayDownloads = true; root = r;
    var render0 = r.renderVals.bind(r);
    r.download = download;
    r.renderVals = function () { return detailValues(screenValues(render0())); };
    return true;
  }
  window.__relayDownloads = Object.freeze({ download: download, addEpisode: addEpisode, settingsGroup: settingsGroup, list: function () { return snap; }, install: install });
  var tries = 0;
  var timer = setInterval(function () {
    var r = window.__relayDesign && window.__relayDesign.findRoot(function (c) { return typeof c.settingsData === 'function'; });
    if ((r && r.__relayDesktopFeatures && install(r)) || ++tries > 400) clearInterval(timer);
  }, 50);
})();
