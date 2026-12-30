// The iPhone screens' content: turns the connected library, guide, progress, favourites and TMDB extras
// into the rows, cards and tiles that scripts/ios-templates.mjs draws. No state of its own.
(function () {
  'use strict';
  var F = window.RelayIosFormat;
  var HERO_COUNT = 8, ROW_ITEMS = 12, CATEGORY_ROWS = 6, TREND_ITEMS = 9, GUIDE_ROWS = 6, DISCOVER_POOL = 60, MAX_VERSIONS = 12;
  var memo = Object.create(null); // expensive library passes, by key

  function live() { return window.__relayLive; }
  function store() { return window.__relayIosStore; }
  function libraryKey() { var L = live(); return L ? String(L.libraryId || L.playlist.host || 'default') : ''; }
  function kindKey(item) { return String(item.kind).toLowerCase() === 'series' ? 'series' : 'movies'; }
  function once(key, stamp, make) { var m = memo[key]; if (!m || m.stamp !== stamp) m = memo[key] = { stamp: stamp, value: make() }; return m.value; }
  function byId(list, key) { return once('ids:' + key, libraryKey(), function () { var map = Object.create(null); list.forEach(function (x) { map[x.sid] = x; }); return map; }); }
  function hiddenIn(kind) { return store().hidden(libraryKey(), kind === 'live' ? 'live' : kind === 'series' ? 'series' : 'movies'); }
  function stampOf(kind) { return libraryKey() + ':' + isGrouping() + ':' + hiddenIn(kind).join('|'); }
  function visible(list, kind, categoryOf) {
    var hidden = hiddenIn(kind); if (!hidden.length) return list;
    var set = new Set(hidden); return list.filter(function (x) { return !set.has(categoryOf(x)); });
  }
  function allTitles(kind) { var L = live(); return kind === 'series' ? L.series : L.movies; }
  /** The titles of categories that are not hidden (Settings, Manage content). */
  function titles(kind) {
    return once('titles:' + kind, stampOf(kind), function () {
      var list = visible(allTitles(kind), kind, function (x) { return x.category || x.genre; }); if (!isGrouping()) return list;
      var map = versionsMap(kind); return list.filter(function (x) { return map[F.titleKey(x.title)][0] === x; });
    });
  }
  function option(key) { var O = window.__relayIosPrefs; return !!O && O.get(key); }
  function isGrouping() { return option('groupSimilar'); }
  /** What a title is called on screen (Settings, User interface, Clean up names). */
  function nameOf(item) { return option('cleanNames') ? F.cleanTitle(item.title) : item.title; }
  /** Versions of the same title (languages, qualities), by key; the first with artwork leads. */
  function versionsMap(kind) {
    return once('versions:' + kind, stampOf(kind), function () {
      var map = Object.create(null);
      visible(allTitles(kind), kind, function (x) { return x.category || x.genre; }).forEach(function (x) { var k = F.titleKey(x.title), list = map[k]; if (!list) map[k] = [x]; else if (x.art && !list[0].art) list.unshift(x); else list.push(x); });
      return map;
    });
  }
  function versions(item) { return isGrouping() ? versionsMap(kindKey(item) === 'series' ? 'series' : 'movie')[F.titleKey(item.title)] || [] : []; }
  /** One row of the list per title when similar items are grouped. */
  function grouped(list) { if (!isGrouping()) return list; var seen = Object.create(null); return list.filter(function (x) { var k = F.titleKey(x.title); if (seen[k]) return false; seen[k] = true; return true; }); }
  function channels() { return once('channels', stampOf('live') + ':' + live().channels.length, function () { return visible(live().channels, 'live', function (ch) { return live().liveCats[ch.ci]; }); }); }
  function titleById(kind, sid) { return byId(allTitles(kind), kind)[sid]; }

  // ---- cards ---------------------------------------------------------------------------------------
  function open(c, item) { return function () { window.__relayCatalogUI.openMobile(c, item); }; }
  function poster(c, item, sub) {
    return { title: nameOf(item), sub: sub === undefined ? item.category || item.genre || '' : sub, rating: item.rating, hasRating: /\d/.test(String(item.rating || '')),
      bg: item.art ? item.art + ' center/cover no-repeat,var(--ix-press)' : 'var(--ix-card)', noArt: !item.art, open: window.__relayIosUI.tap(open(c, item)), hold: window.__relayIosUI.hold(function () { return titleMenu(c, item); }) };
  }
  function titleMenu(c, item) {
    var kind = kindKey(item), lib = libraryKey(), on = store().isFavorite(lib, kind, item.sid);
    return { title: item.title, items: [
      { label: 'Open', run: open(c, item) },
      { label: on ? 'Remove from favorites' : 'Add to favorites', run: function () { store().toggleFavorite(lib, kind, item.sid); } },
    ].concat(versions(item).length > 1 ? versions(item).slice(0, MAX_VERSIONS).map(function (x) { return { label: x.title, run: open(c, x) }; }) : []) };
  }
  function channelMenu(c, ch) {
    var lib = libraryKey(), on = store().isFavorite(lib, 'channels', ch.sid);
    return { title: ch.name, items: [
      { label: 'Watch', run: function () { c.playLive(ch.i); } },
      { label: on ? 'Remove from favorites' : 'Add to favorites', run: function () { store().toggleFavorite(lib, 'channels', ch.sid); } },
    ] };
  }
  function nowOn(ch) {
    var minute = window.__relayEpg ? window.__relayEpg.nowMinutes() : 0;
    return (ch.ps || []).filter(function (p) { return !p.filler && !p.noTime && p.title !== 'No guide data' && p.st <= minute && p.en > minute; })[0] || null;
  }
  /** Adds the guide row's fields to a channel. */
  function row(c, ch) {
    var label = F.channelLabel(ch.name), on = nowOn(ch), art = ch.logoArt;
    return Object.assign({}, ch, {
      name: label.name, quality: label.quality, hasQuality: !!label.quality, time: on ? F.clock(on.st) : '', now: on ? on.title : '', hasNow: !!on,
      fill: on ? ch.pct : '0%', rowBg: on ? 'var(--ix-now)' : 'var(--ix-row)', tileBg: art ? ch.logoTint || '#fff' : 'var(--ix-logo)', logo: art ? art + ' center/contain no-repeat' : 'none', noLogo: !art,
      open: window.__relayIosUI.tap(function () { c.playLive(ch.i); }), hold: window.__relayIosUI.hold(function () { return channelMenu(c, ch); }),
    });
  }
  function rows(c, list) { live().guide(list); return list.map(function (ch) { return row(c, ch); }); }

  // ---- channels ------------------------------------------------------------------------------------
  /** Channels by provider id, in the given order (ids no longer in the playlist are skipped). */
  function channelsBySid(ids) {
    var L = live(), indexes = L.restoreFavorites(ids), map = Object.create(null);
    Object.keys(indexes).forEach(function (i) { var ch = L.channels[i]; if (ch) map[ch.sid] = ch; });
    return ids.map(function (id) { return map[id]; }).filter(Boolean);
  }
  function recentChannels() { return channelsBySid(store().recents(libraryKey()).map(function (r) { return r.sid; })); }
  function favoriteChannels() { return channelsBySid(store().favorites(libraryKey(), 'channels')); }

  // ---- continue watching ---------------------------------------------------------------------------
  function badge() { var a = window.__relayIosAccounts && window.__relayIosAccounts.active(); return a ? { badgeBg: a.color, badgeIcon: window.__relayIosUI.icon(a.icon) } : { badgeBg: 'transparent', badgeIcon: '' }; }
  function channelCard(c, ch, at) {
    var r = row(c, ch);
    return Object.assign({ at: at, isLogo: !r.noLogo, isBlank: r.noLogo, blankIcon: window.__relayIosUI.icon('radio-tower'), bg: r.noLogo ? 'var(--ix-card)' : r.tileBg, logo: r.logo, title: r.now || '\u00a0', sub: r.name, hasPct: r.hasNow, pct: r.fill, open: r.open, hold: r.hold }, badge());
  }
  function progressCard(c, entry, card) {
    var bg = card.bg && /url\(/.test(card.bg) ? card.bg : '';
    var hold = window.__relayIosUI.hold(function () { return { title: entry.title, items: [{ label: 'Resume', run: card.open }].concat(entry.kind === 'series' ? [] : [{ label: 'Remove from Continue watching', run: function () { window.__relayProgress.remove(entry.kind, entry.sid); c.setState({}); } }]) }; });
    return Object.assign({ at: entry.updatedAt, isLogo: false, isBlank: !bg, blankIcon: window.__relayIosUI.icon('tv'), logo: 'none', bg: bg || 'var(--ix-card)', title: card.title, sub: card.sub, hasPct: true, pct: card.pct, open: window.__relayIosUI.tap(card.open), hold: hold }, badge());
  }
  function progressCards(c, values, wanted) {
    var list = window.__relayProgress ? window.__relayProgress.list() : []; // values.cont is built from the same list
    return list.map(function (e, i) { return { e: e, card: values.cont[i] }; }).filter(function (x) { return x.card && wanted(x.e); }).map(function (x) { return progressCard(c, x.e, x.card); });
  }
  function recentCards(c) {
    var at = Object.create(null);
    store().recents(libraryKey()).forEach(function (r) { at[r.sid] = r.at; });
    return recentChannels().map(function (ch) { return channelCard(c, ch, at[ch.sid]); });
  }

  // ---- featured ------------------------------------------------------------------------------------
  function trending(c, kind) {
    var list = window.__relayIosTmdb.trending(kind, stampOf(kind), titles(kind), function () { c.setState({}); });
    if (list.length) return { items: list, real: true };
    return { items: once('top:' + kind, stampOf(kind), function () { return titles(kind).filter(function (x) { return x.art; }).slice(0, HERO_COUNT + TREND_ITEMS); }), real: false };
  }
  function recommended() {
    var list = window.__relayProgress ? window.__relayProgress.list() : [], R = window.RelayRecommendations;
    if (!R || !list.length) return [];
    return once('foryou', stampOf('series') + stampOf('movie') + ':' + list.map(function (e) { return e.seriesId || e.sid; }).join(), function () {
      var watched = list.map(function (e) { return e.kind === 'movie' ? titleById('movie', e.sid) : titleById('series', e.seriesId || e.sid); }).filter(Boolean);
      return R.recommend(watched, titles('series').concat(titles('movie')).filter(function (x) { return x.art; }), { limit: HERO_COUNT }).map(function (p) { return p.item; });
    });
  }
  function heroes(c, option) {
    var forYou = option === 'For you' ? recommended() : [], series = trending(c, 'series'), movies = trending(c, 'movie'), used = Object.create(null), out = [];
    function take(item, label) { var key = item.kind + item.sid; if (out.length < HERO_COUNT && !used[key]) { used[key] = true; out.push({ item: item, badge: label }); } }
    forYou.forEach(function (x) { take(x, 'For you'); });
    for (var i = 0; i < HERO_COUNT; i++) [series, movies].forEach(function (t) { if (t.items[i]) take(t.items[i], t.real ? 'Trending' : 'Featured'); });
    return out;
  }
  function hero(c, option) {
    var list = heroes(c, option), n = list.length ? ((c.state.hero || 0) % list.length + list.length) % list.length : 0, pick = list[n];
    if (!pick) return null;
    var item = pick.item, art = window.__relayIosTmdb.art(item, function () { c.setState({}); }) || {}, css = window.__relayTitleDetails.cssUrl;
    function backdrop(at) {
      var x = list[(at + list.length) % list.length].item, own = window.__relayIosTmdb.art(x, function () { c.setState({}); }) || {}, image = own.poster ? css(own.poster) : x.art;
      return (image ? image + ' center top/cover no-repeat,' : '') + '#1c1c1e';
    }
    var rating = art.rating || (/\d/.test(String(item.rating)) ? item.rating : '');
    return {
      badge: pick.badge, title: nameOf(item), logo: art.logo ? css(art.logo) + ' center/contain no-repeat' : 'none', hasLogo: !!art.logo, noLogo: !art.logo,
      bg: backdrop(n), prevBg: backdrop(n - 1), nextBg: backdrop(n + 1), facts: F.facts([art.genres || item.genre, art.year || item.year, rating ? '★' + rating : '']),
      open: open(c, item), next: function () { c.setState({ hero: (n + 1) % list.length }); }, previous: function () { c.setState({ hero: (n - 1 + list.length) % list.length }); },
      dots: list.map(function (_, i) { return { cls: i === n ? 'ix-dot ix-dot-on' : 'ix-dot', go: function () { c.setState({ hero: i }); } }; }),
    };
  }

  // ---- Home ----------------------------------------------------------------------------------------
  function section(id, title, kind, items, viewAll) {
    return { id: id, title: title, isCards: kind === 'cards', isPosters: kind === 'posters', isGuide: kind === 'guide', isRanked: kind === 'ranked', items: items, hasAll: !!viewAll, viewAll: viewAll || function () {} };
  }
  function favoriteTitles(kind) { return store().favorites(libraryKey(), kind === 'series' ? 'series' : 'movies').map(function (sid) { return titleById(kind, sid); }).filter(Boolean); }
  function discover(kind) {
    return once('discover:' + kind, stampOf(kind), function () {
      return titles(kind).filter(function (x) { return x.art && /\d/.test(String(x.rating)); }).sort(function (a, b) { return b.added - a.added || Number(b.rating) - Number(a.rating); }).slice(0, DISCOVER_POOL)
        .sort(function (a, b) { return Number(b.rating) - Number(a.rating); }).slice(0, ROW_ITEMS);
    });
  }
  function guideChannels(option) {
    var list = option === 'Recently watched' ? recentChannels() : option === 'Favorite channels' ? favoriteChannels() : [];
    return (list.length ? list : channels()).slice(0, GUIDE_ROWS);
  }
  function homeSection(c, values, s) {
    var tab = function (name) { return function () { c.setTab(name); }; };
    if (s.id === 'cont') {
      var cards = (s.option === 'Channels' ? [] : progressCards(c, values, function () { return true; })).concat(s.option === 'Movies and series' ? [] : recentCards(c));
      return section(s.id, s.label, 'cards', cards.sort(function (a, b) { return b.at - a.at; }).slice(0, ROW_ITEMS));
    }
    if (s.id === 'disc') { var kind = s.option === 'Movies' ? 'movie' : 'series'; return section(s.id, s.label, 'posters', discover(kind).map(function (x) { return poster(c, x, x.year || ''); }), tab(kind === 'movie' ? 'movies' : 'series')); }
    if (s.id === 'guide') return section(s.id, s.label, 'guide', rows(c, guideChannels(s.option)), function () { c.push('guide'); });
    if (s.id === 'favch') return section(s.id, s.label, 'guide', rows(c, favoriteChannels()));
    if (s.id === 'favseries') return section(s.id, s.label, 'posters', favoriteTitles('series').map(function (x) { return poster(c, x); }));
    if (s.id === 'favmovies') return section(s.id, s.label, 'posters', favoriteTitles('movie').map(function (x) { return poster(c, x); }));
    var ranked = trending(c, s.id === 'tseries' ? 'series' : 'movie').items.slice(0, TREND_ITEMS);
    return section(s.id, s.label, 'ranked', ranked.map(function (x, i) { return Object.assign(poster(c, x), { rank: i + 1 }); }));
  }
  function home(c, values) {
    var sections = store().sections(), featured = sections.filter(function (s) { return s.id === 'featured'; })[0], top = featured && hero(c, featured.option);
    var list = sections.filter(function (s) { return s.id !== 'featured'; }).map(function (s) { return homeSection(c, values, s); }).filter(function (s) { return s.items.length; });
    return { hero: top || { dots: [] }, hasHero: !!top, noHero: !top, sections: list };
  }

  // ---- Live TV, Series, Movies ---------------------------------------------------------------------
  function hiddenKind(tab) { return tab === 'live' ? 'live' : tab === 'series' ? 'series' : 'movies'; }
  function newest(kind) { return once('newest:' + kind, stampOf(kind), function () { var all = titles(kind); return all.some(function (x) { return x.added; }) ? all.slice().sort(function (a, b) { return b.added - a.added; }) : all; }); }
  /** The first categories (provider order, not hidden) with their first titles, in one pass. */
  function categoryRows(kind, names, hidden) {
    return once('rows:' + kind, stampOf(kind) + hidden.join('|'), function () {
      var wanted = names.filter(function (n) { return n !== 'All' && hidden.indexOf(n) < 0; }).slice(0, CATEGORY_ROWS), found = Object.create(null);
      wanted.forEach(function (n) { found[n] = []; });
      titles(kind).forEach(function (x) { var list = found[x.category || x.genre]; if (list && list.length < ROW_ITEMS) list.push(x); });
      return wanted.map(function (n) { return { name: n, items: found[n] }; });
    });
  }
  /** Shown when a tab has nothing: M3U links list channels only, or every category is hidden. */
  function emptyText(tab, allHidden) {
    var what = tab === 'live' ? 'channels' : tab === 'series' ? 'series' : 'movies';
    return { emptyTitle: 'No ' + what, emptyHint: allHidden ? 'All categories are hidden.' : 'This playlist has no ' + what + ' to show.' + (tab !== 'live' && live().channels.length ? ' Its channels are under Live TV.' : ''), emptyIcon: window.__relayIosUI.icon(tab === 'live' ? 'radio-tower' : tab === 'series' ? 'tv' : 'film') };
  }
  function library(c, values) {
    var tab = c.state.tab, hidden = store().hidden(libraryKey(), hiddenKind(tab)), sections = [];
    var cats = values.cats.filter(function (x) { return x.label !== 'All' && hidden.indexOf(x.label) < 0; });
    if (tab === 'live') {
      sections.push(section('cont', 'Continue watching', 'cards', recentCards(c)));
      sections.push(section('guide', 'TV Guide', 'guide', rows(c, guideChannels('Recently watched')), function () { c.push('guide'); }));
    } else {
      var kind = tab === 'series' ? 'series' : 'movie', all = values.cats, openCategory = function (name) { var hit = all.filter(function (x) { return x.label === name; })[0]; return hit && hit.open; };
      sections.push(section('cont', 'Continue watching', 'cards', progressCards(c, values, function (e) { return (e.kind === 'movie') === (kind === 'movie'); })));
      sections.push(section('new', 'Recently added', 'posters', newest(kind).slice(0, ROW_ITEMS).map(function (x) { return poster(c, x); }), openCategory('All')));
      categoryRows(kind, all.map(function (x) { return x.label; }), hidden).forEach(function (r) { sections.push(section('cat:' + r.name, r.name, 'posters', r.items.map(function (x) { return poster(c, x); }), openCategory(r.name))); });
    }
    var shown = sections.filter(function (s) { return s.items.length; });
    return Object.assign({ sections: shown, cats: cats, hasCats: cats.length > 0, isEmpty: !shown.length && !cats.length }, emptyText(tab, !cats.length && values.cats.some(function (x) { return x.label !== 'All'; })));
  }
  /** An open category or guide list: the same rows and posters as the rest of the app. */
  function lists(c, values) {
    var s = c.state, out = {};
    if (Array.isArray(values.gRows)) out.gRows = values.gRows.map(function (ch) { return row(c, live().channels[ch.i] || ch); });
    if (Array.isArray(values.gCats)) { var hidden = store().hidden(libraryKey(), 'live'); out.gCats = values.gCats.filter(function (x) { return hidden.indexOf(x.label) < 0; }); }
    if (s.cat === null || s.screen || !Array.isArray(values.catRows)) return out;
    if (s.tab === 'live') out.catRows = values.catRows.map(function (ch) { return row(c, live().channels[ch.i] || ch); });
    else {
      var kind = s.tab === 'series' ? 'series' : 'movie', items = values.catRows;
      if (s.cat === 0) { var size = 60, all = newest(kind), page = Math.max(0, Math.min(Math.ceil(all.length / size) - 1, s.libraryBrowsePage || 0)); items = all.slice(page * size, (page + 1) * size); out.title = 'Recently added'; }
      out.catRows = grouped(items).map(function (x) { return poster(c, x); });
    }
    return out;
  }

  window.RelayIosData = Object.freeze({ channels: channels, home: home, library: library, lists: lists, libraryKey: libraryKey, kindKey: kindKey, hiddenKind: hiddenKind, poster: poster, rows: rows, titleById: titleById, nameOf: nameOf });
})();
