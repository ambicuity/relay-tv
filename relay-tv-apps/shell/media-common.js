// Shared by the media-server clients (Jellyfin, Emby, Plex): requests with a time limit and messages a
// viewer can act on, lists read page by page, and the small conversions into the app's catalog shape.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RelayMediaCommon = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const PRODUCT = 'Relay TV', VERSION = '2.0';
  const LIST_TIMEOUT_MS = 60000, SHORT_TIMEOUT_MS = 15000;
  const PAGE = 400, PARALLEL_PAGES = 3, MAX_ITEMS = 200000;
  // Artwork of a server that wants the token on every picture is kept as this scheme plus its path, so
  // nothing that is saved (library, Continue Watching, backups) carries the token.
  const ART = 'relay-art:';

  const failure = (message, code) => Object.assign(new Error(message), { code });
  const cancelled = () => failure('Playlist import cancelled.', 'cancelled');

  /**
   * `send({ method, url, headers, body, signal, timeout })` resolves { status, data }. Returns
   * call(label, options): the answer's data, or an error with a `code` (cancelled, unreachable, or the status).
   */
  function createCaller(send) {
    return async function call(label, options) {
      const timeout = options.timeout || LIST_TIMEOUT_MS, controller = new AbortController(), signal = options.signal;
      if (signal && signal.aborted) throw cancelled();
      let timer, onAbort;
      // Raced as well as aborted: the phones' native HTTP ignores AbortSignal.
      const stopped = new Promise((_, reject) => {
        onAbort = () => { controller.abort(); reject(cancelled()); };
        if (signal) signal.addEventListener('abort', onAbort, { once: true });
        timer = setTimeout(() => { controller.abort(); reject(failure(`The ${label} server took too long to respond.`, 'unreachable')); }, timeout);
      });
      let answer;
      try {
        answer = await Promise.race([send({ method: options.method || 'GET', url: options.url, headers: { Accept: 'application/json', ...options.headers }, body: options.body, signal: controller.signal, timeout, raw: options.expect === 'none' }), stopped]);
      } catch (err) {
        if (err && err.code) throw err;
        throw failure(`Could not reach the ${label} server. Check its address, that it is running, and that this device can connect to it.`, 'unreachable');
      } finally {
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onAbort);
      }
      if (answer.status === 401) throw failure(options.unauthorized || `The ${label} sign-in has ended. Add this playlist again to sign in.`, 401);
      if (answer.status < 200 || answer.status >= 300) throw failure(`The ${label} server answered ${answer.status}.`, answer.status);
      if (options.expect !== 'none' && (!answer.data || typeof answer.data !== 'object')) throw failure(`This address did not answer like a ${label} server.`, 'invalid');
      return answer.data;
    };
  }

  /** Reads a whole list: `read(start, size)` resolves { items, total }; a server may answer with fewer than asked. */
  async function readAll(read, size = PAGE) {
    const first = await read(0, size), total = Math.min(first.total, MAX_ITEMS), pages = [first.items];
    const starts = [];
    for (let at = first.items.length; first.items.length && at < total; at += first.items.length) starts.push(at);
    let next = 0;
    const worker = async () => { while (next < starts.length) { const i = next++; pages[i + 1] = (await read(starts[i], size)).items; } };
    await Promise.all(Array.from({ length: Math.min(PARALLEL_PAGES, starts.length) }, worker));
    return pages.flat();
  }

  /** The app's numeric id of a server id: itself when it is a number, otherwise its first 52 bits. */
  function idOf(serverId) {
    const s = String(serverId || '');
    if (/^\d{1,15}$/.test(s)) return Number(s);
    const hex = s.replace(/-/g, '').toLowerCase();
    return /^[0-9a-f]{16,}$/.test(hex) ? parseInt(hex.slice(0, 13), 16) || 1 : 0;
  }
  /** One file extension from a container name ("mov,mp4,m4a") or, without one, from a file path. */
  function extensionOf(container, path) {
    const names = String(container || '').toLowerCase().split(',').map((x) => x.trim()).filter(Boolean);
    const name = names.includes('mp4') ? 'mp4' : names[0] || (/\.([a-z0-9]{2,5})$/i.exec(String(path || '')) || [])[1] || 'mp4';
    const known = { matroska: 'mkv', webm: 'webm', mpegts: 'ts', mpeg: 'mpg' }[name] || name;
    return /^[a-z0-9]{1,12}$/.test(known.toLowerCase()) ? known.toLowerCase() : 'mp4';
  }
  const rating = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n.toFixed(1) : ''; };
  const number = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
  const withYear = (name, year) => { const n = String(name || '').trim(); return year && !/\(\d{4}\)\s*$/.test(n) ? `${n} (${year})` : n; };
  function clock(seconds) {
    if (!seconds) return '';
    const two = (n) => String(Math.floor(n)).padStart(2, '0');
    return `${two(seconds / 3600)}:${two((seconds / 60) % 60)}:${two(seconds % 60)}`;
  }
  /** Season number → its episodes, in the shape parseSeries() of shell/provider-client.js returns. */
  function seasonsOf(seasons, episodes) {
    const numbers = [...new Set(episodes.map((e) => e.season))].sort((a, b) => a - b);
    return numbers.map((n) => {
      const meta = seasons.find((s) => s.number === n) || {};
      return { number: n, name: meta.name || (n ? `Season ${n}` : 'Specials'), overview: meta.overview || '', cover: meta.cover || '', airDate: meta.airDate || '', episodes: episodes.filter((e) => e.season === n).sort((a, b) => a.number - b.number || a.id - b.id) };
    });
  }
  /** The catalog every part of the app reads (validCatalog() in shell/provider-client.js). */
  function catalog(creds, name, parts) {
    return {
      version: 1, importedAt: new Date().toISOString(),
      playlist: { name: String(name || '').trim().slice(0, 80) || creds.serverName || 'My library', host: creds.host, kind: creds.kind, server: creds.serverName || '' },
      account: { status: 'Active', expires: null, maxConnections: 0, formats: [], kind: creds.kind },
      counts: { live: 0, movies: parts.movies.length, series: parts.series.length },
      liveCategories: [], liveStreams: [], vodCategories: parts.vodCategories, seriesCategories: parts.seriesCategories,
      movies: parts.movies, series: parts.series, refs: parts.refs,
    };
  }
  /** Titles without a usable id, and repeats of one that sits in two libraries, are left out. */
  function unique(entries) { const seen = new Set(); return entries.filter((e) => e.id > 0 && !seen.has(e.id) && seen.add(e.id)); }

  return Object.freeze({ PRODUCT, VERSION, SHORT_TIMEOUT_MS, ART, failure, createCaller, readAll, idOf, extensionOf, rating, number, withYear, clock, seasonsOf, catalog, unique });
});
