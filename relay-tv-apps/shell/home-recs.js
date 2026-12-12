// "Because you watched …" on the desktop design's Home (macOS, Windows, Android TV). The design's
// Home renders `visibleSections`; a section with isRanked + items draws a row of backdrop cards
// (the same template as Top Series / Top Movies), so the recommendation row reuses it as-is.
// Picks come from shell/recommend.js, scored against Continue Watching (shell/progress.js) and
// the watchlist; a children's profile only gets titles its categories allow.
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.RelayHomeRecs = api; api.start(); }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var ROW_SIZE = 12;
  var CACHE_MS = 30000;

  // Watched signals: progress entries (episodes map to their series) + watchlisted titles.
  function watchedFrom(progress, watchlist, library) {
    var seriesById = Object.create(null), byTitle = Object.create(null);
    (library.series || []).forEach(function (s) { seriesById[s.sid] = s; byTitle['series:' + s.title] = s; });
    (library.movies || []).forEach(function (m) { byTitle['movie:' + m.title] = m; });
    var out = [];
    (progress || []).forEach(function (e) {
      if (!e) return;
      var item = e.kind === 'episode' ? seriesById[e.seriesId] : (library.movies || []).filter(function (m) { return m.sid === e.sid; })[0];
      if (item) out.push({ title: item.title, genre: item.genre, kind: item.kind, sid: item.sid, category: item.category, updatedAt: e.updatedAt || 0 });
    });
    Object.keys(watchlist || {}).forEach(function (title) {
      if (!watchlist[title]) return;
      var item = byTitle['series:' + title] || byTitle['movie:' + title];
      if (item) out.push({ title: item.title, genre: item.genre, kind: item.kind, sid: item.sid, category: item.category, updatedAt: 0 });
    });
    return out;
  }

  /** The Home section { label, isRanked, items } or null when there is nothing to recommend. */
  function section(picks, open) {
    if (!picks || !picks.length) return null;
    var because = String(picks[0].reason || '').replace(/^because you (watched|liked)\s+/i, '').trim();
    var items = picks.slice(0, ROW_SIZE).map(function (p, i) {
      return Object.assign({}, p.item, { rank: i + 1, genre: p.item.genre || '', open: open.open(p.item), ctx: open.ctx(p.item) });
    });
    return { label: because ? 'Because You Watched ' + because : 'Recommended for You', isRanked: true, isContinue: false, isDiscover: false, isGuide: false, isChannels: false, items: items, seeAll: open.seeAll, isRecommendations: true };
  }

  // ---- app wiring ------------------------------------------------------------------------------
  function install(c) {
    if (!c || c.__relayHomeRecs) return !!c;
    var Rec = window.RelayRecommendations;
    if (!Rec || typeof Rec.recommend !== 'function') return false;
    c.__relayHomeRecs = true;
    var cache = { key: '', at: 0, section: null };
    function allowed(item) { var P = window.__relayProfiles; return !P || typeof P.allows !== 'function' || P.allows(item); }
    function compute() {
      var L = window.__relayLive, prog = window.__relayProgress;
      if (!L || !L.playlist) return null;
      var progress = prog ? prog.list() : [];
      var key = (L.libraryId || '') + '|' + progress.length + '|' + (progress[0] && progress[0].updatedAt) + '|' + Object.keys(c.state.watch || {}).filter(function (k) { return c.state.watch[k]; }).length;
      if (key === cache.key && Date.now() - cache.at < CACHE_MS) return cache.section;
      var watched = watchedFrom(progress, c.state.watch, L);
      var picks = watched.length ? Rec.recommend(watched, (L.series || []).concat(L.movies || []), { limit: ROW_SIZE, isAllowed: allowed }) : [];
      cache = { key: key, at: Date.now(), section: section(picks, {
        open: function (item) { return function () { c.openTitle(item.title, item.kind, item); }; },
        ctx: function (item) { return c.ctxTitle(item.title, item.kind, item); },
        seeAll: function () { c.nav(picks[0] && picks[0].item.kind === 'movie' ? 'movies' : 'series'); },
      }) };
      return cache.section;
    }
    var render = c.renderVals.bind(c);
    c.renderVals = function () {
      var values = render();
      if (!values.isHome || !Array.isArray(values.visibleSections)) return values;
      var rec;
      try { rec = compute(); } catch (err) { console.warn('[relay-recs] recommendations failed', err && err.message); rec = null; }
      if (!rec) return values;
      var list = values.visibleSections.filter(function (s) { return !s.isRecommendations; });
      var at = list.findIndex(function (s) { return s.isContinue; });
      values.visibleSections = list.slice(0, at + 1).concat([rec], list.slice(at + 1));
      return values;
    };
    if (window.__relayProgress) window.__relayProgress.onChange(function () { cache.key = ''; });
    return true;
  }

  function start() {
    if (typeof window === 'undefined') return;
    var tries = 0;
    var timer = setInterval(function () {
      var c = window.__relayDesign && window.__relayDesign.findRoot(function (l) { return typeof l.guideRow === 'function' && typeof l.openTitle === 'function'; });
      if (install(c) || ++tries > 400) clearInterval(timer);
    }, 50);
  }

  return { start: start, watchedFrom: watchedFrom, section: section };
});
