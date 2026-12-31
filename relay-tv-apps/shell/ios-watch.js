// What is listed under the video on the iPhone: the title and its playlist, the season's episodes, related
// titles, or the other channels.
(function () {
  'use strict';
  var RELATED = 24, CHANNELS = 40, RETRY_MS = 10000, MAX_TRIES = 3;
  var seasons = Object.create(null), tries = Object.create(null), memo = { key: '', value: null };

  function D() { return window.RelayIosData; }
  function T() { return window.__relayTitleDetails; }
  function redraw(c) { memo = { key: '', value: null }; c.setState({}); }
  function loadSeasons(c, id) {
    if (seasons[id]) return seasons[id].data;
    seasons[id] = { data: null }; tries[id] = (tries[id] || 0) + 1;
    window.relayShell.series.get(id).then(function (data) { seasons[id] = { data: data }; tries[id] = 0; redraw(c); }, function (err) { console.warn('[relay-ios] episodes unavailable', err && err.message); if (tries[id] < MAX_TRIES) setTimeout(function () { delete seasons[id]; redraw(c); }, RETRY_MS); else { seasons[id].isFailed = true; redraw(c); } });
    return null;
  }
  function related(c, item, isPlaying) {
    var hidden = window.__relayIosStore.hidden(D().libraryKey(), D().kindKey(item)), out = T().similar(item, RELATED * 2).filter(function (x) { return hidden.indexOf(x.category || x.genre) < 0; }).slice(0, RELATED - 1);
    var cards = out.map(function (x) { return Object.assign(D().poster(c, x), { cls: 'ix-poster', isPlaying: false }); });
    return isPlaying ? [Object.assign(D().poster(c, item), { cls: 'ix-poster ixp-playing', isPlaying: true, open: function () {} })].concat(cards) : cards;
  }
  function episodes(c, p, item, data) {
    var season = data && data.seasons.filter(function (s) { return s.episodes.some(function (e) { return String(e.id) === String(p.sid); }); })[0]; if (!season) return [];
    var play = function (ep) { window.__relayCatalogUI.playEpisode(c, item, ep); };
    return T().episodes(c, item, season, play, function (ep, date) { c.toastMsg('Airs ' + date); }).map(function (e, i) {
      var on = String(season.episodes[i].id) === String(p.sid);
      return { title: e.n + '. ' + e.title, dur: on ? 'Now playing' : e.dur, bg: e.bg || 'var(--ixp-card)', on: on, cls: on ? 'ixp-ep ixp-on' : 'ixp-ep', open: on ? function () {} : e.open };
    });
  }
  function nextOf(c, item, data, sid) {
    var ep = data && T().nextEpisode(data.seasons, sid);
    return ep ? { open: function () { window.__relayCatalogUI.playEpisode(c, item, ep); } } : null;
  }
  function live(c, p) {
    var L = window.__relayLive, ch = L.channels[p.ch]; if (!ch) return null;
    var all = D().channels(), same = all.filter(function (x) { return x.ci === ch.ci; }), list = same.length > 1 ? same : all, at = Math.max(0, list.indexOf(ch));
    var from = Math.max(0, Math.min(at - 3, list.length - CHANNELS)), rows = D().rows(c, list.slice(from, from + CHANNELS));
    var now = D().rows(c, [ch])[0];
    return { title: now.now || now.name, sub: now.now ? now.name : '', tag: L.liveCats[ch.ci] || '', channels: rows.map(function (r) { return Object.assign({}, r, { rowBg: r.i === ch.i ? 'rgba(var(--ix-accent-rgb),.26)' : 'var(--ixp-card)' }); }), listTitle: 'Channels', fav: { kind: 'channels', sid: ch.sid } };
  }
  function title(c, p) {
    var isEpisode = p.kind === 'episode' || !!p.seriesId, kind = isEpisode ? 'series' : 'movie', item = D().titleById(kind, isEpisode ? p.seriesId : p.sid);
    if (!item) return { title: p.title, sub: p.sub || '', tag: '' };
    var data = isEpisode ? loadSeasons(c, p.seriesId) : null, saved = window.__relayMobileDownloads;
    return {
      title: D().nameOf(item), sub: isEpisode ? p.sub || '' : '', tag: item.category || item.genre || '', episodes: isEpisode ? episodes(c, p, item, data) : [], related: related(c, item, !isEpisode), next: isEpisode ? nextOf(c, item, data, p.sid) : null,
      fav: { kind: kind === 'series' ? 'series' : 'movies', sid: item.sid }, isWaiting: isEpisode && !data && !seasons[p.seriesId].isFailed, save: saved && saved.available ? function () { saved.addPlaying(c, p, item, data); } : null,
    };
  }
  /** A title's list only changes with the title: progress ticks reuse it. Live rows follow the guide. */
  function page(c, p) {
    var L = window.__relayLive, S = window.__relayIosStore, lib = L ? D().libraryKey() : '';
    var key = [lib, p.kind, p.sid, p.ch, p.title, p.live && window.__relayEpg ? window.__relayEpg.nowMinutes() : 0].join('|');
    if (!L) return shape({ title: p.title, sub: p.sub || '', tag: '' }, false);
    if (p.live || memo.key !== key || memo.player !== p) memo = { key: key, player: p, value: (p.live ? live(c, p) : title(c, p)) || { title: p.title || '', sub: '', tag: '' } };
    var v = memo.value, on = !!v.fav && S.isFavorite(lib, v.fav.kind, v.fav.sid);
    return Object.assign(shape(v, on), { favorite: function (e) { if (e) e.stopPropagation(); S.toggleFavorite(lib, v.fav.kind, v.fav.sid); }, save: function (e) { if (e) e.stopPropagation(); if (v.save) v.save(); } });
  }
  function shape(v, on) {
    var A = window.__relayIosAccounts, account = A && A.active(), icon = window.__relayIosUI.icon, list = v.related || [], eps = v.episodes || [], channels = v.channels || [];
    return { title: v.title, sub: v.sub, hasSub: !!v.sub, tag: v.tag, hasTag: !!v.tag, next: v.next || null, account: account ? account.name : '', hasAccount: !!account, accountColor: account ? account.color : '', accountIcon: account ? icon(account.icon) : '',
      related: list, hasRelated: list.length > 0, episodes: eps, hasEpisodes: eps.length > 0, isWaiting: !!v.isWaiting, channels: channels, hasChannels: channels.length > 0, canFavorite: !!v.fav, favCls: on ? 'ixp-pb ixp-fav' : 'ixp-pb', favLabel: on ? 'Remove from favorites' : 'Add to favorites', canSave: !!v.save };
  }
  window.RelayIosWatch = Object.freeze({ page: page });
})();
