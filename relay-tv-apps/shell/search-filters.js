// Shared catalog search filters: genre, year, rating and kind. The design's search
// (shell/live-data.js) matches substrings over a scope; these pure helpers parse a
// query for filters ("genre:comedy year:2023 rating:7+"), apply them to the same
// searchable entries and sort best-first. No DOM, no storage — fully unit-tested.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RelaySearchFilters = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // year:2023, year:2020-2024, genre:comedy, rating:7+, kind:movie|series|channel
  var TOKEN = /(genre|year|rating|kind)\s*:\s*([^\s]+)/g;

  function parseQuery(query) {
    var text = String(query || '');
    var filters = { genres: [], yearMin: 0, yearMax: 0, ratingMin: 0, kinds: [] };
    var m;
    TOKEN.lastIndex = 0;
    while ((m = TOKEN.exec(text))) {
      var key = m[1], raw = m[2].toLowerCase();
      if (key === 'genre' && filters.genres.indexOf(raw) < 0) filters.genres.push(raw);
      else if (key === 'kind' && ['movie', 'series', 'channel', 'channels', 'movies'].indexOf(raw) >= 0) {
        var kind = raw === 'movies' ? 'movie' : raw === 'channels' ? 'channel' : raw;
        if (filters.kinds.indexOf(kind) < 0) filters.kinds.push(kind);
      } else if (key === 'year') {
        var range = /^(\d{4})(?:-(\d{4}))?$/.exec(raw);
        if (range) {
          filters.yearMin = Number(range[1]);
          filters.yearMax = Number(range[2] || range[1]);
        }
      } else if (key === 'rating') {
        var rating = /^(\d+(?:\.\d+)?)\+?$/.exec(raw);
        if (rating) filters.ratingMin = Number(rating[1]);
      }
    }
    var rest = text.replace(/(genre|year|rating|kind)\s*:\s*[^\s]+/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
    return { text: rest, filters: filters };
  }

  function yearOf(item) {
    if (Number.isFinite(item.year)) return item.year;
    var m = /\((\d{4})\)/.exec(String(item.title || item.name || ''));
    return m ? Number(m[1]) : 0;
  }

  function ratingOf(item) {
    var r = Number(item.rating);
    return Number.isFinite(r) ? r : 0;
  }

  function genresOf(item) {
    var g = item.genre || item.genres || '';
    if (Array.isArray(g)) return g.map(function (x) { return String(x).toLowerCase(); });
    return String(g).split(/[|/,]/).map(function (x) { return x.trim().toLowerCase(); }).filter(Boolean);
  }

  function kindOf(entry) {
    if (entry.kind) return String(entry.kind).toLowerCase();
    return entry.stream ? 'channel' : (entry.item && entry.item.kind === 'series' ? 'series' : 'movie');
  }

  /**
   * Applies parsed filters to live-data style searchable entries
   * ({ label, stream?, item?, text }). Unknown fields never exclude: providers
   * without ratings/genres still match when that filter is unset, and an entry
   * missing a filtered field is excluded only for that filter.
   */
  function applyFilters(entries, parsed) {
    var f = parsed.filters;
    var needGenre = f.genres.length > 0, needYear = f.yearMin > 0, needRating = f.ratingMin > 0, needKind = f.kinds.length > 0;
    if (!needGenre && !needYear && !needRating && !needKind) return entries.slice();
    return entries.filter(function (entry) {
      var item = entry.item || entry.stream || {};
      if (needKind && f.kinds.indexOf(kindOf(entry)) < 0) return false;
      if (needYear) {
        var y = yearOf(item);
        if (!y || y < f.yearMin || y > f.yearMax) return false;
      }
      if (needRating && ratingOf(item) < f.ratingMin) return false;
      if (needGenre) {
        var genres = genresOf(item);
        if (!f.genres.some(function (g) { return genres.some(function (x) { return x.indexOf(g) >= 0; }); })) return false;
      }
      return true;
    });
  }

  /** Best-first: title-start matches, then word-start, then earliest position, then A–Z. */
  function rank(entries, text) {
    if (!text) return entries.slice();
    return entries.map(function (entry) {
      var hay = String(entry.text || '').toLowerCase();
      var pos = hay.indexOf(text);
      var score = pos < 0 ? 3 : pos === 0 ? 0 : /\s/.test(hay[pos - 1] || '') ? 1 : 2;
      return { entry: entry, score: score, pos: pos < 0 ? Infinity : pos };
    }).sort(function (a, b) {
      if (a.score !== b.score) return a.score - b.score;
      if (a.pos !== b.pos) return a.pos - b.pos;
      var ta = String((a.entry.item || a.entry.stream || {}).title || '');
      var tb = String((b.entry.item || b.entry.stream || {}).title || '');
      return ta < tb ? -1 : ta > tb ? 1 : 0;
    }).map(function (x) { return x.entry; });
  }

  /** True when the query carried at least one usable filter token. */
  function hasFilters(parsed) {
    var f = parsed && parsed.filters;
    return !!(f && (f.genres.length || f.kinds.length || f.yearMin || f.ratingMin));
  }

  return { parseQuery: parseQuery, hasFilters: hasFilters, applyFilters: applyFilters, rank: rank, yearOf: yearOf, ratingOf: ratingOf };
});
