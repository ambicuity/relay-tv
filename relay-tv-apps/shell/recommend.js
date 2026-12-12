// "Because you watched" recommendations: the Home row the design never had.
// Continue Watching (shell/progress.js) knows what was watched; the catalog
// (shell/live-data.js) knows every title's genre and category. This pure module
// scores unwatched movies and series against the watched list — same genre,
// same category, same kind, highly rated — and names the watched title behind
// each pick, so the row can read "Because you watched X". Fully unit-tested;
// the row itself needs a design-template slot, which is source of truth.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RelayRecommendations = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var DEFAULT_LIMIT = 10;

  function words(text) {
    return String(text || '').toLowerCase().split(/[^a-z0-9]+/).filter(function (w) { return w.length > 2; });
  }

  // Genre affinity from the watched list: genre -> { weight, title } where title
  // is the most recent watched title carrying that genre (for the reason line).
  function affinity(watched) {
    var map = Object.create(null);
    (watched || []).forEach(function (w) {
      if (!w) return;
      var g = String(w.genre || '').split(/[|/,]/)[0].trim().toLowerCase();
      if (!g) return;
      var at = Number(w.updatedAt) || 0;
      if (!map[g] || at >= map[g].at) map[g] = { weight: (map[g] && map[g].weight || 0) + 1, title: w.title || '', at: at };
    });
    return map;
  }

  function genreOf(item) { return String(item.genre || '').split(/[|/,]/)[0].trim().toLowerCase(); }
  function ratingOf(item) { var r = Number(item.rating); return Number.isFinite(r) ? r : 0; }

  /**
   * Ranked picks: { item, score, reason }. `watched` mirrors progress entries
   * ({ title, genre, kind, updatedAt }); `items` are catalog movies/series.
   * `isAllowed(item)` optionally enforces profiles (e.g. kids categories).
   */
  function recommend(watched, items, options) {
    options = options || {};
    var limit = Math.max(1, Math.min(50, Number(options.limit) || DEFAULT_LIMIT));
    var allow = typeof options.isAllowed === 'function' ? options.isAllowed : null;
    var aff = affinity(watched);
    var seen = Object.create(null);
    (watched || []).forEach(function (w) {
      if (!w) return;
      if (w.sid !== undefined && w.sid !== null) seen[w.kind + ':' + w.sid] = true;
      if (w.title) seen['t:' + String(w.title).toLowerCase().trim()] = true;
    });
    var picks = [];
    (items || []).forEach(function (item) {
      if (!item || (item.kind !== 'movie' && item.kind !== 'series')) return;
      if (seen[item.kind + ':' + item.sid] || seen['t:' + String(item.title || '').toLowerCase().trim()]) return;
      if (allow && !allow(item)) return;
      // Kind or rating alone never qualifies a pick: one of genre, title words
      // or category must connect it to something watched. Kind/rating boost.
      var g = genreOf(item), score = 0, signal = false, reason = '';
      if (g && aff[g]) { score += 3 * aff[g].weight; signal = true; reason = aff[g].title; }
      if (!reason) {
        // Fall back to the watched title sharing the most title words.
        var iw = words(item.title), best = null;
        (watched || []).forEach(function (w) {
          if (!w || !w.title) return;
          var shared = words(w.title).filter(function (x) { return iw.indexOf(x) >= 0; }).length;
          if (shared >= 2 && (!best || shared > best.shared)) best = { shared: shared, title: w.title };
        });
        if (best) { score += 2; signal = true; reason = best.title; }
      }
      if (item.category && (watched || []).some(function (w) { return w && w.category && String(w.category).toLowerCase() === String(item.category).toLowerCase(); })) { score += 2; signal = true; }
      if ((watched || []).some(function (w) { return w && w.kind === item.kind; })) score += 1;
      if (ratingOf(item) >= 7) score += 1;
      if (!signal) return;
      picks.push({ item: item, score: score, reason: reason ? 'Because you watched ' + reason : 'Popular in ' + (item.category || item.genre || 'the library') });
    });
    picks.sort(function (a, b) {
      if (b.score !== a.score) return b.score - a.score;
      var ta = String(a.item.title || ''), tb = String(b.item.title || '');
      return ta < tb ? -1 : ta > tb ? 1 : 0;
    });
    return picks.slice(0, limit);
  }

  return { recommend: recommend, DEFAULT_LIMIT: DEFAULT_LIMIT };
});
