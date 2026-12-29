// TMDB (themoviedb.org) for what IPTV panels leave out: cast photos, character names and the IMDb id
// (SubSource subtitles are found by IMDb id). Uses the provider's tmdb_id when it has one, otherwise a
// title (+ year) search. Needs a TMDB API key: build-time (docs/api_keys.env → config.js) or Player
// Settings. TMDB answers CORS requests, so plain fetch works in every app. Results are cached per title.
(function () {
  'use strict';
  var API = 'https://api.themoviedb.org/3';
  var IMAGE = 'https://image.tmdb.org/t/p/w185';
  var MAX_CAST = 15;
  var TIMEOUT_MS = 12000;
  var cache = Object.create(null); // "movie:<tmdbId|title|year>" -> Promise<details|null>

  function apiKey() {
    if (window.__relayKeys) return window.__relayKeys.get('tmdb'); // Settings key, else the built-in one
    var prefs = window.__relayPlayerPrefs && window.__relayPlayerPrefs.get ? window.__relayPlayerPrefs.get() : null;
    return String(prefs && prefs.tmdbKey || window.__relayConfig && window.__relayConfig.tmdbApiKey || '').trim();
  }
  function get(path, params) {
    var query = Object.keys(params || {}).filter(function (k) { return params[k] !== '' && params[k] != null; })
      .map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(String(params[k])); });
    var url = API + path + '?api_key=' + encodeURIComponent(apiKey()) + (query.length ? '&' + query.join('&') : '');
    var ctl = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, TIMEOUT_MS) : null;
    return fetch(url, ctl ? { signal: ctl.signal } : {}).then(function (r) {
      if (!r.ok) throw new Error('TMDB answered ' + r.status);
      return r.json();
    }).finally(function () { if (timer) clearTimeout(timer); });
  }
  function text(v) { return typeof v === 'string' ? v.trim() : ''; }
  function photo(path) { return /^\/[\w.-]+\.(jpe?g|png|webp)$/i.test(text(path)) ? IMAGE + path : ''; }
  function positiveId(v) { var n = Number(v); return Number.isSafeInteger(n) && n > 0 ? n : 0; }

  function findId(kind, title, year) {
    var params = { query: title, include_adult: 'false' };
    params[kind === 'series' ? 'first_air_date_year' : 'year'] = /^\d{4}$/.test(String(year || '')) ? year : '';
    return get(kind === 'series' ? '/search/tv' : '/search/movie', params).then(function (data) {
      var first = data && Array.isArray(data.results) ? data.results[0] : null;
      return first ? positiveId(first.id) : 0;
    });
  }
  // A YouTube trailer key for the detail screen (provider trailers win; this is the fallback).
  function trailerOf(data) {
    var clips = data && data.videos && Array.isArray(data.videos.results) ? data.videos.results : [];
    var youTube = clips.filter(function (v) { return v && v.site === 'YouTube' && /^[A-Za-z0-9_-]{11}$/.test(v.key || ''); });
    var official = youTube.filter(function (v) { return v.type === 'Trailer' && v.official; });
    var anyTrailer = youTube.filter(function (v) { return v.type === 'Trailer'; });
    var teaser = youTube.filter(function (v) { return v.type === 'Teaser'; });
    var pick = official[0] || anyTrailer[0] || teaser[0];
    return pick ? pick.key : '';
  }
  // TMDB JSON -> { cast: [{name, role, photo}], directors: [{name, photo}], imdbId, trailer }.
  function parse(kind, data) {
    var credits = kind === 'series' ? data.aggregate_credits : data.credits;
    var castList = credits && Array.isArray(credits.cast) ? credits.cast : [];
    var cast = castList.slice(0, MAX_CAST).map(function (p) {
      var role = kind === 'series' ? text(p.roles && p.roles[0] && p.roles[0].character) : text(p.character);
      return { name: text(p.name), role: role || 'Cast', photo: photo(p.profile_path) };
    }).filter(function (p) { return p.name; });
    var crew = kind === 'series' ? (Array.isArray(data.created_by) ? data.created_by : [])
      : (credits && Array.isArray(credits.crew) ? credits.crew.filter(function (p) { return p && p.job === 'Director'; }) : []);
    var directors = crew.slice(0, 3).map(function (p) { return { name: text(p.name), photo: photo(p.profile_path) }; }).filter(function (p) { return p.name; });
    var ids = data.external_ids || {};
    var imdb = text(ids.imdb_id || data.imdb_id);
    return { cast: cast, directors: directors, creatorRole: kind === 'series' ? 'Creator' : 'Director', imdbId: /^tt\d{5,10}$/.test(imdb) ? imdb : '', trailer: trailerOf(data) };
  }
  /** kind 'movie' | 'series'. Resolves null without a key or when TMDB has no match (never rejects). */
  function details(kind, tmdbId, title, year) {
    if (!apiKey()) return Promise.resolve(null);
    var id = positiveId(tmdbId);
    var cacheKey = kind + ':' + (id || String(title || '').toLowerCase() + '|' + (year || ''));
    if (!cache[cacheKey]) {
      cache[cacheKey] = Promise.resolve(id || (title ? findId(kind, title, year) : 0)).then(function (found) {
        if (!found) return null;
        return get((kind === 'series' ? '/tv/' : '/movie/') + found, { append_to_response: (kind === 'series' ? 'aggregate_credits' : 'credits') + ',external_ids,videos' })
          .then(function (data) { return data && typeof data === 'object' ? parse(kind, data) : null; });
      }).catch(function (err) {
        delete cache[cacheKey]; // a network failure is retried next time
        if (typeof console !== 'undefined') console.warn('[relay-tmdb] ' + (err && err.message));
        return null;
      });
    }
    return cache[cacheKey];
  }
  window.__relayTmdb = Object.freeze({ details: details, available: function () { return !!apiKey(); }, parse: parse, request: get });
})();
