// Continue Watching: where the user left off in movies and episodes, kept per playlist (so another
// provider's library never shows up) in localStorage, and merged with Trakt resume points when signed in.
// shell/player.js records positions and resumes from them; catalog-ui.js shows the rows.
(function () {
  'use strict';
  var STORE = 'relay.progress.v1';
  var MAX_ENTRIES = 200, MIN_POSITION_S = 30, FINISHED = 0.92, ROW_SIZE = 20;
  var listeners = [];
  var traktRows = []; // Trakt resume points matched to this library (not persisted locally)

  function library() { var L = window.__relayLive; return L && L.playlist ? String(L.libraryId || L.playlist.host || L.playlist.name || 'default') : ''; }
  function readAll() { try { var v = JSON.parse(localStorage.getItem(STORE) || '{}'); return v && typeof v === 'object' ? v : {}; } catch (e) { return {}; } }
  function writeAll(all) { try { localStorage.setItem(STORE, JSON.stringify(all)); } catch (e) { /* storage full: progress stays in memory only */ } }
  function entries() { var lib = library(); return lib ? readAll()[lib] || {} : {}; }
  function changed() { listeners.slice().forEach(function (fn) { try { fn(); } catch (e) {} }); }
  function keyOf(kind, sid) { return (kind === 'episode' ? 'episode:' : 'movie:') + sid; }

  /** Records a position (seconds) for a movie or episode; finished titles leave Continue Watching. */
  function record(item, position, duration) {
    var lib = library();
    if (!lib || !item || !item.sid || !(duration > 0)) return;
    var all = readAll(), mine = all[lib] = all[lib] || {}, key = keyOf(item.kind, item.sid);
    if (position < MIN_POSITION_S && !mine[key]) return;
    if (position / duration >= FINISHED) delete mine[key];
    else mine[key] = { kind: item.kind === 'episode' ? 'episode' : 'movie', sid: item.sid, ext: item.ext || '', seriesId: item.seriesId || 0, title: item.title || '', sub: item.sub || '', art: window.RelayMediaServer ? window.RelayMediaServer.storedArt(item.art) : item.art || '', position: Math.round(position), duration: Math.round(duration), updatedAt: Date.now() };
    var keys = Object.keys(mine);
    if (keys.length > MAX_ENTRIES) keys.sort(function (a, b) { return mine[a].updatedAt - mine[b].updatedAt; }).slice(0, keys.length - MAX_ENTRIES).forEach(function (k) { delete mine[k]; });
    writeAll(all);
    changed();
  }
  /** Seconds to resume from, or 0. */
  function resumeAt(kind, sid) {
    var e = entries()[keyOf(kind, sid)];
    return e && e.duration && e.position >= MIN_POSITION_S && e.position / e.duration < FINISHED ? e.position : 0;
  }
  function remove(kind, sid) {
    var lib = library(), all = readAll();
    if (!lib || !all[lib]) return;
    delete all[lib][keyOf(kind, sid)];
    writeAll(all); changed();
  }
  /** Newest first: local entries, then Trakt resume points for titles not watched here. */
  function list() {
    var mine = entries(), out = Object.keys(mine).map(function (k) { return Object.assign({ source: 'local', pct: mine[k].position / mine[k].duration }, mine[k], { art: window.RelayMediaServer ? window.RelayMediaServer.shownArt(mine[k].art) : mine[k].art }); });
    traktRows.forEach(function (t) { if (!mine[keyOf(t.kind, t.sid)] && !out.some(function (o) { return o.kind === 'movie' && t.kind === 'movie' && o.sid === t.sid; })) out.push(t); });
    return out.sort(function (a, b) { return b.updatedAt - a.updatedAt; }).slice(0, ROW_SIZE);
  }

  // ---- Trakt resume points -------------------------------------------------------------------------
  function norm(t) { return String(t || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/^[a-z]{2,3}\s*\|\s*/, '').replace(/\(\d{4}\)/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/^(the|a|an) /, '').trim(); }
  function index(items) { var map = Object.create(null); (items || []).forEach(function (x) { var k = norm(x.title); if (k && !map[k]) map[k] = x; }); return map; }
  /** Matches Trakt playback rows (shell/trakt.js playbackProgress) to this playlist's movies and series. */
  function mergeTrakt(rows) {
    var L = window.__relayLive;
    if (!L) return;
    var movies = index(L.movies), series = index(L.series);
    traktRows = (rows || []).map(function (r) {
      var match = (r.kind === 'movie' ? movies : series)[norm(r.title)];
      if (!match) return null;
      var at = r.pausedAt || Date.now(), pct = Math.max(0, Math.min(1, (Number(r.progress) || 0) / 100));
      if (r.kind === 'movie') return { source: 'trakt', kind: 'movie', sid: match.sid, ext: match.ext || '', title: match.title, sub: 'From Trakt', art: match.icon || '', pct: pct, updatedAt: at };
      // Episodes open their series (the provider's episode ids are only known once its details load).
      return { source: 'trakt', kind: 'series', sid: match.sid, seriesId: match.sid, season: r.season, episode: r.episode, title: match.title, sub: 'S' + r.season + ', E' + r.episode + (r.episodeTitle ? ' · ' + r.episodeTitle : '') + ' · Trakt', art: match.icon || '', pct: pct, updatedAt: at };
    }).filter(Boolean);
    changed();
  }

  // TV setup from another device (shell/pair-ui.js): every local position of this library travels, and a
  // received list waits until the new playlist's library has loaded, then joins it (newest wins).
  var PENDING = 'relay.progress.pending.v1';
  function exportAll() { var mine = entries(); return Object.keys(mine).map(function (k) { return Object.assign({ source: 'local' }, mine[k]); }); }
  function applyPending() {
    var raw = null;
    try { raw = localStorage.getItem(PENDING); } catch (e) { return; }
    if (!raw) return;
    var lib = library();
    if (!lib) return setTimeout(applyPending, 1000);
    try {
      var list = JSON.parse(raw), all = readAll(), mine = all[lib] = all[lib] || {};
      (Array.isArray(list) ? list : []).forEach(function (e) {
        var key = keyOf(e.kind, e.sid);
        if (!mine[key] || (mine[key].updatedAt || 0) < (e.updatedAt || 0)) mine[key] = { kind: e.kind === 'episode' ? 'episode' : 'movie', sid: e.sid, ext: e.ext || '', seriesId: e.seriesId || 0, title: e.title || '', sub: e.sub || '', art: e.art || '', position: e.position, duration: e.duration, updatedAt: e.updatedAt || Date.now() };
      });
      writeAll(all);
      localStorage.removeItem(PENDING);
      changed();
    } catch (e) { try { localStorage.removeItem(PENDING); } catch (_) { /* nothing to clear */ } }
  }
  if (typeof setTimeout === 'function') setTimeout(applyPending, 0);

  window.__relayProgress = Object.freeze({ record: record, resumeAt: resumeAt, remove: remove, list: list, exportAll: exportAll, mergeTrakt: mergeTrakt, onChange: function (fn) { listeners.push(fn); }, FINISHED: FINISHED });
})();
