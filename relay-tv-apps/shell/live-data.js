// Turns the imported provider catalog into the data shapes the desktop design expects
// (channels with programme slots, live categories, series/movies posters, heroes, counts).
// Pure mapping; `window.__relayLive` is consumed by the design via build-time hooks.
(function () {
  var BUCKETS = [
    ['Sports', /sport|football|soccer|nba|nfl|nhl|mlb|ufc|f1|moto|golf|tennis|cricket|rugby|ppv|fight|boxing|wwe|racing/i],
    ['News', /news|cnn|bbc|sky news|al ?jazeera|france 24|dw|euronews/i],
    ['Movies', /movie|cinema|film|hbo|premiere|action|cine/i],
    ['Kids', /kid|cartoon|nick|disney|junior|baby|toon/i],
  ];
  var DAY_MIN = 24 * 60;
  function bucket(name) { for (var i = 0; i < BUCKETS.length; i++) if (BUCKETS[i][1].test(name)) return BUCKETS[i][0]; return 'Entertainment'; }
  function hueOf(str) { var h = 0; for (var i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) % 360; return h; }
  function codeOf(name) { var w = name.replace(/^[A-Z]{2,3}\s*[|:-]\s*/, '').replace(/[^A-Za-z0-9 ]/g, ' ').trim().split(/\s+/); return (w.length > 1 ? w.map(function (x) { return x[0]; }).join('') : (w[0] || 'CH').slice(0, 3)).toUpperCase().slice(0, 4) || 'CH'; }
  function cleanName(name) { return name.replace(/\s+/g, ' ').trim(); }
  function fmtNum(n) { return Number(n).toLocaleString('en-US'); }
  function ratingOf(r) { var n = parseFloat(r); return Number.isFinite(n) && n > 0 ? (n > 10 ? (n / 10).toFixed(1) : n.toFixed(1)) : '—'; }
  function ago(iso) {
    var ms = Date.now() - Date.parse(iso || '');
    if (!Number.isFinite(ms) || ms < 0) return 'Just now';
    var m = Math.floor(ms / 60000), h = Math.floor(m / 60), d = Math.floor(h / 24);
    return d >= 1 ? d + (d === 1 ? ' day ago' : ' days ago') : h >= 1 ? h + (h === 1 ? ' hour ago' : ' hours ago') : m >= 1 ? m + (m === 1 ? ' minute ago' : ' minutes ago') : 'Just now';
  }
  // CSS background value for a poster/cover URL (quotes and parentheses escaped so url() stays intact).
  function artOf(icon) {
    var u = window.__relayArtUrl ? window.__relayArtUrl(icon) : String(icon || '').trim();
    if (!/^(https?|app):\/\//i.test(u)) return ''; // app: a Plex poster on the desktop
    return 'url("' + u.replace(/[()'"\s\\]/g, function (ch) { return '%' + ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'); }) + '")';
  }
  // Live logo getters (shell/channel-logos.js): badges show the provider logo once it has loaded.
  function withLogo(target, icon) { return window.__relayLogos ? window.__relayLogos.attach(target, icon) : target; }
  function cleanTitle(t) { return t.replace(/\s*\[[^\]]*\]\s*/g, ' ').replace(/^[A-Z]{2,3}\s*\|\s*/, '').replace(/\s+-\s+\d{4}\s*$/, '').replace(/\s+/g, ' ').trim(); }

  // A channel object in the design's shape. `ps` is the guide row; without EPG the row is one block.
  function channel(stream, i, ci, cat, epgSid) {
    // No guide yet: one untimed all-day block (noTime keeps the design from labelling it "12:00").
    var ps = [{ title: 'No guide data', st: 0, en: DAY_MIN, noTime: true }];
    return withLogo({ i: i, sid: stream.id, code: codeOf(stream.name), name: cleanName(stream.name), num: String(stream.num || i + 1), cat: cat, ps: ps, now: 'Live', next: 'No guide data', nextTime: '', live: true, pct: '0%', hue: hueOf(stream.name), ci: ci, icon: stream.icon || '', epg: stream.epg || '', epgSid: stream.epg ? 0 : epgSid || 0 }, stream.icon);
  }

  var BASE_CHANNELS = 60, PER_CATEGORY = 12;
  // Same channel in another quality ("PL| POLO TV HD" / "PL| POLO TV FHD"): country prefix plus the
  // name without quality tags. Different countries never match ("AF| ONE TV" is not "DE| ONE TV"),
  // and "+", East/West and time-shift markers stay part of the name.
  var QUALITY = /\b(UHD|FHD|HD|SD|HEVC|H\.?265|4K|8K|50\s?FPS|60\s?FPS|RAW|BACKUP|LOW|HQ|LQ|1080P?|720P?)\b/g;
  function siblingKey(name) {
    var upper = String(name || '').toUpperCase().replace(/\+/g, ' PLUS ');
    var m = /^\s*([A-Z0-9]{2,6}(?:-[A-Z0-9]{2,6})?)\s*[|:]\s*(.*)$/.exec(upper);
    if (!m) return '';
    var country = m[1].split('-').pop();
    var body = m[2].replace(/\[([^\]]*)\]|\(([^)]*)\)/g, function (all, a, b) { return /EAST|WEST|PACIFIC|\+\d/.test(a || b) ? ' ' + (a || b) + ' ' : ' '; })
      .replace(QUALITY, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    return body.replace(/[^\p{L}]/gu, '').length >= 2 ? country + '|' + body : '';
  }
  // stream id -> the guide-carrying sibling's stream id, for channels without a guide id of their own.
  function siblingGuideIds(streams) {
    var withGuide = Object.create(null), out = Object.create(null);
    streams.forEach(function (s) { var k = s.epg && siblingKey(s.name); if (k && !withGuide[k]) withGuide[k] = s.id; });
    streams.forEach(function (s) { var k = !s.epg && siblingKey(s.name); if (k && withGuide[k]) out[s.id] = withGuide[k]; });
    return out;
  }
  function isDivider(name) { return String(name || '').indexOf('✦●✦') >= 0; }
  function isEventOnly(name) { return /\[\s*event only\s*\]/i.test(String(name || '')); }
  function build(catalog) {
    // Never adult categories; a children's profile (shell/profiles.js) sees family categories only.
    var kidsProfile = !!(window.__relayProfiles && window.__relayProfiles.isKids());
    function allowedCategory(name) { return !/adult|xxx|18\+/i.test(name) && (!kidsProfile || window.__relayProfiles.kidsCategory(name)); }
    var cats = catalog.liveCategories.filter(function (c) { return allowedCategory(c.name); });
    // Providers often put an "account information" pseudo-channel first; keep it out of Home/Guide picks.
    var isInfo = function (c) { return /acco?unt|information|info\b/i.test(c.name); };
    var byCat = Object.create(null);
    // Decorative divider rows ("✦●✦ EUROLEAGUE ✦●✦") are list headings in the provider's M3U, not channels.
    catalog.liveStreams.forEach(function (s) { if (!isDivider(s.name)) (byCat[s.cat] = byCat[s.cat] || []).push(s); });
    cats = cats.filter(function (c) { return (byCat[c.id] || []).length > 0; });
    var borrowedGuide = siblingGuideIds(catalog.liveStreams);
    var liveCats = cats.map(function (c) { return c.name; });
    var catBucket = cats.map(function (c) { return bucket(c.name); });

    // Guide/favourites base (kept to a size the grid can render), in the provider's category order:
    // channels with a programme guide first, then other regular channels, and "[EVENT ONLY]"
    // placeholders (off air between events) only if nothing else is left.
    var channels = [];
    var seen = Object.create(null);
    var tiers = [
      function (s) { return !!(s.epg || borrowedGuide[s.id]) && !isEventOnly(s.name); },
      function (s) { return !isEventOnly(s.name); },
      function () { return true; }
    ];
    tiers.forEach(function (wanted) {
      for (var k = 0; k < cats.length && channels.length < BASE_CHANNELS; k++) {
        if (isInfo(cats[k])) continue;
        var list = (byCat[cats[k].id] || []).filter(function (s) { return !seen[s.id] && wanted(s); });
        for (var j = 0; j < list.length && channels.length < BASE_CHANNELS && j < PER_CATEGORY; j++) {
          seen[list[j].id] = true;
          channels.push(channel(list[j], channels.length, k, catBucket[k], borrowedGuide[list[j].id]));
        }
      }
    });
    var registry = Object.create(null); // design channel index -> stream id (filled as catChannels extends ALLCH)
    channels.forEach(function (c) { registry[c.i] = c.sid; });

    var channelIndices = Object.create(null);
    channels.forEach(function (c) { channelIndices[c.sid] = c.i; });
    function ensureChannel(stream, ci, ALLCH) {
      var old = channelIndices[stream.id];
      if (old !== undefined && ALLCH[old] && ALLCH[old].sid === stream.id) return ALLCH[old];
      var ch = channel(stream, ALLCH.length, ci, catBucket[ci] || 'Entertainment', borrowedGuide[stream.id]);
      ALLCH.push(ch); registry[ch.i] = stream.id; channelIndices[stream.id] = ch.i;
      return ch;
    }
    function plural(n, word) { return n + ' ' + word + (n === 1 ? '' : 's'); }
    function catCount(ci) { return cats[ci] ? plural((byCat[cats[ci].id] || []).length, 'channel') : ''; }
    // Movies/Series category cards (same shape as the Live TV grid), adult categories excluded.
    function vodCategories(kind, query) {
      var all = kind === 'series' ? series : movies, q = String(query || '').toLowerCase();
      var names = kind === 'series' ? seriesNames : vodNames, order = (kind === 'series' ? catalog.seriesCategories || [] : catalog.vodCategories).filter(function (c) { return allowedCategory(c.name); });
      var counts = Object.create(null);
      all.forEach(function (x) { counts[x.category || x.genre] = (counts[x.category || x.genre] || 0) + 1; });
      var cards = [{ label: kind === 'series' ? 'All series' : 'All movies', name: 'All', count: plural(all.length, 'title'), dot: '#f2f2f4' }].concat(order.map(function (c, i) {
        var label = kind === 'series' ? (names[c.id] || c.name) : String(c.name).replace(/^[A-Z]{2,3}\s*\|\s*/, '');
        return { label: c.name, name: label, count: plural(counts[label] || 0, 'title'), dot: 'oklch(0.72 0.14 ' + ((i * 47) % 360) + ')' };
      }));
      return { cards: cards.filter(function (c) { return !q || c.label.toLowerCase().indexOf(q) >= 0; }), total: cards.length - 1 };
    }
    // Guide data for a whole category at once (the provider queue paces the requests); channels
    // without any guide id are skipped — the provider has no listings for them.
    var EPG_PAGE = 400;
    // epg.js requests provider listings only for channels with a guide id and applies custom XMLTV listings to the rest.
    function guide(list) { if (window.__relayEpg) window.__relayEpg.ensure(list.slice(0, EPG_PAGE)); return list; }
    // Guide day picker: today and the next four days by their real names (the designs ship sample weekdays).
    function dayLabels() { var out = ['Today'], d = new Date(); for (var k = 1; k < 5; k++) { d.setDate(d.getDate() + 1); out.push(d.toLocaleDateString(undefined, { weekday: 'short' })); } return out; }
    function catChannels(ci, ALLCH) {
      if (!cats[ci]) return [];
      return guide((byCat[cats[ci].id] || []).map(function (stream) { return ensureChannel(stream, ci, ALLCH); }));
    }
    // Favorites are stored using provider stream IDs, not temporary grid indices.
    // Register saved channels even when their category has never been opened.
    var streamsById = Object.create(null);
    cats.forEach(function (cat, ci) { (byCat[cat.id] || []).forEach(function (stream) { streamsById[stream.id] = { stream: stream, ci: ci }; }); });
    // Guide listings are keyed by EPG channel id, not stream id: resolve those too.
    // Streams in excluded categories (adult, or non-kids under a children's
    // profile) never resolve, so their programmes stay out of guide search.
    var epgStreams = Object.create(null);
    catalog.liveStreams.forEach(function (s) { if (s.epg && streamsById[s.id]) epgStreams[String(s.epg)] = streamsById[s.id]; });
    function streamForGuide(sid) { return streamsById[sid] || epgStreams[String(sid)] || null; }
    function restoreFavorites(ids) {
      var out = {}, all = this.allChannels || channels;
      ids.forEach(function (id) {
        var entry = streamsById[id];
        if (entry) out[ensureChannel(entry.stream, entry.ci, all).i] = true;
      });
      return out;
    }
    guide(channels);

    var excludedVod = Object.create(null), excludedSeries = Object.create(null), vodNames = Object.create(null), seriesNames = Object.create(null);
    catalog.vodCategories.forEach(function (c) { vodNames[c.id] = c.name; if (!allowedCategory(c.name)) excludedVod[c.id] = true; });
    (catalog.seriesCategories || []).forEach(function (c) { seriesNames[c.id] = c.name; if (!allowedCategory(c.name)) excludedSeries[c.id] = true; });
    var series = catalog.series.filter(function (s) { return !excludedSeries[s.cat]; }).map(function (s, i) { var art = artOf(s.icon); return { title: cleanTitle(s.name), genre: String(s.genre || '').split(/[,/]/)[0].trim() || 'Series', rating: ratingOf(s.rating), ratingOp: /\d/.test(ratingOf(s.rating)) ? 1 : 0, rank: i + 1, sid: s.id, kind: 'series', added: s.added || 0, category: seriesNames[s.cat] || String(s.genre || '').split(/[,/]/)[0].trim() || 'Series', icon: s.icon, art: art, slotOp: art ? 0 : 1, slotFg: art ? 'transparent' : '', year: s.year, desc: s.plot }; });
    var movies = catalog.movies.filter(function (m) { return !excludedVod[m.cat]; }).map(function (m, i) { var art = artOf(m.icon); return { title: cleanTitle(m.name), genre: (vodNames[m.cat] || 'Movie').replace(/^[A-Z]{2,3}\s*\|\s*/, ''), rating: ratingOf(m.rating), ratingOp: /\d/.test(ratingOf(m.rating)) ? 1 : 0, rank: i + 1, sid: m.id, kind: 'movie', added: m.added || 0, ext: m.ext, icon: m.icon, art: art, slotOp: art ? 0 : 1, slotFg: art ? 'transparent' : '' }; });
    var discover = series.slice(8, 13).concat(movies.slice(8, 13));
    var heroes = [];
    if (series[0]) heroes.push({ badge: 'Trending', source: 'SERIES', kind: 'series', sid: series[0].sid, title: series[0].title, genre: series[0].genre, year: series[0].year || '', rating: series[0].rating, desc: series[0].desc || '', slot: '', tint: 'linear-gradient(120deg,oklch(0.45 0.12 150 / .5),oklch(0.35 0.12 300 / .35))' });
    if (channels[0]) heroes.push({ badge: 'Live', source: channels[0].name.toUpperCase(), kind: 'live', ch: 0, title: channels[0].name, genre: liveCats[channels[0].ci] || 'Live TV', year: 'Now', rating: '—', desc: 'Live now on ' + (catalog.playlist.name || 'your playlist') + '.', slot: '', tint: 'linear-gradient(120deg,oklch(0.45 0.14 25 / .45),oklch(0.3 0.1 260 / .35))' });
    if (movies[0]) heroes.push({ badge: 'Movie', source: 'MOVIE', kind: 'movie', sid: movies[0].sid, ext: movies[0].ext, title: movies[0].title, genre: movies[0].genre, year: '', rating: movies[0].rating, desc: '', slot: '', tint: 'linear-gradient(120deg,oklch(0.5 0.12 60 / .45),oklch(0.3 0.1 20 / .35))' });
    if (series[1]) heroes.push({ badge: 'New', source: 'SERIES', kind: 'series', sid: series[1].sid, title: series[1].title, genre: series[1].genre, year: series[1].year || '', rating: series[1].rating, desc: series[1].desc || '', slot: '', tint: 'linear-gradient(120deg,oklch(0.45 0.08 230 / .5),oklch(0.3 0.05 200 / .3))' });
    if (!heroes.length) heroes.push({ badge: 'Empty playlist', source: 'YOUR PLAYLIST', kind: 'live', ch: 0, title: catalog.playlist.name || 'Your playlist', genre: 'No titles available', year: '', rating: '—', desc: 'No playable titles are available. Add or reconnect your playlist.', slot: '', tint: 'none' });

    var titles = { movie: Object.create(null), series: Object.create(null) };
    var movieIds = Object.create(null);
    movies.forEach(function (m) { movieIds[m.sid] = m; });
    movies.concat(series).forEach(function (item) { var map = titles[item.kind]; (map[item.title] = map[item.title] || []).push(item); });
    function findTitle(title, kind) { var list = titles[kind] && titles[kind][title]; return list && list.length === 1 ? list[0] : null; }
    function page(items, number, size) {
      var pages = Math.max(1, Math.ceil(items.length / size));
      var current = Math.max(0, Math.min(pages - 1, Math.floor(Number(number) || 0)));
      return { items: items.slice(current * size, (current + 1) * size), total: items.length, page: current, pages: pages };
    }
    var browseCache = null, searchCache = null;
    function browse(kind, category, number, size) {
      var key = kind + ':' + category;
      if (!browseCache || browseCache.key !== key) {
        var all = kind === 'series' ? series : movies;
        browseCache = { key: key, categories: ['All'].concat(Array.from(new Set(all.map(function (x) { return x.category || x.genre; })))), items: all.filter(function (x) { return category === 'All' || (x.category || x.genre) === category; }) };
      }
      var result = page(browseCache.items, number, Math.max(1, Math.floor(Number(size) || 60))); result.categories = browseCache.categories; return result;
    }
    var searchable = [];
    cats.forEach(function (cat, ci) { (byCat[cat.id] || []).forEach(function (stream) { searchable.push({ label: 'Channels', stream: stream, ci: ci, text: (stream.name + ' ' + cat.name).toLowerCase() }); }); });
    series.concat(movies).forEach(function (item) { searchable.push({ label: item.kind === 'movie' ? 'Movies' : 'Series', item: item, text: (item.title + ' ' + item.genre).toLowerCase() }); });
    function guideTime(sec) {
      var d = new Date(sec * 1000), h = d.getHours(), m = d.getMinutes(), ap = h >= 12 ? 'PM' : 'AM';
      h = h % 12 || 12;
      return h + ':' + (m < 10 ? '0' : '') + m + ' ' + ap;
    }
    // Programmes matching free text (shell/epg.js find), as pseudo-entries tuned
    // through their channel. Catalog order is untouched: these append after it.
    function guideMatches(queryText, scope) {
      var E = window.__relayEpg;
      if (!E || typeof E.find !== 'function' || !queryText || (scope !== 'All' && scope !== 'Guide')) return [];
      var out = [];
      E.find(queryText, 10).forEach(function (p) {
        var resolved = streamForGuide(p.sid);
        if (!resolved) return;
        out.push({ label: 'Guide', guide: p, stream: resolved.stream, ci: resolved.ci, text: '' });
      });
      return out;
    }
    function search(component, query, scope, number, ALLCH) {
      var key = query + ':' + scope;
      if (!searchCache || searchCache.key !== key) {
        // Filter tokens (shell/search-filters.js: "genre:comedy year:2023") narrow and
        // re-rank the same searchable entries; plain queries keep the exact legacy
        // order. Matching is case-insensitive (entries are stored lowercased).
        var F = window.RelaySearchFilters || null;
        var items = [];
        if (query) {
          var parsed = F ? F.parseQuery(query) : null;
          var q = parsed ? parsed.text : String(query).toLowerCase();
          // A children's profile searches only what it can see: the same category
          // rule as the home rows (allowedCategory), applied to search entries.
          // Channels carry their category index; movies/series carry .category.
          var catsByIndex = cats.map(function (c) { return c.name; });
          items = searchable.filter(function (entry) {
            if (scope !== 'All' && scope !== entry.label) return false;
            if (q && entry.text.indexOf(q) < 0) return false;
            if (!kidsProfile) return true;
            // Channels carry their category index; series carry .category and
            // movies carry .genre (the vod category name at build time).
            var item = entry.item;
            var name = entry.stream ? catsByIndex[entry.ci] : item && (item.category || item.genre);
            return allowedCategory(name);
          });
          if (parsed && F.hasFilters(parsed)) items = F.rank(F.applyFilters(items, parsed), q);
          items = items.concat(guideMatches(q, scope));
        }
        searchCache = { key: key, items: items };
      }
      var result = page(searchCache.items, number, 20), groups = [];
      result.items.forEach(function (entry) {
        var group = groups.find(function (g) { return g.label === entry.label; });
        if (!group) { group = { label: entry.label, rows: [] }; groups.push(group); }
        if (entry.guide) {
          var gc = ensureChannel(entry.stream, entry.ci, ALLCH);
          group.rows.push({ title: entry.guide.title, sub: 'Guide · ' + guideTime(entry.guide.start) + ' · ' + gc.name, code: '', tw: '30px', th: '44px', open: function () { component.playChannel(gc.i); }, ctx: component.ctxChannel(gc) });
        } else if (entry.stream) {
          var c = ensureChannel(entry.stream, entry.ci, ALLCH);
          group.rows.push(withLogo({ title: c.name, sub: c.num + ' · Live', code: c.code, tw: '52px', th: '36px', live: true, open: function () { component.playChannel(c.i); }, ctx: component.ctxChannel(c) }, c.icon));
        } else {
          var x = entry.item;
          group.rows.push({ title: x.title, sub: entry.label + ' · ' + x.genre, code: '', tw: '30px', th: '44px', open: function () { component.openTitle(x.title, x.kind, x); }, ctx: component.ctxTitle(x.title, x.kind, x) });
        }
      });
      result.groups = groups; return result;
    }

    var episodes = Object.create(null);
    function stream(kind, id, ext) {
      var shell = window.relayShell;
      if (shell && typeof shell.streamUrl === 'function') return shell.streamUrl(kind, id, ext);
      return 'app://relay/stream/' + kind + '/' + id + (ext ? '.' + ext : '');
    }
    function registerSeries(data) {
      data.seasons.forEach(function (season) { season.episodes.forEach(function (episode) { episodes[data.id + ':' + episode.id] = episode; }); });
    }
    return {
      playlist: catalog.playlist, libraryId: catalog.libraryId || '', replacesLibrary: !!catalog.replacesLibrary, account: catalog.account, importedAt: catalog.importedAt || '', importedAgo: ago(catalog.importedAt), browse: browse, search: search, findTitle: findTitle, registerSeries: registerSeries,
      // Every live channel ({ sid, name, epg }), for matching custom XMLTV guides (shell/xmltv-sources.js).
      guideChannels: function () { return catalog.liveStreams.filter(function (st) { return !isDivider(st.name); }).map(function (st) { var O = window.__relayChannelOverrides; return { sid: st.id, name: st.name, epg: O ? O.epgFor(st.id, st.epg || '') : st.epg || '' }; }); },
      channels: channels, liveCats: liveCats, catChannels: catChannels, guide: guide, dayLabels: dayLabels, catCount: catCount, vodCategories: vodCategories, registry: registry, restoreFavorites: restoreFavorites,
      series: series, movies: movies, discover: discover, heroes: heroes, continueWatching: [],
      // A children's profile counts only what it can see.
      counts: kidsProfile ? { live: fmtNum(cats.reduce(function (n, c) { return n + (byCat[c.id] || []).length; }, 0)), series: fmtNum(series.length), movies: fmtNum(movies.length) } : { live: fmtNum(catalog.counts.live), series: fmtNum(catalog.counts.series), movies: fmtNum(catalog.counts.movies) },
      countsLine: fmtNum(catalog.counts.live) + ' channels · ' + fmtNum(catalog.counts.series) + ' series · ' + fmtNum(catalog.counts.movies) + ' movies',
      streamUrl: function (channelIndex) { var sid = registry[channelIndex]; return sid ? stream('live', sid) : null; },
      // Asked of the catalogue: a computer's stream address (app://…) never shows the file type.
      isVideoFile: function (channelIndex) { var st = streamsById[registry[channelIndex]]; return !!(st && window.RelayM3u && window.RelayM3u.isVideoFile(st.stream.url)); },
      vodUrl: function (ref) { if (ref && ref.kind === 'episode') { var episode = episodes[ref.seriesId + ':' + ref.sid]; return episode ? stream('series', episode.id, episode.ext) : ref.ext && Number(ref.sid) > 0 ? stream('series', Number(ref.sid), ref.ext) : null; } var v = typeof ref === 'string' ? findTitle(ref, 'movie') : ref && ref.kind === 'movie' ? movieIds[ref.sid] : null; return v ? stream('movie', v.sid, v.ext) : null; },
    };
  }
  function empty(playlist) {
    return build({ playlist: playlist, account: {}, counts: { live: 0, movies: 0, series: 0 }, liveCategories: [], liveStreams: [], vodCategories: [], movies: [], series: [] });
  }
  window.__relayLiveData = Object.freeze({ build: build, bucket: bucket, empty: empty });
})();
