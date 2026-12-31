// Plex: sign-in with a short code at plex.tv/link, choosing one of the account's servers, its library,
// title details and the address of the original file. A server is reached at home, over the internet or
// through Plex's own relay; the first address that answers is used.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./media-common.js'));
  else root.RelayMediaPlex = factory(root.RelayMediaCommon);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (M) {
  'use strict';
  const LABEL = 'Plex', LINK = 'https://plex.tv/link';
  const TYPE = { movie: 1, show: 2, episode: 4 };
  const VERIFIED_MS = 5 * 60 * 1000;
  const PROBE_TIMEOUT_MS = 6000, REMOTE_DELAY_MS = 900, RELAY_DELAY_MS = 2500; // home first, Plex's slow relay last
  const PASS_NEEDED = 'Plex refused to play this away from home. Watching remotely in other apps needs a Plex Pass or a Remote Watch Pass. On the same network as your server it plays without one.';

  const httpAddress = (v) => { try { const u = new URL(String(v || '')); return /^https?:$/.test(u.protocol) && u.hostname ? u.origin + u.pathname.replace(/\/+$/, '') : ''; } catch { return ''; } };
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function create(call, account) {
    const ACCOUNT = account || 'https://plex.tv/api/v2';
    const pending = new Map(); // sign-ins waiting for their code; tokens stay in here
    const reached = new Map(); // server id -> { uri, at }: an address that proved to be this server
    const locating = new Map(); // server id -> the search under way

    function headers(clientId, token) {
      return { 'X-Plex-Client-Identifier': clientId, 'X-Plex-Product': M.PRODUCT, 'X-Plex-Version': M.VERSION, 'X-Plex-Device-Name': M.PRODUCT, ...(token ? { 'X-Plex-Token': token } : {}) };
    }
    // ---- signing in ----------------------------------------------------------------------------------
    async function start(clientId) {
      const pin = await call(LABEL, { method: 'POST', url: `${ACCOUNT}/pins?strong=false`, headers: headers(clientId), timeout: M.SHORT_TIMEOUT_MS });
      if (!pin.id || !pin.code) throw M.failure('Plex did not give a sign-in code. Try again.', 'invalid');
      const key = String(pin.id);
      pending.set(key, { clientId, until: Date.now() + M.number(pin.expiresIn || 900) * 1000, servers: null });
      return { id: key, code: String(pin.code).toUpperCase(), url: LINK, expiresIn: M.number(pin.expiresIn || 900) };
    }
    function addressesOf(server) {
      return (server.connections || []).flatMap((c) => {
        const uri = httpAddress(c.uri), rank = c.relay ? 2 : c.local ? 0 : 1;
        // Some routers block the names Plex gives home addresses; the plain address still answers.
        const plain = c.local && !c.relay && !server.httpsRequired && c.address && !c.IPv6 ? httpAddress(`http://${c.address}:${c.port}`) : '';
        return [{ uri, rank }, { uri: plain, rank }].filter((a) => a.uri);
      }).filter((a, i, all) => all.findIndex((b) => b.uri === a.uri) === i).sort((a, b) => a.rank - b.rank).slice(0, 12);
    }
    async function poll(key) {
      const p = pending.get(String(key));
      if (!p || Date.now() > p.until) { pending.delete(String(key)); throw M.failure('The code has expired. Start again for a new one.', 'expired'); }
      if (!p.servers) {
        let pin;
        try { pin = await call(LABEL, { url: `${ACCOUNT}/pins/${encodeURIComponent(key)}`, headers: headers(p.clientId), timeout: M.SHORT_TIMEOUT_MS }); }
        catch (err) { if (err.code === 404) throw M.failure('The code has expired. Start again for a new one.', 'expired'); if (err.code === 'unreachable') return { ready: false }; throw err; }
        if (!pin.authToken) return { ready: false };
        const list = await call(LABEL, { url: `${ACCOUNT}/resources?includeHttps=1&includeRelay=1`, headers: headers(p.clientId, pin.authToken), timeout: M.SHORT_TIMEOUT_MS });
        p.servers = (Array.isArray(list) ? list : []).filter((r) => String(r.provides || '').split(',').includes('server') && r.accessToken && r.clientIdentifier)
          .map((r) => ({ id: String(r.clientIdentifier), name: String(r.name || 'Plex server'), owned: !!r.owned, token: String(r.accessToken), addresses: addressesOf(r) }));
        if (!p.servers.length) { pending.delete(String(key)); throw M.failure('This Plex account has no media server.', 'empty'); }
      }
      return { ready: true, servers: p.servers.map((s) => ({ id: s.id, name: s.name, owned: s.owned })) };
    }
    function finish(input) {
      const p = pending.get(String(input.pin)), server = p && p.servers && p.servers.find((s) => s.id === String(input.server));
      if (!server) throw M.failure('Sign in to Plex again to choose a server.', 'expired');
      return { kind: 'plex', host: 'plex://' + server.id, user: '', token: server.token, userId: '', deviceId: p.clientId, serverName: server.name, addresses: server.addresses };
    }

    // ---- reaching the server -------------------------------------------------------------------------
    /**
     * The server's address on this network. Nothing carrying the token is sent anywhere that has not first
     * proved to be this server: a home address belongs to another machine on another network.
     */
    async function locate(creds, signal) {
      const known = reached.get(creds.host);
      if (known && Date.now() - known.at < VERIFIED_MS) return known.uri;
      if (!locating.has(creds.host)) locating.set(creds.host, search(creds, known, signal).finally(() => locating.delete(creds.host)));
      return locating.get(creds.host);
    }
    async function search(creds, known, signal) {
      const id = creds.host.replace('plex://', '');
      const attempt = async ({ uri, rank }) => {
        if (rank) await wait(rank === 1 ? REMOTE_DELAY_MS : RELAY_DELAY_MS);
        const answer = await call(LABEL, { url: `${uri}/identity`, headers: headers(creds.deviceId), signal, timeout: PROBE_TIMEOUT_MS });
        if (String((answer.MediaContainer || {}).machineIdentifier) !== id) throw M.failure('Another server answered.', 'invalid'); // never send the token to it
        return uri;
      };
      const found = (uri) => { reached.set(creds.host, { uri, at: Date.now() }); return uri; };
      // The address in use is kept while it still answers, so a film's address does not change while it plays.
      if (known) { try { return found(await attempt({ uri: known.uri, rank: 0 })); } catch { reached.delete(creds.host); } }
      try { return found(await Promise.any(creds.addresses.map(attempt))); }
      catch { if (signal && signal.aborted) throw M.failure('Playlist import cancelled.', 'cancelled'); throw M.failure('Could not reach your Plex server. Check that it is running and that remote access is on if you are away from home.', 'unreachable'); }
    }
    const baseOf = (creds) => (reached.get(creds.host) || {}).uri || '';
    async function get(creds, path, signal) {
      const at = async () => (await call(LABEL, { url: (await locate(creds, signal)) + path, headers: headers(creds.deviceId, creds.token), signal })).MediaContainer || {};
      try { return await at(); }
      catch (err) { if (err.code !== 'unreachable') throw err; reached.delete(creds.host); return at(); } // moved to another network
    }
    const art = (path) => (/^\/[^\s"'<>\\]+$/.test(String(path || '')) ? M.ART + path : '');
    const tags = (list) => (list || []).map((t) => String(t.tag || '')).filter(Boolean);
    const partOf = (x) => { const media = (x.Media || [])[0] || {}; return { media, part: (media.Part || [])[0] || {} }; };
    const rated = (x) => M.rating(x.audienceRating || x.rating);

    // ---- library -------------------------------------------------------------------------------------
    async function section(creds, key, type, signal) {
      return M.readAll(async (start, size) => {
        const c = await get(creds, `/library/sections/${encodeURIComponent(key)}/all?type=${type}&X-Plex-Container-Start=${start}&X-Plex-Container-Size=${size}`, signal);
        return { items: c.Metadata || [], total: M.number(c.totalSize === undefined ? c.size : c.totalSize) };
      });
    }
    const common = (x, cat) => ({ id: M.idOf(x.ratingKey), cat, rating: rated(x), icon: art(x.thumb), added: M.number(x.addedAt), genre: tags(x.Genre).join(', '), plot: String(x.summary || ''), year: x.year ? String(x.year) : '' });
    const refsOf = (list) => Object.fromEntries(list.map((x) => [M.idOf(x.ratingKey), partOf(x).part.key]).filter(([id, key]) => id && key));
    async function importCatalog(creds, name, signal) {
      await locate(creds, signal);
      const sections = ((await get(creds, '/library/sections', signal)).Directory || []).filter((d) => d.type === 'movie' || d.type === 'show');
      const read = (type, kind) => Promise.all(sections.filter((d) => d.type === type).map(async (d) => ({ cat: String(d.key), name: String(d.title || 'Library'), list: await section(creds, d.key, TYPE[kind], signal) })));
      const [films, shows, episodes] = await Promise.all([read('movie', 'movie'), read('show', 'show'), read('show', 'episode')]);
      const movies = M.unique(films.flatMap((s) => s.list.filter((x) => partOf(x).part.key).map((x) => ({ ...common(x, s.cat), name: M.withYear(x.title, x.year), ext: M.extensionOf(partOf(x).part.container || partOf(x).media.container, partOf(x).part.key) }))));
      const series = M.unique(shows.flatMap((s) => s.list.map((x) => ({ ...common(x, s.cat), name: String(x.title || '').trim() }))));
      const cats = (list) => list.filter((s) => s.list.length).map((s) => ({ id: s.cat, name: s.name }));
      return M.catalog(creds, name, { movies, series, vodCategories: cats(films), seriesCategories: cats(shows), refs: { ...refsOf(films.flatMap((s) => s.list)), ...refsOf(episodes.flatMap((s) => s.list)) } });
    }
    function details(x) {
      const tmdb = (x.Guid || []).map((g) => (/^tmdb:\/\/(\d{1,9})$/.exec(String(g.id)) || [])[1]).find(Boolean);
      return {
        name: String(x.title || ''), plot: String(x.summary || ''), genres: tags(x.Genre), cast: tags(x.Role).slice(0, 20), directors: tags(x.Director), released: String(x.originallyAvailableAt || ''), rating: rated(x),
        country: tags(x.Country).join(', '), age: String(x.contentRating || ''), poster: art(x.thumb), backdrops: [art(x.art)].filter(Boolean), trailer: '', runtimeMin: Math.round(M.number(x.duration) / 60000), tmdbId: tmdb ? Number(tmdb) : 0,
      };
    }
    async function title(creds, id, signal) {
      const x = ((await get(creds, `/library/metadata/${Number(id)}?includeGuids=1`, signal)).Metadata || [])[0];
      if (!x) throw M.failure('This title is no longer on the server. Refresh the playlist.', 404);
      return x;
    }
    async function vod(creds, ref, id, signal) {
      const x = await title(creds, id, signal), { media, part } = partOf(x), length = Math.round(M.number(x.duration) / 1000), video = (part.Stream || []).find((s) => s.streamType === 1) || {};
      return { id: Number(id), info: { ...details(x), duration: M.clock(length), durationSecs: length, width: M.number(media.width), height: M.number(media.height), videoCodec: String(media.videoCodec || ''), colorTransfer: String(video.colorTrc || ''), audioCodec: String(media.audioCodec || ''), channels: M.number(media.audioChannels) } };
    }
    async function series(creds, ref, id, signal) {
      const at = `/library/metadata/${Number(id)}`;
      const [x, seasons, leaves] = await Promise.all([title(creds, id, signal), get(creds, at + '/children', signal), get(creds, at + '/allLeaves', signal)]);
      const list = (leaves.Metadata || []).filter((e) => partOf(e).part.key);
      const rows = list.map((e, i) => ({
        id: M.idOf(e.ratingKey), season: M.number(e.parentIndex), number: e.index === undefined ? i + 1 : M.number(e.index), title: String(e.title || `Episode ${i + 1}`), ext: M.extensionOf(partOf(e).part.container || partOf(e).media.container, partOf(e).part.key),
        duration: M.clock(Math.round(M.number(e.duration) / 1000)), durationSecs: Math.round(M.number(e.duration) / 1000), plot: String(e.summary || ''), image: art(e.thumb), rating: rated(e), released: String(e.originallyAvailableAt || ''),
      }));
      const meta = (seasons.Metadata || []).filter((s) => s.index !== undefined).map((s) => ({ number: M.number(s.index), name: String(s.title || ''), overview: String(s.summary || ''), cover: art(s.thumb), airDate: '' }));
      return { detail: { id: Number(id), seasons: M.seasonsOf(meta, rows), info: details(x) }, refs: refsOf(list) };
    }
    const tokenOf = (creds) => 'X-Plex-Token=' + encodeURIComponent(creds.token);
    function streamUrl(creds, ref) { return /^\/library\/parts\/[^\s?#]+$/.test(String(ref)) && baseOf(creds) ? `${baseOf(creds)}${ref}?${tokenOf(creds)}` : null; }
    function artUrl(creds, path, width) {
      const w = width || 480;
      return baseOf(creds) && /^\/[^\s"'<>\\]+$/.test(path) ? `${baseOf(creds)}/photo/:/transcode?width=${w}&height=${Math.round(w * 1.5)}&minSize=1&url=${encodeURIComponent(path)}&${tokenOf(creds)}` : '';
    }
    const check = (creds, signal) => get(creds, '/identity', signal);
    /** The network changed: prove the address again before the next request. */
    const recheck = () => reached.forEach((r, host) => reached.set(host, { ...r, at: 0 }));
    return Object.freeze({ start, poll, finish, locate, recheck, importCatalog, vod, series, streamUrl, artUrl, check });
  }
  return Object.freeze({ create, PASS_NEEDED });
});
