// Real metadata for the designs' title detail screens (desktop and mobile). Movie details come
// from the provider's get_vod_info (loaded here); series details arrive with the episode list
// (loaded by catalog-ui). Both are mapped to the detail fields the designs render: backdrop,
// genres, year, runtime, plot, ratings/facts, cast and trailer.
(function () {
  'use strict';
  var L = function () { return window.__relayLive; };
  var TRAILER_URL = 'https://www.youtube.com/watch?v=';
  var TRAILER_THUMB = 'https://img.youtube.com/vi/';
  // Icon per fact label (Lucide, vendored with the build); unknown labels keep the plain chip.
  var FACT_ICONS = { 'Rating': 'star', 'Age rating': 'shield-alert', 'Released': 'calendar', 'First aired': 'calendar', 'Runtime': 'clock', 'Episodes': 'list-video', 'Country': 'globe', 'Video': 'monitor-play', 'Audio': 'audio-lines' };
  function iconMask(name) { return 'url(./vendor/lucide/icons/' + name + '.svg) center/contain no-repeat'; }
  function withIcon(fact) { var name = FACT_ICONS[fact.src]; return name ? Object.assign({}, fact, { icon: name, mask: iconMask(name) }) : fact; }

  // CSS url() value; quotes, parentheses and whitespace are escaped so the value stays one token.
  function cssUrl(u) {
    var s = window.__relayArtUrl ? window.__relayArtUrl(u) : String(u || '').trim();
    if (!/^(https?|app):\/\//i.test(s)) return '';
    return 'url("' + s.replace(/[()'"\s\\]/g, function (ch) { return '%' + ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'); }) + '")';
  }
  function initials(name) {
    var w = String(name || '').split(/\s+/).filter(Boolean);
    return ((w[0] || '')[0] || '').concat(w.length > 1 ? w[w.length - 1][0] : '').toUpperCase() || '—';
  }
  function runtime(min) {
    min = Math.round(Number(min) || 0);
    if (min <= 0) return '';
    var h = Math.floor(min / 60), m = min % 60;
    return h ? h + ' hr' + (m ? ' ' + m + ' min' : '') : m + ' min';
  }
  function clockMinutes(text) {
    var p = String(text || '').split(':').map(Number);
    if (p.length !== 3 || p.some(function (n) { return !Number.isFinite(n); })) return 0;
    return p[0] * 60 + p[1] + p[2] / 60;
  }
  function quality(info) {
    var h = Number(info.height) || 0, w = Number(info.width) || 0;
    if (!h) return '';
    var label = w >= 3200 || h >= 2000 ? '4K' : w >= 1800 || h >= 1000 ? '1080p' : w >= 1200 || h >= 700 ? '720p' : h + 'p';
    return label + (info.videoCodec ? ' · ' + info.videoCodec.toUpperCase() : '');
  }
  function audio(info) {
    var ch = Number(info.channels) || 0;
    var layout = ch === 1 ? 'Mono' : ch === 2 ? 'Stereo' : ch === 6 ? '5.1' : ch === 8 ? '7.1' : ch ? ch + ' ch' : '';
    return [String(info.audioCodec || '').toUpperCase(), layout].filter(Boolean).join(' · ');
  }
  // Provider dates are calendar days ("2023-12-28"); read them as local dates, not UTC midnight.
  function releaseDate(text) {
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(text || '').trim());
    var d = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date(NaN);
    return Number.isFinite(d.getTime()) ? d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '';
  }
  // Provider episode names repeat the series: "Phony [MULTI-SUB] - S01E01 - Pilot" -> "Pilot".
  function episodeTitle(ep) {
    var raw = String(ep.title || '').trim();
    var m = /S\d{1,3}\s*E\d{1,4}\s*(?:[-–:]\s*(.*))?$/i.exec(raw);
    var t = (m ? m[1] || '' : raw).trim();
    return t || 'Episode ' + ep.number;
  }
  function episodeLength(ep) {
    var min = ep.durationSecs ? ep.durationSecs / 60 : clockMinutes(ep.duration);
    return runtime(min);
  }

  function currentDetail(c) { return typeof c.route === 'function' ? c.route().d : c.state.detail; }
  function kindOf(item) { return String(item && item.kind || '').toLowerCase(); }
  function sameMovie(c, item, library) { var d = currentDetail(c); return L() === library && d && d.sid === item.sid && kindOf(d) === 'movie'; }

  // Loads movie details once per title (the runtime caches them); stale answers are dropped.
  function loadMovie(c, item, retry) {
    var library = L();
    if (!library || !item || kindOf(item) !== 'movie' || !window.relayShell || !window.relayShell.vod) return;
    var st = c.state.vodState;
    if (!retry && st && st.id === item.sid && (st.loading || st.data)) return;
    var ticket = c._relayVodTicket = (c._relayVodTicket || 0) + 1;
    c.setState({ vodState: { id: item.sid, loading: true, data: null, error: '' } });
    Promise.resolve().then(function () { return window.relayShell.vod.get(item.sid); }).then(function (data) {
      if (!data || data.id !== item.sid || !data.info) throw new Error('The provider returned invalid movie details.');
      if (ticket === c._relayVodTicket && sameMovie(c, item, library)) c.setState({ vodState: { id: item.sid, loading: false, data: data, error: '' } });
    }).catch(function (err) {
      if (ticket === c._relayVodTicket && sameMovie(c, item, library)) c.setState({ vodState: { id: item.sid, loading: false, data: null, error: err && err.message || 'Movie details could not be loaded.' } });
    });
  }

  // The loaded details for the open title: { loading, error, info, seasons }.
  function detailsOf(c, item) {
    var state = c && c.state || {};
    if (kindOf(item) === 'series') {
      var ss = state.seriesState, okS = ss && ss.id === item.sid;
      return { loading: !okS || !!ss.loading, error: okS ? ss.error : '', info: okS && ss.data ? ss.data.info || {} : null, seasons: okS && ss.data ? ss.data.seasons : null };
    }
    var vs = state.vodState, okV = vs && vs.id === item.sid;
    return { loading: !okV || !!vs.loading, error: okV ? vs.error : '', info: okV && vs.data ? vs.data.info : null, seasons: null };
  }

  // Electron hands https pop-ups to the system browser; browsers and WebViews open a new tab/window.
  function playTrailer(id) { window.open(TRAILER_URL + encodeURIComponent(id), '_blank', 'noopener'); }

  // Cast circle: initials underneath, the photo layer (photoBg) on top once TMDB has one.
  function person(name, role, photoUrl) { return { name: name, role: role, photo: initials(name), photoBg: photoUrl ? cssUrl(photoUrl) + ' center 20%/cover no-repeat' : 'none' }; }
  // TMDB cast (shell/tmdb.js), fetched once per title after the provider's details (for its tmdb_id).
  var tmdbPeople = Object.create(null); // "<kind>:<sid>" -> details | false (none) ; absent while loading
  var tmdbIds = Object.create(null); // "<kind>:<sid>" -> provider tmdb_id (Trakt scrobbles use it)
  function tmdbIdOf(kind, sid) { return tmdbIds[kind + ':' + sid] || 0; }
  function tmdbFor(c, item, info, isSeries, year) {
    var T = window.__relayTmdb, key = (isSeries ? 'series:' : 'movie:') + item.sid;
    if (info.tmdbId) tmdbIds[key] = info.tmdbId;
    if (!T || !T.available()) return null;
    if (key in tmdbPeople) return tmdbPeople[key] || null;
    tmdbPeople[key] = null;
    T.details(isSeries ? 'series' : 'movie', info.tmdbId, String(item.title || '').replace(/\s*\(\d{4}\)\s*$/, ''), year).then(function (people) {
      tmdbPeople[key] = people || false;
      c.setState({});
    });
    return null;
  }

  // Everything the detail screens show, derived from the catalog entry plus loaded details.
  function view(c, item) {
    var d = detailsOf(c, item), info = d.info || {}, isSeries = kindOf(item) === 'series';
    var backdrop = (info.backdrops && info.backdrops[0]) || info.poster || item.icon || '';
    var year = String(info.released || '').slice(0, 4) || item.year || '';
    var seasons = d.seasons || [];
    var length = isSeries ? (seasons.length ? seasons.length + (seasons.length === 1 ? ' season' : ' seasons') : '') : runtime(info.runtimeMin);
    var genre = info.genres && info.genres.length ? info.genres.join(', ') : item.genre || '';
    var rating = info.rating || (item.rating && item.rating !== '—' ? item.rating : '');
    var desc = info.plot || item.desc || (d.loading ? 'Loading details…' : d.error ? d.error : 'No description is available from this provider.');
    var facts = [
      rating && { src: 'Rating', v: '★ ' + rating + ' / 10', c: '#f9a23b' },
      info.age && { src: 'Age rating', v: info.age, c: '#ff453a' },
      releaseDate(info.released) && { src: isSeries ? 'First aired' : 'Released', v: releaseDate(info.released), c: '#0a84ff' },
      !isSeries && runtime(info.runtimeMin) && { src: 'Runtime', v: runtime(info.runtimeMin), c: '#30d158' },
      isSeries && seasons.length && { src: 'Episodes', v: String(seasons.reduce(function (n, s) { return n + s.episodes.length; }, 0)), c: '#30d158' },
      info.country && { src: 'Country', v: info.country, c: '#bf5af2' },
      quality(info) && { src: 'Video', v: quality(info), c: '#64d2ff' },
      audio(info) && { src: 'Audio', v: audio(info), c: '#ffd60a' }
    ].filter(Boolean);
    if (!facts.length) facts = [{ src: 'Rating', v: d.loading ? 'Loading…' : 'Not rated', c: '#6e6e76' }];
    facts = facts.map(withIcon);
    var people = !d.loading && tmdbFor(c, item, info, isSeries, year);
    var cast = people && (people.cast.length || people.directors.length)
      ? people.directors.map(function (p) { return person(p.name, people.creatorRole, p.photo); }).concat(people.cast.map(function (p) { return person(p.name, p.role, p.photo); }))
      : (info.directors || []).map(function (n) { return person(n, 'Director'); }).concat((info.cast || []).map(function (n) { return person(n, 'Cast'); }));
    // The provider's trailer wins; TMDB's is the fallback (shell/tmdb.js trailerOf).
    // tmdbFor resolves one tick later and re-renders, so the row appears then.
    var trailer = info.trailer || (people && people.trailer) || '';
    var videos = trailer ? [{ title: (item.title || 'Title') + ' — Trailer', type: 'YouTube trailer', art: cssUrl(TRAILER_THUMB + trailer + '/hqdefault.jpg'), open: function () { playTrailer(trailer); } }] : [];
    return { backdrop: backdrop, backdropCss: cssUrl(backdrop), genre: genre, year: year, length: length, rating: rating || '—', desc: desc, facts: facts, cast: cast, videos: videos, loading: d.loading, info: info };
  }

  // Titles to recommend: the same provider category first, then the same genre, never the title itself.
  function similar(item, limit) {
    var library = L(); if (!library) return [];
    var pool = kindOf(item) === 'series' ? library.series : library.movies;
    var cat = item.category || item.genre, out = [], seen = Object.create(null);
    seen[item.sid] = true;
    function take(pred) { for (var i = 0; i < pool.length && out.length < limit; i++) { var x = pool[i]; if (!seen[x.sid] && pred(x)) { seen[x.sid] = true; out.push(x); } } }
    take(function (x) { return (x.category || x.genre) === cat && !!x.art; });
    take(function (x) { return x.genre === item.genre && !!x.art; });
    take(function (x) { return !!x.art; });
    return out;
  }

  // A provider calendar day ("2026-10-28") counts as released from the start of that local day.
  function airsAfterToday(text, now) {
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(text || '').trim());
    if (!m) return false;
    var today = new Date(now || Date.now()); today.setHours(0, 0, 0, 0);
    return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime() > today.getTime();
  }
  function isUpcoming(ep, now) { return airsAfterToday(ep && ep.released, now); }
  // Episode artwork shape: providers often send a portrait poster where a 16:9 still belongs. Portrait art
  // is letterboxed over a dimmed fill of itself instead of being cropped to a strip; wide stills fill the card.
  var shapes = Object.create(null); // image url -> 'wide' | 'tall' | 'pending'
  function shapeOf(url, c) {
    if (!url || typeof Image !== 'function') return 'wide';
    if (!shapes[url]) {
      shapes[url] = 'pending';
      var img = new Image();
      img.onload = function () { shapes[url] = img.naturalHeight > img.naturalWidth * 1.05 ? 'tall' : 'wide'; if (shapes[url] === 'tall' && c && c.setState) c.setState({}); };
      img.onerror = function () { shapes[url] = 'wide'; };
      img.src = window.__relayArtUrl ? window.__relayArtUrl(url) : url;
    }
    return shapes[url] === 'tall' ? 'tall' : 'wide';
  }
  // Panels often link TMDB episode stills through a portrait crop size (w600_and_h900_bestv2); the plain
  // width size keeps the still's own 16:9 frame.
  function stillUrl(u) { return String(u || '').replace(/^(https?:\/\/image\.tmdb\.org\/t\/p\/)[a-z0-9_]+\//i, '$1w500/'); }
  var DIM = function (a) { return 'linear-gradient(rgba(20,20,23,' + a + '),rgba(20,20,23,' + a + '))'; };
  function episodeBg(css, raw, dim, c) {
    if (!css) return '';
    var top = dim ? DIM(dim) + ',' : '';
    if (shapeOf(raw, c) === 'tall') return top + css + ' center/contain no-repeat,' + DIM('.72') + ',' + css + ' center/cover no-repeat,#141416';
    return top + css + ' center 30%/cover no-repeat,#141416';
  }
  // Wide (16:9) card artwork from a CSS url(): a backdrop fills the card, a portrait poster is letterboxed.
  function wideArt(css, c) { return episodeBg(css, css ? css.slice(5, -2) : '', '', c); }
  // Episodes without their own still borrow the series backdrop (dimmed for upcoming ones).
  function episodes(c, item, season, play, upcoming, menu) {
    if (!season) return [];
    var info = detailsOf(c, item).info || {};
    var fallbackRaw = (info.backdrops && info.backdrops[0]) || season.cover || info.poster || item.icon, fallback = cssUrl(fallbackRaw);
    return season.episodes.map(function (ep) {
      var still = stillUrl(ep.image), soon = isUpcoming(ep), own = cssUrl(still), art = own || fallback;
      var bg = episodeBg(art, own ? still : fallbackRaw, soon ? '.62' : own ? '' : '.28', c);
      return { n: ep.number, title: episodeTitle(ep), desc: ep.plot, upcoming: soon,
        dur: soon ? 'Airs ' + releaseDate(ep.released) : episodeLength(ep) || (ep.released ? releaseDate(ep.released) : ''),
        pct: '0%', track: 'transparent', bg: bg, art: art ? (soon || !own ? 'linear-gradient(rgba(20,20,23,' + (soon ? '.62' : '.28') + '),rgba(20,20,23,' + (soon ? '.62' : '.28') + ')),' + art : art) : '', slotOp: art ? 0 : 1,
        open: function () { if (soon) upcoming(ep, releaseDate(ep.released)); else play(ep); }, ctx: function (e) { if (e) e.preventDefault(); if (menu && e) menu(e, ep, soon); } };
    });
  }
  // The episode Play should start: the first one already released in the season.
  function firstPlayable(season, now) { return season ? season.episodes.find(function (ep) { return !isUpcoming(ep, now); }) || null : null; }
  // The episode after episodeId (across seasons) that has already been released, for autoplay.
  function nextEpisode(seasons, episodeId, now) {
    var all = [];
    (seasons || []).forEach(function (s) { (s.episodes || []).forEach(function (ep) { all.push(ep); }); });
    var at = all.findIndex(function (ep) { return String(ep.id) === String(episodeId); });
    var next = at >= 0 ? all[at + 1] : null;
    return next && !isUpcoming(next, now) ? next : null;
  }

  // Wide artwork for the Home hero: the title's backdrop (fetched once), else its poster.
  var heroArt = Object.create(null);
  // cachedOnly: answer from the cache without asking the provider (wide cards in long rows).
  function backdropFor(item, onReady, cachedOnly) {
    var kind = kindOf(item), key = kind + ':' + item.sid, shell = window.relayShell;
    if (kind !== 'series' && kind !== 'movie') return '';
    if (heroArt[key] !== undefined || cachedOnly) return heroArt[key] || '';
    var service = shell && (kind === 'series' ? shell.series : shell.vod);
    var poster = cssUrl(item.icon);
    if (!service) return (heroArt[key] = poster);
    heroArt[key] = '';
    Promise.resolve().then(function () { return service.get(item.sid); }).then(function (data) {
      var info = data && data.info || {};
      heroArt[key] = cssUrl(info.backdrops && info.backdrops[0]) || cssUrl(info.poster) || poster;
    }).catch(function () { heroArt[key] = poster; }).then(function () { if (heroArt[key]) onReady(); });
    return '';
  }

  window.__relayTitleDetails = Object.freeze({ FACT_ICONS: FACT_ICONS, tmdbIdOf: tmdbIdOf, isUpcoming: isUpcoming, firstPlayable: firstPlayable, nextEpisode: nextEpisode, backdropFor: backdropFor, loadMovie: loadMovie, view: view, similar: similar, episodes: episodes, cssUrl: cssUrl, stillUrl: stillUrl, wideArt: wideArt, episodeTitle: episodeTitle, runtime: runtime });
})();
