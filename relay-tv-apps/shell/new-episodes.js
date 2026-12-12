// New-episode alerts. Series the user follows (watchlisted, or with an episode in Continue
// Watching) are re-checked through the provider (get_series_info) at most every few hours; the
// first check only records which episodes exist, later checks announce episodes that appeared
// since, through the design's own toast. Known episode ids are kept per playlist in localStorage
// (ids only — no credentials, no stream links). Works on every design that has a flash/toast.
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.RelayNewEpisodes = api; api.start(); }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var STORE = 'relay.episodes.v1';
  var RECHECK_MS = 6 * 3600 * 1000;
  var FIRST_RUN_DELAY_MS = 20000;
  var LOOP_MS = 15 * 60 * 1000;
  var MAX_SERIES_PER_RUN = 12;
  var MAX_IDS = 2000;

  /** Episode ids of a parsed series ({ seasons: [{ number, episodes: [{ id, num, title }] }] }). */
  function episodesOf(series) {
    var out = [];
    ((series && series.seasons) || []).forEach(function (s) {
      (s.episodes || []).forEach(function (e) { if (e && e.id) out.push({ id: Number(e.id), season: Number(s.number) || 0, num: Number(e.number !== undefined ? e.number : e.num) || 0, title: String(e.title || '') }); });
    });
    return out;
  }
  /** Episodes in `latest` that were not in the known id list; [] on the first observation. */
  function diff(knownIds, latest) {
    if (!Array.isArray(knownIds)) return [];
    var seen = Object.create(null);
    knownIds.forEach(function (id) { seen[id] = true; });
    return latest.filter(function (e) { return !seen[e.id]; });
  }
  /** Series to check now: followed, never checked or checked longer than RECHECK_MS ago. */
  function dueSeries(followed, state, nowMs) {
    return followed.filter(function (id) { var s = state[id]; return !s || nowMs - (s.checkedAt || 0) >= RECHECK_MS; })
      .sort(function (a, b) { return ((state[a] && state[a].checkedAt) || 0) - ((state[b] && state[b].checkedAt) || 0); })
      .slice(0, MAX_SERIES_PER_RUN);
  }
  function label(seriesTitle, eps) {
    if (eps.length === 1) return 'New episode of ' + seriesTitle + ': S' + eps[0].season + ' · E' + eps[0].num;
    return eps.length + ' new episodes of ' + seriesTitle;
  }

  // ---- app wiring ------------------------------------------------------------------------------
  function library() { var L = window.__relayLive; return L && L.playlist ? String(L.libraryId || L.playlist.host || L.playlist.name || '') : ''; }
  function readAll() { try { var v = JSON.parse(localStorage.getItem(STORE) || '{}'); return v && typeof v === 'object' ? v : {}; } catch (e) { return {}; } }
  function writeAll(all) { try { localStorage.setItem(STORE, JSON.stringify(all)); } catch (e) { /* storage full: re-announce is the worst case */ } }

  function followed(c) {
    var L = window.__relayLive, ids = Object.create(null);
    if (!L) return [];
    var byTitle = Object.create(null);
    (L.series || []).forEach(function (s) { byTitle[s.title] = s.sid; });
    var watch = (c && c.state && c.state.watch) || {};
    Object.keys(watch).forEach(function (t) { if (watch[t] && byTitle[t]) ids[byTitle[t]] = true; });
    var prog = window.__relayProgress ? window.__relayProgress.list() : [];
    prog.forEach(function (e) { if (e && e.kind === 'episode' && e.seriesId) ids[e.seriesId] = true; });
    return Object.keys(ids).map(Number);
  }
  function titleOf(sid) { var L = window.__relayLive; var s = L && (L.series || []).filter(function (x) { return x.sid === sid; })[0]; return s ? s.title : 'a series you follow'; }
  function fetchSeries(id) { var p = window.relayShell && window.relayShell.provider; return p && p.series ? p.series.get(id) : Promise.reject(new Error('Series details are unavailable.')); }
  function announce(msg) {
    var c = window.__relayDesign && window.__relayDesign.findRoot(function (l) { return typeof l.flash === 'function' || typeof l.toastMsg === 'function'; });
    if (!c) return;
    if (typeof c.flash === 'function') c.flash(msg); else c.toastMsg(msg);
  }

  var running = false;
  function run() {
    var lib = library();
    if (running || !lib) return Promise.resolve([]);
    running = true;
    var c = window.__relayDesign && window.__relayDesign.findRoot(function (l) { return l.state && 'watch' in l.state; });
    var all = readAll(), state = all[lib] || {}, found = [];
    var queue = dueSeries(followed(c), state, Date.now());
    function next() {
      if (!queue.length || library() !== lib) return Promise.resolve();
      var id = queue.shift();
      return fetchSeries(id).then(function (series) {
        var latest = episodesOf(series), fresh = diff(state[id] && state[id].ids, latest);
        state = Object.assign({}, state, { [id]: { ids: latest.map(function (e) { return e.id; }).slice(-MAX_IDS), checkedAt: Date.now() } });
        if (fresh.length) found.push({ seriesId: id, title: titleOf(id), episodes: fresh });
      }).catch(function () {
        state = Object.assign({}, state, { [id]: Object.assign({}, state[id], { checkedAt: Date.now() }) });
      }).then(next);
    }
    return next().then(function () {
      var latestAll = readAll();
      writeAll(Object.assign({}, latestAll, { [lib]: state }));
      found.forEach(function (f, i) { setTimeout(function () { announce(label(f.title, f.episodes)); }, i * 2600); });
      return found;
    }).finally(function () { running = false; });
  }

  function start() {
    if (typeof window === 'undefined' || typeof localStorage === 'undefined') return;
    window.__relayNewEpisodes = Object.freeze({ run: run });
    setTimeout(function () { run(); setInterval(run, LOOP_MS); }, FIRST_RUN_DELAY_MS);
  }

  return { start: start, episodesOf: episodesOf, diff: diff, dueSeries: dueSeries, label: label, RECHECK_MS: RECHECK_MS };
});
