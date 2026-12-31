// Real catalog/episode actions shared by the generated desktop and mobile layouts.
(function () {
  'use strict';
  var L = function () { return window.__relayLive; };
  var TD = function () { return window.__relayTitleDetails; };
  // Series details are re-read after this long so newly released episodes show up.
  var SERIES_TTL_MS = 10 * 60 * 1000;
  function fresh(entry) { return entry && entry.library === L() && Date.now() - entry.at < SERIES_TTL_MS; }
  function currentDetail(c) { return typeof c.route === 'function' ? c.route().d : c.state.detail; }
  function sameDetail(c, item, library) { var d = currentDetail(c); return L() === library && d && d.sid === item.sid && String(d.kind).toLowerCase() === 'series'; }
  function tr(key, fallback, vars) { var I = window.__relayI18n; return I && typeof I.t === 'function' ? I.t(key, vars, fallback) : fallback; }
  // HDR / Dolby Vision hint for the title page: the provider's stream facts (get_vod_info), else the
  // catalog name ("4K HDR10", "DV"). Shown only when known; SDR titles get no fact.
  function hdrHint(item, info) {
    var H = window.RelayHdr; if (!H) return '';
    return H.fromVodInfo(info || {}) || H.fromTitle(item && item.title);
  }
  function alert(c, message) { c.confirm('Cannot play this title', message, 'OK', function () {}); }
  function loadSeries(c, item, retry) {
    var library = L();
    if (!library || !item || String(item.kind).toLowerCase() !== 'series') return Promise.resolve(null);
    var key = String(item.sid), requests = c._relaySeriesRequests || (c._relaySeriesRequests = Object.create(null));
    if (!retry && fresh(requests[key])) return requests[key].promise;
    var entry = { library: library, at: Date.now() };
    requests[key] = entry;
    c.setState({ seriesState: { id: item.sid, loading: true, data: null, error: '' } });
    entry.promise = Promise.resolve().then(function () {
      if (!window.relayShell || !window.relayShell.series) throw new Error('Series service is unavailable. Reconnect your playlist.');
      return window.relayShell.series.get(item.sid);
    }).then(function (data) {
      if (!data || data.id !== item.sid || !Array.isArray(data.seasons)) throw new Error('The provider returned invalid episode data.');
      if (L() !== library || requests[key] !== entry) return null;
      library.registerSeries(data);
      if (sameDetail(c, item, library)) c.setState({ seriesState: { id: item.sid, loading: false, data: data, error: '' } });
      return data;
    }).catch(function (err) {
      if (L() === library && requests[key] === entry) {
        delete requests[key];
        if (sameDetail(c, item, library)) c.setState({ seriesState: { id: item.sid, loading: false, data: null, error: err && err.message || 'Episodes could not be loaded.' } });
      }
      return null;
    });
    return entry.promise;
  }
  function opened(c, item) {
    c._relayPlayRequest = (c._relayPlayRequest || 0) + 1;
    c.setState({ seriesState: null });
    if (item && String(item.kind).toLowerCase() === 'movie') TD().loadMovie(c, item);
    if (item && String(item.kind).toLowerCase() === 'series') {
      var cached = c._relaySeriesRequests && c._relaySeriesRequests[String(item.sid)];
      if (fresh(cached)) cached.promise.then(function (data) { if (data && sameDetail(c, item, cached.library)) c.setState({ seriesState: { id: item.sid, loading: false, data: data, error: '' } }); });
      else loadSeries(c, item);
    }
  }
  function openMobile(c, item) {
    c.setState({ player: null, detail: Object.assign({}, item, { kind: item.kind.toUpperCase(), h: item.h || 220 }), season: 0 });
    opened(c, item);
  }
  function playEpisode(c, item, episode) {
    if (!L().vodUrl({ kind: 'episode', sid: episode.id, ext: episode.ext, seriesId: item.sid })) return alert(c, 'This episode is unavailable. Reload its series details.');
    c.setState({ player: { live: false, kind: 'episode', sid: episode.id, ext: episode.ext, seriesId: item.sid, title: item.title, sub: 'S' + episode.season + ', E' + episode.number + ' · ' + TD().episodeTitle(episode) }, paused: false, streamErr: false, vodPct: 0 });
  }
  // Autoplay next episode (Settings ▸ Profiles: per profile): when an episode ends, the next released
  // one starts after a short notice, unless the viewer closes the player or starts something else.
  var AUTOPLAY_DELAY_MS = 5000;
  function autoplayEnabled() { var P = window.__relayProfiles; return !P || P.active().autoplayNext; }
  function watchEnded(c) {
    var player = window.__relayPlayer;
    if (c._relayAutoplay || !player || typeof player.on !== 'function') return;
    c._relayAutoplay = true;
    player.on('ended', function () {
      var p = c.state.player;
      if (!p || p.kind !== 'episode' || !p.seriesId || !autoplayEnabled() || !L()) return;
      var item = { sid: p.seriesId, title: p.title, kind: 'series' };
      loadSeries(c, item).then(function (data) {
        var next = data && TD().nextEpisode(data.seasons, p.sid);
        if (!next || c.state.player !== p) return;
        notify(c, 'Up next: S' + next.season + ', E' + next.number + ' · ' + TD().episodeTitle(next));
        setTimeout(function () { if (c.state.player === p) playEpisode(c, item, next); }, AUTOPLAY_DELAY_MS);
      });
    });
  }
  function playSeries(c, item) {
    if (!sameDetail(c, item, L())) {
      if (typeof c.route === 'function') c.openTitle(item.title, 'series', item); else openMobile(c, Object.assign({}, item, { kind: 'series' }));
    }
    var library = L(), ticket = c._relayPlayRequest = (c._relayPlayRequest || 0) + 1;
    return loadSeries(c, Object.assign({}, item, { kind: 'series' })).then(function (data) {
      if (!data || ticket !== c._relayPlayRequest || !sameDetail(c, item, library)) return;
      var season = data.seasons[c.state.season || 0];
      if (!season || !season.episodes.length) return alert(c, 'The provider has no playable episodes in this season.');
      var first = TD().firstPlayable(season);
      if (!first) return c.confirm('Not released yet', 'No episode of ' + (season.name || 'this season') + ' has aired yet. Episodes appear here as soon as your provider releases them.', 'OK', function () {});
      playEpisode(c, item, first);
    });
  }
  function episodeCount(season) { var n = season.episodes ? season.episodes.length : 0; return n ? n + (n === 1 ? ' episode' : ' episodes') : ''; }
  function seriesValues(c, values) {
    var item = currentDetail(c);
    values.seriesStatus = ''; values.seriesRetryVisible = false; values.seriesRetry = function () {};
    if (!item || String(item.kind).toLowerCase() !== 'series') return values;
    var st = c.state.seriesState, valid = st && st.id === item.sid, data = valid && st.data;
    var seasons = data ? data.seasons : [], index = Math.min(Math.max(0, c.state.season || 0), Math.max(0, seasons.length - 1));
    var season = seasons[index];
    values.episodes = TD().episodes(c, item, season, function (ep) { playEpisode(c, item, ep); }, function (ep, date) {
      c.confirm('Coming ' + date, 'Episode ' + ep.number + ' (' + TD().episodeTitle(ep) + ') airs on ' + date + '. It becomes playable here once your provider releases it.', 'OK', function () {});
    }, typeof c.menuAt === 'function' ? function (e, ep, soon) {
      e.stopPropagation();
      var dl = window.__relayDownloads;
      c.menuAt(e.clientX, e.clientY, [{ label: 'Play', disabled: soon, run: function () { playEpisode(c, item, ep); } }].concat(dl ? [{ label: 'Download Episode', disabled: soon, run: function () { dl.addEpisode(item, ep); } }] : []));
    } : null);
    values.seriesStatus = valid && st.error ? st.error : !valid || st.loading ? 'Loading episodes…' : !seasons.length ? 'No episodes are available from this provider.' : !values.episodes.length ? 'This season has no playable episodes.' : '';
    values.seriesRetryVisible = valid && !!st.error;
    values.seriesRetry = function () { loadSeries(c, Object.assign({}, item, { kind: 'series' }), true); };
    values.seasonLabel = season ? season.name || 'Season ' + season.number : 'Seasons';
    // Phones: with several seasons the button opens a list of them (the design only cycled to the next
    // one); with a single season there is nothing to choose, so its name is plain text.
    values.manySeasons = seasons.length > 1; values.oneSeason = !values.manySeasons;
    values.nextSeason = function (e) {
      if (seasons.length < 2) return;
      var dd = window.__relayDropdown, names = seasons.map(function (s) { return s.name || 'Season ' + s.number; });
      var pill = e && e.currentTarget, row = pill && pill.parentNode && pill.parentNode.nextElementSibling;
      if (!dd) return c.setState({ season: (index + 1) % seasons.length });
      dd.open({ style: pill ? 'popover' : 'sheet', anchor: pill, title: 'Seasons', options: names.map(function (n, i) { return { label: n, value: i, detail: episodeCount(seasons[i]) }; }), current: index, noun: 'seasons', onPick: function (i) { c.setState({ season: i }); if (row) row.scrollLeft = 0; } });
    };
    values.seasonPopup = { label: values.seasonLabel, open: function (e) {
      if (!seasons.length) return;
      var names = seasons.map(function (s) { return s.name || 'Season ' + s.number; });
      c.popup(e, names, names[index], function (name) { c.setState({ season: Math.max(0, names.indexOf(name)) }); });
    } };
    values.playDetail = function () { return playSeries(c, Object.assign({}, item, { kind: 'series' })); };
    return values;
  }
  function notify(c, message) { if (typeof c.flash === 'function') c.flash(message); else if (typeof c.toastMsg === 'function') c.toastMsg(message); }
  function refresh(c) {
    notify(c, 'Refreshing playlist…');
    return Promise.resolve().then(function () { return window.relayShell.provider.refresh(); }).then(function (summary) {
      if (window.__relayLibrary && window.__relayLibrary.saveProvider) window.__relayLibrary.saveProvider(summary);
      location.reload();
    }).catch(function (err) { c.confirm('Couldn’t refresh playlist', err && err.message || 'Please try again.', 'OK', function () {}); });
  }
  function forget(c) {
    return Promise.resolve().then(function () { return window.relayShell.provider.forget(); }).then(function () {
      if (window.__relayPlayer) window.__relayPlayer.stop();
      if (window.__relayLibrary) window.__relayLibrary.clear();
      if (window.__relayOnboarding) window.__relayOnboarding.replayOnNextLaunch();
      location.reload();
    }).catch(function (err) { c.confirm('Could not remove playlist', err && err.message || 'Please try again.', 'OK', function () {}); });
  }
  var POSTER_BG = 'repeating-linear-gradient(135deg,#526074 0 9px,#64738a 9px 18px)';
  function poster(c, item) { return Object.assign({}, item, { bg: item.art ? item.art + ' center/cover no-repeat, ' + POSTER_BG : POSTER_BG, open: function () { openMobile(c, item); } }); }
  // Trending rows use wide cards: the title's backdrop when already loaded, else its poster letterboxed.
  function widePoster(c, item) {
    var T = TD(), wide = T.backdropFor(item, null, true) || item.art;
    return Object.assign({}, item, { bg: wide ? T.wideArt(wide, c) : POSTER_BG, slotOp: wide ? 0 : 1, open: function () { openMobile(c, item); } });
  }
  function channel(c, item) { return Object.assign({}, item, c.logo(item), { next: item.next || 'No guide data', nextTime: item.nextTime || '', open: function () { c.playLive(item.i); } }); }
  // Mobile Live TV (merged with the TV Guide): provider categories as chips, the chosen category's
  // channels a page at a time, as a list or as a 4-hour timeline grid of the real listings.
  var GUIDE_PAGE = 60, GRID_PX_PER_MIN = 4, GRID_MIN = 240;
  function mobileGuide(c, values, library) {
    var s = c.state, E = window.__relayEpg;
    var names = library.liveCats.filter(function (n) { return !/acco?unt|information/i.test(n); });
    var sel = names.indexOf(s.gCat) >= 0 ? s.gCat : 'All';
    values.gCats = ['All'].concat(names).map(function (l) { return { label: l, bg: sel === l ? '#1c1c1e' : '#fff', fg: sel === l ? '#fff' : '#1c1c1e', select: function () { c.setState({ gCat: l, guidePage: 0 }); c.resetScroll(); } }; });
    // The iPhone app can hide categories (shell/ios-data.js).
    var all = window.RelayIosData ? window.RelayIosData.channels() : library.channels;
    var list = sel === 'All' ? library.guide(all) : library.catChannels(library.liveCats.indexOf(sel), library.channels);
    var pages = Math.max(1, Math.ceil(list.length / GUIDE_PAGE)), n = Math.max(0, Math.min(pages - 1, s.guidePage || 0));
    var rows = list.slice(n * GUIDE_PAGE, (n + 1) * GUIDE_PAGE).map(function (x) { return channel(c, x); });
    pager(values, 'guide', { page: n, pages: pages }, c, 'guidePage');
    values.guideCount = list.length + (list.length === 1 ? ' channel' : ' channels');
    values.gRows = rows;
    var nowMin = E ? E.nowMinutes() : 0, start = Math.max(0, Math.min(24 * 60 - GRID_MIN, Math.floor(nowMin / 30) * 30 - 30)), end = start + GRID_MIN;
    var fmt = function (m) { return E ? E.fmt(m) : ''; };
    values.gTimes = [0, 1, 2, 3, 4, 5, 6, 7].map(function (k) { return fmt(start + k * 30); });
    values.gNowX = (16 + 68 + (nowMin - start) * GRID_PX_PER_MIN) + 'px';
    values.gridRows = rows.map(function (r) {
      var blocks = (r.ps || []).filter(function (p) { return p.en > start && p.st < end; }).map(function (p) {
        var live = p.st <= nowMin && p.en > nowMin && !p.filler;
        return { title: p.filler ? '' : p.title, time: p.filler ? '' : fmt(p.st), w: ((Math.min(p.en, end) - Math.max(p.st, start)) * GRID_PX_PER_MIN - 4) + 'px', bg: live ? '#e5e5ea' : '#fff', tfg: live ? '#3a3a3c' : '#8e8e93', weight: live ? 700 : 500, open: r.open };
      });
      if (!blocks.length) blocks = [{ title: 'No guide data', time: '', w: (GRID_MIN * GRID_PX_PER_MIN - 4) + 'px', bg: '#fff', tfg: '#8e8e93', weight: 500, open: r.open }];
      return { code: /url\(/.test(r.logoBg || '') ? '' : r.code, logoBg: r.logoBg, logoFg: r.logoFg, open: r.open, blocks: blocks };
    });
  }
  function pager(values, prefix, page, c, stateKey) {
    values[prefix + 'PrevOp'] = page.page > 0 ? 1 : 0.35;
    values[prefix + 'NextOp'] = page.page < page.pages - 1 ? 1 : 0.35;
    values[prefix + 'Paged'] = page.pages > 1;
    values[prefix + 'Page'] = (page.page + 1) + ' / ' + page.pages;
    // A new page starts at its top (the bottom pager would otherwise leave the user at the end of it).
    var go = function (n) { var patch = {}; patch[stateKey] = n; c.setState(patch); if (c.resetScroll) c.resetScroll(); };
    values[prefix + 'Prev'] = function () { if (page.page > 0) go(page.page - 1); };
    values[prefix + 'Next'] = function () { if (page.page < page.pages - 1) go(page.page + 1); };
  }
  // ---- Continue Watching (shell/progress.js) ---------------------------------------------------------
  function timeLeft(e) {
    var left = e.duration ? Math.max(0, e.duration - e.position) : 0;
    if (!left) return '';
    var h = Math.floor(left / 3600), m = Math.max(1, Math.round((left % 3600) / 60));
    return (h ? h + ' hr ' : '') + m + ' min left';
  }
  function resumeEntry(c, e) {
    if (e.kind === 'series') { // a Trakt resume point: open its series at that season
      var item = { sid: e.sid, title: e.title, kind: 'series', icon: e.art };
      if (typeof c.route === 'function') c.openTitle(e.title, 'series', item); else openMobile(c, item);
      return;
    }
    var player = e.kind === 'episode'
      ? { live: false, kind: 'episode', sid: e.sid, ext: e.ext, seriesId: e.seriesId, title: e.title, sub: e.sub }
      : { live: false, kind: 'movie', sid: e.sid, ext: e.ext, title: e.title, sub: 'Movie' };
    c.setState({ player: player, paused: false, vodPct: 0, streamErr: false, zap: false, lastMove: Date.now(), menu: null });
  }
  function continueRows(c) {
    var P = window.__relayProgress;
    if (!P || !L()) return [];
    return P.list().map(function (e) {
      var art = TD() && TD().cssUrl(e.art), left = timeLeft(e);
      var sub = e.kind === 'episode' ? String(e.sub || '').split(' · ').slice(0, 2).join(' · ') + (left ? ' · ' + left : '') : e.kind === 'series' ? e.sub : left || 'Movie';
      return { kind: e.kind, title: e.title, sub: sub, pct: Math.round((e.pct || 0) * 100) + '%', live: false, slot: '', bg: art ? art + ' center 25%/cover no-repeat, ' + (typeof c.route === 'function' ? '#202024' : '#d1d1d6') : typeof c.route === 'function' ? '#26262c' : '#d1d1d6', open: function () { resumeEntry(c, e); },
        ctx: typeof c.menuAt === 'function' ? function (ev) { ev.preventDefault(); c.menuAt(ev.clientX, ev.clientY, [{ label: 'Resume', run: function () { resumeEntry(c, e); } }, { label: 'Remove from Continue Watching', run: function () { if (e.kind !== 'series') P.remove(e.kind, e.sid); c.setState({}); } }]); } : undefined };
    });
  }

  function mobile(c, values) {
    // Inside the apps the design's placeholder "video stream" label and the TV Guide download switch
    // (guide data comes from the provider) never show; Library rows only when they have items.
    if (window.relayShell) { values.videoLabelOp = 0; values.addEpgDisplay = 'none'; }
    if (L()) watchEnded(c);
    values.hasLibCont = Array.isArray(values.libCont) && values.libCont.length > 0;
    var library = L(); if (!library) return values;
    var s = c.state, kind = s.tab === 'series' ? 'series' : 'movie';
    var all = kind === 'series' ? library.series : library.movies;
    var cats = s.tab === 'live' ? library.liveCats : library.browse(kind, 'All', 0).categories;
    var cont = continueRows(c);
    values.cont = cont; values.libCont = s.tab === 'live' ? [] : cont.filter(function (x) { return kind === 'series' ? x.kind !== 'movie' : x.kind === 'movie'; });
    values.hasLibCont = values.libCont.length > 0;
    var hero = library.heroes[s.hero % library.heroes.length];
    values.hero = Object.assign({}, hero, { kind: hero.kind.toUpperCase(), bg: hero.tint, slotOp: 0 });
    if (s.tab === 'home' && !s.detail && !s.player) values.hero = withHeroArt(c, values.hero, function (h, art) { return { bg: h.tint + ',' + art + ' center 20%/cover no-repeat' }; });
    values.hero = heroFacts(library, values.hero, false);
    values.heroInfo = function () { if (hero.kind === 'live') c.playLive(hero.ch); else openMobile(c, hero); };
    values.heroDots = library.heroes.map(function (_, i) { return { bg: i === s.hero ? '#fff' : '#888', go: function () { c.setState({ hero: i }); } }; });
    values.discover = library.discover.map(function (x) { return poster(c, x); });
    values.guide = library.channels.slice(0, 4).map(function (x) { return channel(c, x); });
    values.ranked = [{ label: 'Trending series', items: library.series.slice(0, 8).map(function (x) { return widePoster(c, x); }) }, { label: 'Trending movies', items: library.movies.slice(0, 8).map(function (x) { return widePoster(c, x); }) }];
    values.homeSecs = s.secs.filter(function (x) { return x.on && (x.id !== 'cont' || cont.length); }).map(function (x) { return { label: x.label, isCont: x.id === 'cont', isDisc: x.id === 'disc', isGuide: x.id === 'guide', isRanked: x.id === 'tseries' || x.id === 'tmovies', items: x.id === 'tseries' ? values.ranked[0].items : x.id === 'tmovies' ? values.ranked[1].items : [] }; });
    values.libRows = s.tab === 'live' ? [] : [{ label: 'Recently added', items: all.slice(0, 12).map(function (x) { return poster(c, x); }) }];
    values.cats = cats.map(function (label, i) { return { label: label, i: i, locked: false, open: function () { c.setState({ cat: i, libraryBrowsePage: 0 }); c.resetScroll(); } }; });
    if (s.cat !== null && !s.screen) {
      values.title = cats[s.cat] || 'Category';
      var page;
      if (s.tab === 'live') {
        var list = library.catChannels(s.cat, library.channels), pages = Math.max(1, Math.ceil(list.length / 60)), n = Math.max(0, Math.min(pages - 1, s.libraryBrowsePage || 0));
        page = { items: list.slice(n * 60, (n + 1) * 60), total: list.length, page: n, pages: pages };
        values.catRows = page.items.map(function (x) { return channel(c, x); });
      } else { page = library.browse(kind, cats[s.cat], s.libraryBrowsePage); values.catRows = page.items.map(function (x) { return poster(c, x); }); }
      values.catCount = page.total + (s.tab === 'live' ? ' channels' : ' titles');
      pager(values, 'libraryBrowse', page, c, 'libraryBrowsePage');
    }
    var query = s.q.trim().toLowerCase();
    // The shared adapter calls these desktop-style methods for search actions.
    var search = library.search({ playChannel: function (i) { c.playLive(i); }, ctxChannel: function () {}, openTitle: function (_t, _k, item) { openMobile(c, item); }, ctxTitle: function () {} }, query, s.scope, s.librarySearchPage, library.channels);
    values.results = search.groups.map(function (g) { return { label: g.label, rows: g.rows.map(function (r, i) { return Object.assign({}, r, { border: i ? '.5px solid #e5e5ea' : 'none' }); }) }; });
    values.noResults = !!query && !search.total; values.resultCount = search.total + ' results';
    pager(values, 'librarySearch', search, c, 'librarySearchPage');
    var detail = s.detail;
    if (detail) {
      var mv = TD().view(c, detail);
      values.detail = Object.assign({}, detail, { isSeries: detail.kind === 'SERIES', year: mv.year, genre: mv.genre, rating: mv.rating, length: mv.length, desc: mv.desc, play: 'Play', bg: mv.backdropCss ? 'linear-gradient(180deg,rgba(21,26,38,0) 30%,#151a26 92%),' + mv.backdropCss + ' center/cover no-repeat,#151a26' : 'linear-gradient(170deg,#39455b,#151a26)' });
      values.recs = TD().similar(detail, 8).map(function (x) { return poster(c, x); });
      var mHdr = hdrHint(detail, mv.info);
      values.cast = mv.cast; values.dRatings = mHdr ? mv.facts.concat([{ src: tr('p.info.dynamicRange', 'Dynamic range'), v: mHdr, c: '#ff9f0a' }]) : mv.facts;
      values.playDetail = function () { c.setState({ player: { live: false, title: detail.title, kind: 'movie', sid: detail.sid, ext: detail.ext }, paused: false, vodPct: 0, streamErr: false }); };
      values.sources = [{ name: library.playlist.name, initial: library.playlist.name[0], meta: 'Active provider', color: '#f9a23b', q: '', current: true, border: 'none', play: function () { c.setState({ srcOpen: false }); values.playDetail(); } }];
    }
    if (s.player && !s.player.live) values.player = Object.assign({}, values.player, { kicker: s.player.sub || 'Movie', pct: ((s.vodPct || 0) * 100).toFixed(1) + '%' });
    mobileGuide(c, values, library);
    values.streamErr = !!s.player && (!!s.streamErr || !!s.P.offline);
    values.streamErrMsg = s.P.offline ? 'You’re offline.' : 'The stream could not be played. Try again or choose another title.';
    values.streamRetry = function (e) { if (e) e.stopPropagation(); if (window.__relayPlayer) window.__relayPlayer.retry(); else c.setState({ streamErr: false }); };
    values.syncShown = !!s.P.offline && !s.player;
    return seriesValues(c, values);
  }
  // Desktop detail page: real backdrop, metadata, facts, cast, trailer and recommendations.
  function desktopDetail(c, values, item) {
    var v = TD().view(c, item);
    values.stills = [{ label: '', texture: 0, bg: v.backdropCss ? v.backdropCss + ' center/cover no-repeat,#141416' : 'linear-gradient(135deg,#26262c,#141416)' }];
    values.detail = Object.assign({}, values.detail, { genre: v.genre, rating: v.rating, year: v.year, length: v.length, desc: v.desc, playLabel: 'Play', progressNote: '' });
    values.ratings = v.facts; values.hasRatings = true;
    values.cast = v.cast; values.hasCast = v.cast.length > 0;
    values.videos = v.videos; values.hasVideos = v.videos.length > 0;
    values.similar = TD().similar(item, 12).map(function (x) { return Object.assign({}, x, { open: function () { c.openTitle(x.title, x.kind, x); }, ctx: c.ctxTitle(x.title, x.kind, x) }); });
    values.hasSimilar = values.similar.length > 0;
    var hdr = hdrHint(item, v.info);
    values.facts = [{ k: 'Genre', v: v.genre || '—' }].concat(hdr ? [{ k: tr('p.info.dynamicRange', 'Dynamic range'), v: hdr }] : [], [{ k: 'Playlist', v: L().playlist.name }]);
    values.otherSources = function (e) { c.popup(e, [L().playlist.name], L().playlist.name, function () { values.playDetail(); }); };
  }
  // Hero slides: hide an empty year/rating, and give the live slide what is on now and next plus the
  // channel's logo (the design's live slide has no artwork of its own).
  function heroFacts(library, hero, desktop) {
    if (!hero) return hero;
    var out = Object.assign({}, hero, { yearShow: hero.year ? '' : 'none', ratingShow: /\d/.test(String(hero.rating || '')) ? '' : 'none' });
    if (String(hero.kind).toLowerCase() !== 'live') return out;
    var ch = library.channels.filter(function (x) { return x.i === hero.ch; })[0] || library.channels[0];
    if (!ch) return out;
    var onNow = ch.now && ch.now !== 'Live', hasNext = ch.next && ch.next !== 'No guide data';
    out.year = onNow ? 'Now: ' + ch.now : 'Live now'; out.yearShow = ''; out.ratingShow = 'none';
    out.desc = hasNext ? 'Next' + (ch.nextTime ? ' at ' + ch.nextTime : '') + ': ' + ch.next : out.desc;
    var logo = window.__relayLogos && ch.icon ? window.__relayLogos.art(ch.icon) : '';
    if (logo) {
      var layer = logo + (desktop ? ' right 12% center/auto 34% no-repeat' : ' center 32%/auto 22% no-repeat');
      if (desktop) out.tint = layer + ',' + out.tint; else out.bg = layer + ',' + (out.bg || out.tint);
    }
    return out;
  }
  function withHeroArt(c, hero, patch) {
    var art = hero && hero.sid ? TD().backdropFor(hero, function () { c.setState({}); }) : '';
    return art ? Object.assign({}, hero, patch(hero, art)) : hero;
  }
  // Movies/Series pages hold whole rows: the page size follows the grid's live column count.
  var BROWSE_TARGET = 60, grid = { used: 0, pending: false, root: null };
  function gridColumns() {
    var el = typeof document !== 'undefined' && typeof document.querySelector === 'function' && document.querySelector('[data-relay-grid="browse"]');
    return el ? getComputedStyle(el).gridTemplateColumns.split(' ').filter(Boolean).length : 0;
  }
  function browsePageSize() {
    var n = grid.used = gridColumns() || grid.used || 6;
    return n * Math.max(1, Math.round(BROWSE_TARGET / n));
  }
  function syncGrid(c) {
    grid.root = c;
    if (grid.pending || typeof requestAnimationFrame !== 'function') return;
    grid.pending = true;
    requestAnimationFrame(function () {
      grid.pending = false;
      var n = gridColumns();
      if (n && n !== grid.used) c.setState({});
    });
  }
  if (typeof window.addEventListener === 'function') window.addEventListener('resize', function () { if (grid.root) syncGrid(grid.root); });
  // Demo (no playlist) keeps the design's own sections; the shell's section toggles default to shown.
  function desktop(c, values) {
    ['hasRatings', 'hasCast', 'hasVideos', 'hasSimilar'].forEach(function (k) { if (values[k] === undefined) values[k] = true; });
    if (Array.isArray(values.cast)) values.cast = values.cast.map(function (x) { return x.photo ? x : Object.assign({}, x, { photo: 'photo' }); });
    if (!L()) return values;
    watchEnded(c);
    if (values.browsePosters) syncGrid(c);
    values.continueItems = continueRows(c);
    if (Array.isArray(values.visibleSections)) values.visibleSections = values.visibleSections.filter(function (x) { return !x.isContinue || values.continueItems.length; });
    if (values.isHome && !values.isDetail && !c.state.player) values.hero = withHeroArt(c, values.hero, function (h, art) { return { tint: h.tint + ',' + art + ' center 20%/cover no-repeat', slot: '' }; });
    if (values.hero) values.hero = heroFacts(L(), values.hero, true);
    var item = currentDetail(c);
    if (item) desktopDetail(c, values, item);
    return seriesValues(c, values);
  }
  window.__relayCatalogUI = Object.freeze({ mobile: mobile, forget: forget, refresh: refresh, desktop: desktop, browsePageSize: browsePageSize, opened: opened, openMobile: openMobile, playSeries: playSeries, playEpisode: playEpisode });
})();
