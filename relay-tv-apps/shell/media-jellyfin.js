// Jellyfin and Emby: sign-in, the library, title details and the address of the original file. The two
// servers share one API; they differ in the base path, how the token is sent and where the user id goes.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./media-common.js'));
  else root.RelayMediaJellyfin = factory(root.RelayMediaCommon);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (M) {
  'use strict';
  const LABEL = { jellyfin: 'Jellyfin', emby: 'Emby' };
  const EPISODE_PAGE = 2000; // ids only
  const DEFAULT_PORT = 8096, TICKS = 10000000;
  const LIBRARIES = { movies: 'Movie', homevideos: 'Movie,Video', tvshows: 'Series', '': 'Movie,Series' };

  /** A typed or pasted address: no scheme means a home server on its usual port; the web page's path is dropped. */
  function serverAddress(value, label) {
    const raw = String(value || '').trim(), bad = () => M.failure(`Enter the address of your ${label} server, for example http://192.168.1.10:${DEFAULT_PORT}.`, 'address');
    if (!raw || (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) && !/^https?:\/\//i.test(raw))) throw bad();
    let url;
    try { url = new URL(/^https?:\/\//i.test(raw) ? raw : 'http://' + raw); } catch { throw bad(); }
    if (!url.hostname || url.username || url.password) throw bad();
    if (!/^https?:\/\//i.test(raw) && !url.port && !/^[^/]+:\d+/.test(raw)) url.port = String(DEFAULT_PORT);
    return `${url.protocol}//${url.host}${url.pathname.replace(/\/web(\/.*)?$/i, '').replace(/\/+$/, '')}`;
  }
  const baseOf = (creds) => (creds.kind === 'emby' && !/\/emby$/i.test(creds.host) ? creds.host + '/emby' : creds.host);
  function headersOf(creds) {
    const fields = { Client: M.PRODUCT, Device: M.PRODUCT, DeviceId: creds.deviceId, Version: M.VERSION };
    const list = Object.entries(fields).map(([k, v]) => `${k}="${encodeURIComponent(v)}"`);
    if (creds.kind === 'emby') return { Authorization: 'Emby ' + list.join(', '), ...(creds.token ? { 'X-Emby-Token': creds.token } : {}) };
    return { Authorization: 'MediaBrowser ' + list.concat(creds.token ? [`Token="${encodeURIComponent(creds.token)}"`] : []).join(', ') };
  }
  const query = (params) => Object.entries(params).filter(([, v]) => v !== '' && v !== undefined).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');

  function create(call) {
    const get = (creds, path, params, options) => call(LABEL[creds.kind], { url: `${baseOf(creds)}${path}${params ? '?' + query(params) : ''}`, headers: headersOf(creds), ...options });
    const items = (creds, params, options) => get(creds, creds.kind === 'emby' ? `/Users/${creds.userId}/Items` : '/Items', creds.kind === 'emby' ? params : { userId: creds.userId, ...params }, options);

    async function signIn(input, signal) {
      const host = serverAddress(input.url, LABEL[input.type]), user = String(input.user || '').trim();
      if (!user) throw M.failure('Enter your username.', 'user');
      const info = await call(LABEL[input.type], { url: `${host}/System/Info/Public`, signal, timeout: M.SHORT_TIMEOUT_MS });
      if (!info.Id) throw M.failure(`This address did not answer like a ${LABEL[input.type]} server.`, 'invalid');
      // The other one of the two was chosen: they look alike, and the server knows which it is.
      const kind = /jellyfin/i.test(String(info.ProductName || '')) ? 'jellyfin' : 'emby';
      const creds = { kind, host, user, deviceId: input.deviceId };
      const answer = await call(LABEL[kind], {
        method: 'POST', url: `${baseOf(creds)}/Users/AuthenticateByName`, headers: { ...headersOf(creds), 'Content-Type': 'application/json' },
        body: { Username: user, Pw: String(input.pass || '') }, unauthorized: 'The username or password is not right.', signal, timeout: M.SHORT_TIMEOUT_MS,
      });
      if (!answer.AccessToken || !answer.User || !answer.User.Id) throw M.failure(`The ${LABEL[kind]} server did not accept the sign-in.`, 'invalid');
      return { ...creds, token: String(answer.AccessToken), userId: String(answer.User.Id), serverName: String(info.ServerName || '') };
    }

    const image = (creds, id, type, tag, size) => (id && tag ? `${baseOf(creds)}/Items/${id}/Images/${type}?maxWidth=${size}&quality=90&tag=${encodeURIComponent(tag)}` : '');
    const poster = (creds, x) => image(creds, x.Id, 'Primary', x.ImageTags && x.ImageTags.Primary, 480);
    const seconds = (x) => Math.round(M.number(x.RunTimeTicks) / TICKS);
    const added = (x) => Math.floor((Date.parse(x.DateCreated || '') || 0) / 1000);
    const common = (creds, x, cat) => ({ id: M.idOf(x.Id), cat, rating: M.rating(x.CommunityRating), icon: poster(creds, x), added: added(x), genre: (x.Genres || []).join(', '), plot: String(x.Overview || ''), year: x.ProductionYear ? String(x.ProductionYear) : '' });

    async function library(creds, view, types, signal) {
      return M.readAll(async (StartIndex, Limit) => {
        const page = await items(creds, { ParentId: view.Id, Recursive: true, IncludeItemTypes: types, StartIndex, Limit, SortBy: 'SortName', SortOrder: 'Ascending', EnableUserData: false, Fields: 'Overview,Genres,DateCreated,Container,Path' }, { signal });
        return { items: page.Items || [], total: M.number(page.TotalRecordCount) };
      });
    }
    /** Episode ids: the app plays an episode by number long after its series page was open. */
    async function episodeIds(creds, signal) {
      if (creds.kind === 'emby') return []; // Emby's own ids are numbers already
      return M.readAll(async (StartIndex, Limit) => {
        const page = await items(creds, { Recursive: true, IncludeItemTypes: 'Episode', StartIndex, Limit, EnableImages: false, EnableUserData: false }, { signal });
        return { items: (page.Items || []).map((x) => x.Id), total: M.number(page.TotalRecordCount) };
      }, EPISODE_PAGE);
    }
    async function importCatalog(creds, name, signal) {
      const views = ((await get(creds, `/Users/${creds.userId}/Views`, null, { signal })).Items || []).filter((v) => LIBRARIES[String(v.CollectionType || '')]);
      const [lists, episodes] = await Promise.all([
        Promise.all(views.map((v) => library(creds, v, LIBRARIES[String(v.CollectionType || '')], signal))), episodeIds(creds, signal),
      ]);
      const all = lists.flatMap((list, i) => list.map((x) => ({ x, cat: String(views[i].Id) })));
      const movies = M.unique(all.filter(({ x }) => x.Type !== 'Series').map(({ x, cat }) => ({ ...common(creds, x, cat), name: M.withYear(x.Name, x.ProductionYear), ext: M.extensionOf(x.Container, x.Path) })));
      const series = M.unique(all.filter(({ x }) => x.Type === 'Series').map(({ x, cat }) => ({ ...common(creds, x, cat), name: String(x.Name || '').trim() })));
      const has = (list) => views.filter((v) => list.some((e) => e.cat === String(v.Id))).map((v) => ({ id: String(v.Id), name: String(v.Name || 'Library') }));
      return M.catalog(creds, name, { movies, series, vodCategories: has(movies), seriesCategories: has(series), refs: refsOf(all.map(({ x }) => x.Id).concat(episodes)) });
    }
    function refsOf(ids) { return Object.fromEntries(ids.filter((id) => String(M.idOf(id)) !== String(id)).map((id) => [M.idOf(id), String(id)])); }

    function details(creds, x) {
      const people = (type) => (x.People || []).filter((p) => p.Type === type).map((p) => String(p.Name));
      const trailer = (x.RemoteTrailers || []).map((t) => (/(?:v=|youtu\.be\/)([\w-]{6,20})/.exec(String(t.Url || '')) || [])[1]).find(Boolean);
      const tmdb = Object.entries(x.ProviderIds || {}).find(([k]) => /^tmdb$/i.test(k));
      return {
        name: String(x.Name || ''), plot: String(x.Overview || ''), genres: (x.Genres || []).map(String), cast: people('Actor').slice(0, 20), directors: people('Director'),
        released: String(x.PremiereDate || '').slice(0, 10), rating: M.rating(x.CommunityRating), country: (x.ProductionLocations || []).join(', '), age: String(x.OfficialRating || ''),
        poster: poster(creds, x), backdrops: (x.BackdropImageTags || []).slice(0, 3).map((tag, i) => image(creds, x.Id, 'Backdrop/' + i, tag, 1600)), trailer: trailer || '',
        runtimeMin: Math.round(seconds(x) / 60), tmdbId: tmdb && /^\d{1,9}$/.test(tmdb[1]) ? Number(tmdb[1]) : 0,
      };
    }
    async function title(creds, ref, signal) {
      const found = (await items(creds, { Ids: ref, Fields: 'Overview,Genres,People,ProviderIds,RemoteTrailers,ProductionLocations,MediaStreams' }, { signal })).Items || [];
      if (!found[0]) throw M.failure('This title is no longer on the server. Refresh the playlist.', 404);
      return found[0];
    }
    async function vod(creds, ref, id, signal) {
      const x = await title(creds, ref, signal), streams = x.MediaStreams || [], video = streams.find((s) => s.Type === 'Video') || {}, audio = streams.find((s) => s.Type === 'Audio' && s.IsDefault) || streams.find((s) => s.Type === 'Audio') || {};
      const length = seconds(x);
      return { id: Number(id), info: { ...details(creds, x), duration: M.clock(length), durationSecs: length, width: M.number(video.Width), height: M.number(video.Height), videoCodec: String(video.Codec || ''), colorTransfer: String(video.ColorTransfer || ''), audioCodec: String(audio.Codec || ''), channels: M.number(audio.Channels) } };
    }
    async function series(creds, ref, id, signal) {
      const user = { userId: creds.userId };
      const [x, seasons, episodes] = await Promise.all([
        title(creds, ref, signal), get(creds, `/Shows/${ref}/Seasons`, { ...user, Fields: 'Overview' }, { signal }),
        get(creds, `/Shows/${ref}/Episodes`, { ...user, Fields: 'Overview,Container,Path' }, { signal }),
      ]);
      const list = (episodes.Items || []).filter((e) => e.LocationType !== 'Virtual' && M.idOf(e.Id)); // Virtual: listed but not on the server
      const rows = list.map((e, i) => ({
        id: M.idOf(e.Id), season: M.number(e.ParentIndexNumber), number: e.IndexNumber === undefined || e.IndexNumber === null ? i + 1 : M.number(e.IndexNumber), title: String(e.Name || `Episode ${i + 1}`), ext: M.extensionOf(e.Container, e.Path),
        duration: M.clock(seconds(e)), durationSecs: seconds(e), plot: String(e.Overview || ''), image: image(creds, e.Id, 'Primary', e.ImageTags && e.ImageTags.Primary, 640), rating: M.rating(e.CommunityRating), released: String(e.PremiereDate || '').slice(0, 10),
      }));
      const meta = (seasons.Items || []).map((s) => ({ number: M.number(s.IndexNumber), name: String(s.Name || ''), overview: String(s.Overview || ''), cover: poster(creds, s), airDate: String(s.PremiereDate || '').slice(0, 10) }));
      return { detail: { id: Number(id), seasons: M.seasonsOf(meta, rows), info: details(creds, x) }, refs: refsOf(list.map((e) => e.Id)) };
    }
    /** The original file. Jellyfin 12 no longer reads api_key, Emby reads nothing else. */
    function streamUrl(creds, ref, ext) {
      return `${baseOf(creds)}/Videos/${encodeURIComponent(ref)}/stream.${M.extensionOf(ext)}?static=true&${creds.kind === 'emby' ? 'api_key' : 'ApiKey'}=${encodeURIComponent(creds.token)}`;
    }
    const check = (creds, signal) => get(creds, '/System/Info/Public', null, { signal, timeout: M.SHORT_TIMEOUT_MS });
    return Object.freeze({ signIn, importCatalog, vod, series, streamUrl, check });
  }
  return Object.freeze({ create, serverAddress });
});
