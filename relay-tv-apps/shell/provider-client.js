(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;else root.RelayProviderClient = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function normalizeConnection(input) {
    let host = String(input.url || input.host || '').trim();
    let user = String(input.user || '').trim();
    let pass = String(input.pass || '');
    if (!host) throw new Error('The server address is not a valid URL.');
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(host) && !/^https?:\/\//i.test(host)) {
      throw new Error('The server address is not a valid HTTP or HTTPS URL.');
    }
    if (!/^https?:\/\//i.test(host)) host = 'http://' + host;
    let url;
    try {
      url = new URL(host);
    } catch {
      throw new Error('The server address is not a valid URL.');
    }
    if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password) {
      throw new Error('The server address is not a valid HTTP or HTTPS URL.');
    }
    if (url.searchParams.get('username') && url.searchParams.get('password')) {
      user = user || url.searchParams.get('username');
      pass = pass || url.searchParams.get('password');
    }
    const basePath = url.pathname.replace(/\/(?:get|player_api)\.php\/?$/i, '').replace(/\/+$/, '');
    host = `${url.protocol}//${url.host}${basePath}`;
    if (!user || !pass) {
      if (input.type === 'm3u') throw new Error('This M3U link is not an Xtream Codes playlist link (get.php with a username and password). Plain M3U files are not supported yet.');
      throw new Error('Username and password are required.');
    }
    return {
      host,
      user,
      pass
    };
  }
  function extension(v) {
    return /^[a-z0-9]{1,12}$/i.test(String(v || '')) ? String(v).toLowerCase() : 'mp4';
  }
  function parseSeries(id, data) {
    if (!data || typeof data !== 'object' || Array.isArray(data) || !data.episodes || typeof data.episodes !== 'object') throw new Error('The server did not return valid series details.');
    const seasons = [];
    for (const [key, rows] of Object.entries(data.episodes)) {
      if (!Array.isArray(rows)) throw new Error('The server did not return valid series episodes.');
      const number = Number(key);
      if (!Number.isInteger(number) || number < 0) continue;
      const seen = new Set();
      const episodes = rows.filter(e => e && Number.isSafeInteger(Number(e.id)) && Number(e.id) > 0 && !seen.has(Number(e.id)) && seen.add(Number(e.id))).map((e, i) => ({
        id: Number(e.id),
        season: number,
        number: Number.isFinite(Number(e.episode_num)) ? Number(e.episode_num) : i + 1,
        title: String(e.title || e.name || `Episode ${i + 1}`),
        ext: extension(e.container_extension),
        duration: String(e.info && e.info.duration || ''),
        durationSecs: num(e.info && e.info.duration_secs),
        plot: String(e.info && e.info.plot || ''),
        image: imageUrl(e.info && (e.info.movie_image || e.info.cover_big)),
        rating: ratingText(e.info && e.info.rating),
        released: String(e.info && (e.info.releasedate || e.info.air_date) || '')
      })).sort((a, b) => a.number - b.number || a.id - b.id);
      const meta = Array.isArray(data.seasons) ? data.seasons.find(s => Number(s.season_number) === number) : null;
      seasons.push({
        number,
        name: String(meta && meta.name || `Season ${number}`),
        overview: String(meta && meta.overview || ''),
        cover: imageUrl(meta && (meta.cover_big || meta.cover)),
        airDate: String(meta && meta.air_date || ''),
        episodes
      });
    }
    const raw = data.info && typeof data.info === 'object' ? data.info : {};
    const info = {};
    for (const k of ['name', 'cover', 'plot', 'cast', 'director', 'genre', 'releaseDate', 'rating']) if (raw[k] != null) info[k] = String(raw[k]);
    Object.assign(info, titleDetails(raw));
    return {
      id: Number(id),
      seasons: seasons.sort((a, b) => a.number - b.number),
      info
    };
  }
  function num(v) {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  }
  // Only absolute http(s) artwork URLs are kept; anything else (paths, scripts) is dropped.
  function imageUrl(v) {
    const u = String(v || '').trim();
    return /^https?:\/\/[^\s"'<>]+$/i.test(u) ? u : '';
  }
  function ratingText(v) {
    const n = parseFloat(v);
    return Number.isFinite(n) && n > 0 ? (n > 10 ? n / 10 : n).toFixed(1) : '';
  }
  function list(v) {
    return String(v || '').split(',').map(x => x.trim()).filter(Boolean);
  }
  // Fields shared by get_vod_info and get_series_info (TMDB-backed panels fill most of them).
  function titleDetails(raw) {
    const backdrops = (Array.isArray(raw.backdrop_path) ? raw.backdrop_path : [raw.backdrop_path]).map(imageUrl).filter(Boolean);
    const trailer = /^[A-Za-z0-9_-]{6,20}$/.test(String(raw.youtube_trailer || '').trim()) ? String(raw.youtube_trailer).trim() : '';
    return {
      plot: String(raw.plot || raw.description || ''),
      genres: list(raw.genre),
      cast: list(raw.cast || raw.actors).slice(0, 20),
      directors: list(raw.director),
      released: String(raw.releasedate || raw.releaseDate || raw.release_date || ''),
      rating: ratingText(raw.rating),
      country: String(raw.country || ''),
      age: String(raw.mpaa_rating || raw.age || ''),
      poster: imageUrl(raw.cover_big || raw.movie_image || raw.cover),
      backdrops,
      trailer,
      runtimeMin: num(raw.episode_run_time) || 0,
      // TMDB id (cast photos, IMDb id for subtitles): tmdb_id/tmdb, or a themoviedb.org link some panels put in kinopoisk_url.
      tmdbId: tmdbIdOf(raw)
    };
  }
  function tmdbIdOf(raw) {
    const direct = String(raw.tmdb_id ?? raw.tmdb ?? '').trim();
    if (/^\d{1,9}$/.test(direct) && Number(direct) > 0) return Number(direct);
    const link = /themoviedb\.org\/(?:movie|tv)\/(\d{1,9})/.exec(String(raw.kinopoisk_url || ''));
    return link ? Number(link[1]) : 0;
  }
  function streamFacts(raw) {
    const a = raw && raw.audio || {};
    // Panels sometimes report a file's embedded cover art (png/mjpeg) as its video stream.
    const v = raw && raw.video && !/^(png|mjpeg|jpeg|bmp|gif|webp)$/i.test(String(raw.video.codec_name || '')) ? raw.video : {};
    return {
      width: num(v.width),
      height: num(v.height),
      videoCodec: String(v.codec_name || ''),
      colorTransfer: String(v.color_transfer || ''), // HDR hint (shell/hdr.js)
      audioCodec: String(a.codec_name || ''),
      channels: num(a.channels)
    };
  }
  function parseVod(id, data) {
    if (!data || typeof data !== 'object' || Array.isArray(data) || !data.info || typeof data.info !== 'object' || Array.isArray(data.info)) throw new Error('The server did not return valid movie details.');
    const raw = data.info;
    const secs = num(raw.duration_secs);
    return {
      id: Number(id),
      info: Object.assign(titleDetails(raw), {
        name: String(raw.name || data.movie_data && data.movie_data.name || ''),
        duration: String(raw.duration || ''),
        durationSecs: secs,
        runtimeMin: secs ? Math.round(secs / 60) : num(raw.episode_run_time)
      }, streamFacts(raw))
    };
  }
  // Account summary safe to show in the UI: never the username, password or stream URLs.
  function accountSummary(user, server, host) {
    let serverHost = '';
    try {
      serverHost = new URL(host).host;
    } catch {}
    const date = v => num(v) > 0 ? num(v) * 1000 : null;
    return {
      status: String(user.status || ''),
      trial: String(user.is_trial) === '1',
      expires: date(user.exp_date),
      created: date(user.created_at),
      activeConnections: num(user.active_cons),
      maxConnections: num(user.max_connections) || 1,
      formats: Array.isArray(user.allowed_output_formats) ? user.allowed_output_formats.map(String) : [],
      server: serverHost,
      timezone: String(server.timezone || ''),
      message: String(user.message || '')
    };
  }
  // Actions whose response is an object rather than a catalog list.
  const OBJECT_ACTIONS = ['get_series_info', 'get_vod_info', 'get_short_epg', 'get_simple_data_table'];
  function base64Text(value) {
    try {
      const bytes = Uint8Array.from(atob(String(value || '')), c => c.charCodeAt(0));
      return new TextDecoder().decode(bytes);
    } catch {
      return String(value || '');
    }
  }
  // Xtream EPG listings carry base64 titles/descriptions and epoch-second timestamps.
  function parseEpg(data) {
    if (!data || typeof data !== 'object' || !Array.isArray(data.epg_listings)) throw new Error('The server did not return valid guide data.');
    return data.epg_listings.map(e => ({
      title: base64Text(e.title),
      desc: base64Text(e.description),
      start: Number(e.start_timestamp),
      end: Number(e.stop_timestamp)
    })).filter(e => Number.isFinite(e.start) && Number.isFinite(e.end) && e.end > e.start).sort((a, b) => a.start - b.start);
  }
  function createClient(options = {}) {
    // Complete movie/series lists of large providers have taken over two minutes to download.
    const timeout = options.timeout || 300000;
    const epgTimeout = options.epgTimeout || EPG_TIMEOUT_MS;
    const unreachable = options.unreachable || (options.http ? 'Could not reach the provider or read a valid response.' : 'Could not reach the provider. Check provider CORS permissions, reachability, and HTTPS mixed-content restrictions.');
    async function api(creds, action, params = {}, signal, timeoutMs) {
      const limit = timeoutMs || timeout;
      const u = new URL('player_api.php', creds.host + '/');
      u.searchParams.set('username', creds.user);
      u.searchParams.set('password', creds.pass);
      if (action) u.searchParams.set('action', action);
      for (const [k, v] of Object.entries(params)) u.searchParams.set(k, String(v));
      const controller = new AbortController();
      let timer;
      let onAbort;
      let expired = false;
      const cancelled = () => new Error('Playlist import cancelled.');
      // Race native plugin calls as well as fetch/body reads: native HTTP may ignore AbortSignal.
      const abortPromise = new Promise((_, reject) => {
        onAbort = () => {
          controller.abort();
          reject(cancelled());
        };
        if (signal) {
          signal.addEventListener('abort', onAbort, {
            once: true
          });
          if (signal.aborted) onAbort();
        }
        timer = setTimeout(() => {
          expired = true;
          controller.abort();
          reject(new Error('The server took too long to respond.'));
        }, limit);
      });
      try {
        const work = (async () => {
          let data;
          if (options.download) {
            // Native download-to-file (Android): the body never passes through the Java heap.
            const r = await options.download({
              url: u.toString(),
              timeoutMs: limit,
              signal: controller.signal
            });
            if (r.status < 200 || r.status >= 300) throw new Error(`The server answered ${r.status}.`);
            data = r.data;
          } else if (options.http) {
            const r = await options.http.get({
              headers: {
                'User-Agent': (globalThis.__relayUserAgent && globalThis.__relayUserAgent()) || 'RelayTV/2.0'
              },
              url: u.toString(),
              connectTimeout: limit,
              readTimeout: limit,
              responseType: 'json'
            });
            if (r.status < 200 || r.status >= 300) throw new Error(`The server answered ${r.status}.`);
            data = typeof r.data === 'string' ? JSON.parse(r.data) : r.data;
          } else {
            const r = await (options.fetch || globalThis.fetch)(u.toString(), {
              signal: controller.signal,
              credentials: 'omit',
              cache: 'no-store'
            });
            if (!r.ok) throw new Error(`The server answered ${r.status}.`);
            try {
              data = await r.json();
            } catch (e) {
              if (controller.signal.aborted) throw e;
              throw new Error('The server did not return a valid Xtream Codes response.');
            }
          }
          return data;
        })();
        const data = await Promise.race([work, abortPromise]);
        if (signal && signal.aborted) throw cancelled();
        if (action && !OBJECT_ACTIONS.includes(action) && (!Array.isArray(data) || data.some(x => !x || typeof x !== 'object' || Array.isArray(x)))) throw new Error('The server did not return a valid catalog list.');
        return data;
      } catch (e) {
        if (signal && signal.aborted) throw cancelled();
        if (expired) throw new Error('The server took too long to respond.');
        if (/^The server|^Playlist/.test(e.message)) throw e;
        throw new Error(unreachable);
      } finally {
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onAbort);
      }
    }
    async function authenticate(creds, signal, timeoutMs) {
      const info = await api(creds, '', {}, signal, timeoutMs);
      const user = info && info.user_info;
      if (!user || String(user.auth) !== '1') throw new Error('Invalid username or password.');
      if (user.status && user.status !== 'Active') throw new Error(`This account is ${String(user.status).toLowerCase()}.`);
      return {
        user,
        server: info.server_info || {}
      };
    }
    const num = (v, d = 0) => {
      const n = Number(v);
      return Number.isFinite(n) ? n : d;
    };
    async function importCatalog(creds, name, signal) {
      const {
        user,
        server
      } = await authenticate(creds, signal);
      const [liveCategories, liveStreams, vodCategories, seriesCategories] = await Promise.all([api(creds, 'get_live_categories', {}, signal), api(creds, 'get_live_streams', {}, signal), api(creds, 'get_vod_categories', {}, signal), api(creds, 'get_series_categories', {}, signal)]);
      const [vodAll, seriesAll] = await Promise.all([api(creds, 'get_vod_streams', {}, signal), api(creds, 'get_series', {}, signal)]);
      const catalog = {
        version: 1,
        importedAt: new Date().toISOString(),
        playlist: {
          name: String(name || server.url || creds.host.replace(/^https?:\/\//, '')),
          host: creds.host
        },
        account: {
          status: user.status,
          expires: user.exp_date ? Number(user.exp_date) * 1000 : null,
          maxConnections: num(user.max_connections, 1),
          formats: user.allowed_output_formats || ['ts']
        },
        counts: {
          live: liveStreams.length,
          movies: vodAll.length,
          series: seriesAll.length
        },
        liveCategories: liveCategories.map(c => ({
          id: String(c.category_id),
          name: String(c.category_name).trim()
        })),
        liveStreams: liveStreams.map(s => ({
          id: num(s.stream_id),
          name: String(s.name || ''),
          cat: String(s.category_id),
          icon: s.stream_icon || '',
          epg: s.epg_channel_id || '',
          num: num(s.num),
          archive: String(s.tv_archive) === '1'
        })),
        vodCategories: vodCategories.map(c => ({
          id: String(c.category_id),
          name: String(c.category_name).trim()
        })),
        seriesCategories: seriesCategories.map(c => ({
          id: String(c.category_id),
          name: String(c.category_name).trim()
        })),
        movies: vodAll.map(m => ({
          id: num(m.stream_id),
          name: String(m.name || '').trim(),
          cat: String(m.category_id),
          rating: m.rating ? String(m.rating) : '',
          icon: m.stream_icon || '',
          ext: m.container_extension || 'mp4',
          added: num(m.added)
        })),
        series: seriesAll.map(s => ({
          id: num(s.series_id),
          name: String(s.name || '').trim(),
          cat: String(s.category_id),
          rating: s.rating ? String(s.rating) : '',
          icon: String(s.cover || ''),
          added: num(s.last_modified),
          genre: String(s.genre || ''),
          plot: String(s.plot || ''),
          year: s.releaseDate ? String(s.releaseDate).slice(0, 4) : ''
        }))
      };
      return catalog;
    }
    return {
      importCatalog,
      account: authenticate,
      // Unlike authenticate(), an expired/disabled account still answers with its status.
      accountSummary: async (creds, signal, timeoutMs) => {
        const info = await api(creds, '', {}, signal, timeoutMs);
        const user = info && info.user_info;
        if (!user || String(user.auth) !== '1') throw new Error('Invalid username or password.');
        return accountSummary(user, info.server_info || {}, creds.host);
      },
      vod: async (creds, id, signal) => parseVod(id, await api(creds, 'get_vod_info', {
        vod_id: id
      }, signal)),
      series: async (creds, id, signal) => parseSeries(id, await api(creds, 'get_series_info', {
        series_id: id
      }, signal)),
      // The short EPG of some panels starts hours ahead of the current programme; the full-day table
      // costs the same single request per channel and includes what is on now.
      shortEpg: async (creds, streamId, limit, signal) => parseEpg(await api(creds, 'get_simple_data_table', {
        stream_id: Number(streamId)
      }, signal, epgTimeout))
    };
  }
  // Short-EPG lookups shared by every platform: one request per channel, limited concurrency,
  // results cached until the cache is replaced (a new account) or expires.
  const EPG_LIMIT = 12; // programmes per channel: enough to fill most of the day's guide
  // Providers rate-limit guide lookups (HTTP 503 and stalls were observed above ~6 in flight).
  const EPG_CONCURRENCY = 2;
  const EPG_TIMEOUT_MS = 12000;
  const EPG_TTL_MS = 15 * 60 * 1000;
  function createEpgCache(fetchOne, options = {}) {
    const ttl = options.ttl || EPG_TTL_MS;
    const now = options.now || (() => Date.now());
    const entries = new Map();
    // One queue for the whole account: concurrent get() calls never exceed EPG_CONCURRENCY in flight.
    const queue = [];
    let running = 0;
    function pump() {
      while (running < EPG_CONCURRENCY && queue.length) {
        const job = queue.shift();
        running++;
        Promise.resolve().then(() => fetchOne(job.id, EPG_LIMIT)).then(job.resolve, job.reject).then(() => {
          running--;
          pump();
        });
      }
    }
    function lookup(id) {
      const cached = entries.get(id);
      if (cached && cached.expires >= now()) return cached.promise;
      const entry = { expires: now() + ttl, promise: null };
      // A failed lookup answers `null` (unknown, unlike an empty guide) and is not cached, so a later request retries it.
      entry.promise = new Promise((resolve, reject) => queue.push({ id, resolve, reject })).then(data => {
        entry.bytes = new TextEncoder().encode(JSON.stringify(data)).byteLength;
        return data;
      }).catch(err => {
        if (entries.get(id) === entry) entries.delete(id);
        if (typeof console !== 'undefined' && console.warn) console.warn('[provider] guide lookup failed for channel', id, err && err.message);
        return null;
      });
      entries.set(id, entry);
      pump();
      return entry.promise;
    }
    async function get(ids) {
      const unique = [...new Set(ids.map(Number).filter(id => Number.isSafeInteger(id) && id > 0))];
      const results = {};
      await Promise.all(unique.map(async id => { results[id] = await lookup(id); }));
      return results;
    }
    return { get, clear: () => entries.clear(), size: () => [...entries.values()].reduce((bytes, entry) => bytes + (entry.bytes || 0), 0) };
  }
  function summary(catalog) {
    return {
      libraryId: catalog.libraryId || '',
      replacesLibrary: !!catalog.replacesLibrary,
      playlist: catalog.playlist,
      counts: catalog.counts,
      account: catalog.account,
      importedAt: catalog.importedAt,
      line: ['plex', 'jellyfin', 'emby'].includes(catalog.playlist.kind) ? `${fmt(catalog.counts.movies)} movies · ${fmt(catalog.counts.series)} series` : `${fmt(catalog.counts.live)} channels · ${fmt(catalog.counts.series)} series · ${fmt(catalog.counts.movies)} movies`
    };
  }
  const fmt = n => Number(n).toLocaleString('en-US');
  function validCatalog(catalog) {
    if (!catalog || catalog.version !== 1 || !catalog.playlist || typeof catalog.playlist.name !== 'string') return false;
    if (!catalog.counts || !['live', 'movies', 'series'].every(key => Number.isFinite(catalog.counts[key]) && catalog.counts[key] >= 0)) return false;
    const categories = ['liveCategories', 'vodCategories', 'seriesCategories'];
    if (!categories.every(key => Array.isArray(catalog[key]) && catalog[key].every(c => c && typeof c.id === 'string' && typeof c.name === 'string'))) return false;
    // Lists must be complete: earlier builds cached category samples next to the full counts.
    const lists = { liveStreams: 'live', movies: 'movies', series: 'series' };
    return Object.entries(lists).every(([key, count]) => Array.isArray(catalog[key]) && catalog[key].length === catalog.counts[count] && catalog[key].every(s => s && typeof s.name === 'string' && Number.isFinite(s.id) && typeof s.cat === 'string'));
  }
  function streamUrl(creds, kind, id, ext) {
    if (!creds || !['live', 'movie', 'series'].includes(kind) || !Number.isSafeInteger(Number(id)) || Number(id) <= 0) return null;
    return `${creds.host}/${kind}/${encodeURIComponent(creds.user)}/${encodeURIComponent(creds.pass)}/${Number(id)}.${kind === 'live' ? ext === 'm3u8' ? 'm3u8' : 'ts' : extension(ext)}`;
  }
  return {
    normalizeConnection,
    createClient,
    parseSeries,
    parseVod,
    accountSummary,
    validCatalog,
    summary,
    streamUrl,
    extension,
    parseEpg,
    createEpgCache
  };
});
