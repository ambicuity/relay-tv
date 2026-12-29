// TMDB extras for the iPhone Home screen: a title's logo, portrait artwork and facts, and this week's
// trending titles matched to the connected playlist. Uses the key and client of shell/tmdb.js; without a
// key, or when TMDB has no match, the playlist's own artwork and order are used.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else { root.RelayIosTmdb = factory(); root.__relayIosTmdb = root.RelayIosTmdb.create(function () { return root.__relayTmdb; }); }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  var IMAGE = 'https://image.tmdb.org/t/p/';
  var TREND_PAGES = 3;
  var RETRY_MS = 5 * 60 * 1000; // after a failed lookup (offline, rate limit, bad key)

  /** Comparable form of a title: no country prefix, year, punctuation or accents. */
  function norm(title) {
    return String(title || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/^\s*[|[(]?\s*(?:[a-z]{2,3}|multi|vod|series)\s*[|\])]\s*/, '')
      .replace(/^multi\s+/, '').replace(/[([]?\b(?:19|20)\d{2}\b[)\]]?/g, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/^(?:the|a|an) /, '').trim();
  }
  /** What to search for: the title without the decorations providers add. */
  function query(title) { return String(title || '').replace(/^\s*\|?\s*(?:[A-Z]{2,3}|MULTI|VOD|SERIES)\s*[|\])]\s*/, '').replace(/^MULTI\s+/, '').split('|').map(function (p) { return p.trim(); }).filter(Boolean)[0] || ''; }
  function plainQuery(title) { return query(title).replace(/[([]\s*(?:19|20)\d{2}\s*[)\]]/g, '').trim(); }
  function yearOf(item) { var m = /\b(19|20)\d{2}\b/.exec(String(item.year || '') + ' ' + String(item.title || '')); return m ? m[0] : ''; }
  function imagePath(p) { return /^\/[\w.-]+\.(jpe?g|png|webp)$/i.test(String(p || '')) ? p : ''; }
  function best(list, language) { return (Array.isArray(list) ? list : []).filter(function (x) { return x && x.iso_639_1 === language && imagePath(x.file_path); })[0]; }
  function parseArt(data) {
    var images = data.images || {}, logo = best(images.logos, 'en') || best(images.logos, null), poster = best(images.posters, null);
    var rating = Number(data.vote_average) || 0;
    return {
      logo: logo ? IMAGE + 'w500' + logo.file_path : '',
      poster: poster ? IMAGE + 'w780' + poster.file_path : imagePath(data.poster_path) ? IMAGE + 'w780' + data.poster_path : '',
      genres: (Array.isArray(data.genres) ? data.genres : []).slice(0, 2).map(function (g) { return String(g.name || ''); }).filter(Boolean).join(', '),
      year: String(data.first_air_date || data.release_date || '').slice(0, 4),
      rating: rating ? String(Math.round(rating * 10) / 10) : '',
    };
  }
  function names(x) { return [x.name, x.title, x.original_name, x.original_title].map(norm).filter(Boolean); }

  function create(client) {
    var arts = Object.create(null), trends = Object.create(null);
    var failedAt = Object.create(null);
    function due(cache, key) { return !(key in cache) && !(Date.now() - failedAt[key] < RETRY_MS); }
    function failed(cache, key, what, e) { delete cache[key]; failedAt[key] = Date.now(); if (typeof console !== 'undefined') console.warn('[relay-ios] ' + what + ' unavailable', e && e.message); }
    function usable() { var T = client(); return T && T.available() ? T : null; }
    function load(item) {
      var T = usable(), tv = item.kind === 'series', wanted = norm(plainQuery(item.title)), params = { query: plainQuery(item.title), include_adult: 'false' };
      if (!T || !wanted) return Promise.resolve(null);
      params[tv ? 'first_air_date_year' : 'year'] = yearOf(item);
      return T.request(tv ? '/search/tv' : '/search/movie', params).then(function (found) {
        // Only an exact title: another show's artwork would be worse than none.
        var hit = (found && Array.isArray(found.results) ? found.results : []).filter(function (r) { return names(r).indexOf(wanted) >= 0; })[0];
        return hit ? T.request((tv ? '/tv/' : '/movie/') + Number(hit.id), { append_to_response: 'images', include_image_language: 'en,null' }).then(parseArt) : null;
      });
    }
    /** The artwork once loaded, else null; `ready` runs when it arrives. */
    function art(item, ready) {
      var key = item.kind + ':' + item.title;
      if (due(arts, key)) {
        arts[key] = null;
        load(item).then(function (a) { if (a) { arts[key] = a; ready(); } }, function (e) { failed(arts, key, 'artwork', e); });
      }
      return arts[key] || null;
    }
    /** This week's trending titles that are in `items`, in TMDB's order ([] until loaded or without a match). */
    function trending(kind, libraryKey, items, ready) {
      var key = kind + ':' + libraryKey;
      if (due(trends, key)) {
        trends[key] = [];
        var T = usable();
        if (T) Promise.all(Array.from({ length: TREND_PAGES }, function (_, i) { return T.request('/trending/' + (kind === 'series' ? 'tv' : 'movie') + '/week', { page: i + 1 }); })).then(function (pages) {
          trends[key] = match(pages.reduce(function (all, p) { return all.concat(p && p.results || []); }, []), items);
          if (trends[key].length) ready();
        }).catch(function (e) { failed(trends, key, 'trending titles', e); });
      }
      return trends[key] || [];
    }
    return Object.freeze({ art: art, trending: trending });
  }
  function match(results, items) {
    var wanted = new Set(), byName = Object.create(null), used = Object.create(null);
    results.forEach(function (r) { names(r).forEach(function (n) { wanted.add(n); }); });
    items.forEach(function (item) { var n = norm(plainQuery(item.title)); if (wanted.has(n) && item.art && !byName[n]) byName[n] = item; });
    return results.map(function (r) { return names(r).map(function (n) { return byName[n]; }).filter(Boolean)[0]; })
      .filter(function (item) { if (!item || used[item.sid]) return false; used[item.sid] = true; return true; });
  }
  return Object.freeze({ create: create, norm: norm, match: match, parseArt: parseArt, plainQuery: plainQuery });
});
