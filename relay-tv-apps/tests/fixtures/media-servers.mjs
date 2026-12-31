// Stand-ins for a Jellyfin, an Emby and a Plex server (and Plex's sign-in service) for the tests. They are
// as strict as the real ones: no answer without the token, sent the way that server expects it.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABQAAAAeCAIAAACjcKk8AAAAHklEQVR42mOwiu8iGzGMah7VPKp5VPOo5lHNw1kzAJUJqidNz9SkAAAAAElFTkSuQmCC', 'base64');
export const TOKENS = { jellyfin: 'jf-token-1', emby: 'emby-token-1', plex: 'plex-server-token', plexShared: 'plex-shared-token', plexAccount: 'plex-account-token' };
export const PLEX_ID = 'fixtureplex01', PLEX_CODE = 'AB12';
const EXTRA_MOVIES = 450; // more than one page
const TICKS = 10_000_000;

const guid = (n) => (0xa1b2c3d400000 + n).toString(16) + 'd'.repeat(19);
const ids = { jellyfin: guid, emby: (n) => String(n) };
const range = (n) => Array.from({ length: n }, (_, i) => i);

/** state: tests read what was asked and change how the servers behave. */
/** autoApprove: the Plex code counts as entered on the second look. Film 001 is refused like Plex away from home. */
export function createMediaServers({ autoApprove = false } = {}) {
  const pins = new Map();
  const state = { requests: [], approved: false, revoked: false };
  const json = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(body === undefined ? '' : JSON.stringify(body)); return true; };
  const picture = (res) => { res.writeHead(200, { 'content-type': 'image/png' }); res.end(PNG); return true; };
  const bodyOf = async (req) => { let text = ''; for await (const part of req) text += part; try { return JSON.parse(text || '{}'); } catch { return {}; } };

  // ---- Jellyfin and Emby ---------------------------------------------------------------------------
  function library(kind) {
    const id = ids[kind], movie = (n, name, year, more) => ({ Id: id(n), Name: name, Type: 'Movie', ProductionYear: year, RunTimeTicks: 120 * TICKS, CommunityRating: 7.4, Overview: `About ${name}.`, Genres: ['Drama'], DateCreated: '2026-01-02T03:04:05Z', ImageTags: { Primary: 'p' + n }, BackdropImageTags: ['b' + n], Container: 'mov,mp4,m4a', Path: `/media/${n}.mp4`, ...more });
    const movies = [movie(1001, 'Harbor Lights', 2021), ...range(EXTRA_MOVIES).map((i) => movie(2000 + i, `Film ${String(i).padStart(3, '0')}`, 1980 + (i % 40)))];
    const series = [{ Id: id(3001), Name: 'Northern Line', Type: 'Series', ProductionYear: 2019, CommunityRating: 8.1, Overview: 'A series.', Genres: ['Mystery'], ImageTags: { Primary: 's1' }, BackdropImageTags: [] }];
    const episode = (n, season, number, more) => ({ Id: id(n), Name: `Part ${number}`, Type: 'Episode', SeriesId: id(3001), ParentIndexNumber: season, IndexNumber: number, RunTimeTicks: 120 * TICKS, Overview: 'What happens.', ImageTags: { Primary: 'e' + n }, Container: 'mkv', Path: `/media/${n}.mkv`, ...more });
    const episodes = [episode(4001, 1, 1, { Container: 'mp4' }), episode(4002, 1, 2), episode(4003, 2, 1), episode(4004, 2, 2, { LocationType: 'Virtual' })];
    const views = [{ Id: id(11), Name: 'Movies', CollectionType: 'movies' }, { Id: id(12), Name: 'Shows', CollectionType: 'tvshows' }, { Id: id(13), Name: 'Music', CollectionType: 'music' }];
    return { views, movies, series, episodes, user: kind === 'emby' ? 'embyuser1' : guid(9) };
  }
  const libraries = { jellyfin: library('jellyfin'), emby: library('emby') };
  function mediaBrowserToken(kind, req, url) {
    if (kind === 'emby') return req.headers['x-emby-token'] || url.searchParams.get('api_key');
    return (/Token="([^"]+)"/.exec(req.headers.authorization || '') || [])[1] || url.searchParams.get('ApiKey');
  }
  async function mediaBrowser(kind, path, req, res, url, playClip) {
    const lib = libraries[kind];
    if (path === '/System/Info/Public') return json(res, 200, { Id: kind + '-1', ServerName: kind === 'emby' ? 'Attic Emby' : 'Attic Jellyfin', Version: '10.10.0', ...(kind === 'emby' ? {} : { ProductName: 'Jellyfin Server' }) });
    if (path === '/Users/AuthenticateByName') {
      const body = await bodyOf(req), scheme = kind === 'emby' ? /^Emby .*DeviceId="[0-9a-f]+"/ : /^MediaBrowser .*DeviceId="[0-9a-f]+"/;
      if (req.method !== 'POST' || !scheme.test(req.headers.authorization || '')) return json(res, 400);
      return body.Username === 'test-user' && body.Pw === 'test-pass' ? json(res, 200, { AccessToken: TOKENS[kind], ServerId: kind + '-1', User: { Id: lib.user, Name: 'test-user' } }) : json(res, 401);
    }
    if (/^\/Items\/[^/]+\/Images\//.test(path)) return picture(res);
    if (state.revoked || mediaBrowserToken(kind, req, url) !== TOKENS[kind]) return json(res, 401);
    const file = /^\/Videos\/([^/]+)\/stream\.\w+$/.exec(path);
    if (file) return lib.movies.concat(lib.episodes).some((x) => x.Id === file[1]) && url.searchParams.get('static') === 'true' ? playClip(req, res) : json(res, 404);
    if (path === `/Users/${lib.user}/Views`) return json(res, 200, { Items: lib.views });
    if (path === (kind === 'emby' ? `/Users/${lib.user}/Items` : '/Items')) {
      const q = url.searchParams, wanted = (q.get('Ids') || '').split(',').filter(Boolean), types = (q.get('IncludeItemTypes') || '').split(',');
      const all = lib.movies.concat(lib.series, lib.episodes).filter((x) => (wanted.length ? wanted.includes(x.Id) : types.includes(x.Type)));
      const start = Number(q.get('StartIndex') || 0), more = wanted.length ? { People: [{ Name: 'Ana Reyes', Type: 'Actor' }, { Name: 'Sam Holt', Type: 'Director' }], ProviderIds: { Tmdb: '603' }, MediaStreams: [{ Type: 'Video', Codec: 'h264', Width: 640, Height: 360 }, { Type: 'Audio', Codec: 'aac', Channels: 2 }] } : {};
      return json(res, 200, { Items: all.slice(start, start + Number(q.get('Limit') || all.length)).map((x) => ({ ...x, ...more })), TotalRecordCount: all.length });
    }
    if (path === `/Shows/${lib.series[0].Id}/Seasons`) return json(res, 200, { Items: [1, 2].map((n) => ({ Id: ids[kind](20 + n), Name: `Season ${n}`, IndexNumber: n, ImageTags: {} })) });
    if (path === `/Shows/${lib.series[0].Id}/Episodes`) return json(res, 200, { Items: lib.episodes });
    return json(res, 404);
  }

  // ---- Plex ----------------------------------------------------------------------------------------
  const media = (n, container = 'mp4') => [{ width: 640, height: 360, videoCodec: 'h264', audioCodec: 'aac', audioChannels: 2, container, Part: [{ key: `/library/parts/${n}/17/file.${container}`, container }] }];
  const plexMovies = [{ ratingKey: '1001', title: 'Harbor Lights', year: 2021 }, ...range(EXTRA_MOVIES).map((i) => ({ ratingKey: String(2000 + i), title: `Film ${String(i).padStart(3, '0')}`, year: 1990 }))]
    .map((x) => ({ ...x, type: 'movie', duration: 120000, summary: `About ${x.title}.`, rating: 7.4, addedAt: 1767322800, thumb: `/library/metadata/${x.ratingKey}/thumb/1`, art: `/library/metadata/${x.ratingKey}/art/1`, Genre: [{ tag: 'Drama' }], Media: media(x.ratingKey) }));
  const plexShow = { ratingKey: '3001', type: 'show', title: 'Northern Line', year: 2019, summary: 'A series.', rating: 8.1, addedAt: 1767322800, thumb: '/library/metadata/3001/thumb/1', art: '/library/metadata/3001/art/1' };
  const plexEpisodes = [['4001', 1, 1, 'mp4'], ['4002', 1, 2, 'mkv'], ['4003', 2, 1, 'mkv']].map(([ratingKey, parentIndex, index, container]) => ({ ratingKey, parentIndex, index, type: 'episode', title: `Part ${index}`, duration: 120000, thumb: `/library/metadata/${ratingKey}/thumb/1`, grandparentRatingKey: '3001', Media: media(ratingKey, container) }));
  function plexAccount(path, req, res, origin, servers) {
    const client = req.headers['x-plex-client-identifier'];
    if (!client || !req.headers['x-plex-product']) return json(res, 400);
    if (path === '/pins' && req.method === 'POST') { const id = 77 + pins.size; pins.set(String(id), { client, looks: 0 }); return json(res, 201, { id, code: PLEX_CODE.toLowerCase(), expiresIn: 900, authToken: null }); }
    const pin = path.startsWith('/pins/') && pins.get(path.slice(6));
    if (pin && pin.client === client) { pin.looks += 1; return json(res, 200, { id: 77, code: PLEX_CODE.toLowerCase(), authToken: state.approved || (autoApprove && pin.looks > 1) ? TOKENS.plexAccount : null }); }
    if (path === '/resources') {
      if (req.headers['x-plex-token'] !== TOKENS.plexAccount) return json(res, 401);
      const dead = { uri: 'http://127.0.0.1:9', address: '127.0.0.1', port: 9, local: true, relay: false }, here = { uri: origin + '/test-plex', address: '', port: 0, local: false, relay: false };
      const server = { name: 'Living Room Plex', provides: 'server', owned: true, clientIdentifier: PLEX_ID, accessToken: TOKENS.plex, connections: [dead, here] };
      return json(res, 200, [{ name: 'A phone', provides: 'player', clientIdentifier: 'phone', connections: [] }, server, { ...server, name: 'Kim’s Plex', owned: false, clientIdentifier: 'otherplex', accessToken: TOKENS.plexShared }].slice(0, 1 + servers));
    }
    return json(res, 404);
  }
  function plex(path, req, res, url, playClip) {
    const box = (MediaContainer) => json(res, 200, { MediaContainer }), q = url.searchParams;
    if (path === '/identity') return box({ machineIdentifier: PLEX_ID });
    if (state.revoked || (req.headers['x-plex-token'] || q.get('X-Plex-Token')) !== TOKENS.plex) return json(res, 401);
    if (path === '/photo/:/transcode') return /^\/library\/metadata\/\d+\/(thumb|art)\/1$/.test(q.get('url')) ? picture(res) : json(res, 404);
    if (path.startsWith('/library/parts/')) return path.startsWith('/library/parts/2001/') ? json(res, 403) : playClip(req, res);
    if (path === '/library/sections') return box({ Directory: [{ key: '1', type: 'movie', title: 'Movies' }, { key: '2', type: 'show', title: 'Shows' }, { key: '3', type: 'artist', title: 'Music' }] });
    const section = /^\/library\/sections\/([12])\/all$/.exec(path);
    if (section) {
      const all = section[1] === '1' ? plexMovies : q.get('type') === '4' ? plexEpisodes : [plexShow], start = Number(q.get('X-Plex-Container-Start')), size = Number(q.get('X-Plex-Container-Size'));
      return box({ totalSize: all.length, Metadata: all.slice(start, start + size) });
    }
    if (path === '/library/metadata/3001/children') return box({ Metadata: [{ title: 'All episodes' }, { index: 1, title: 'Season 1' }, { index: 2, title: 'Season 2' }] });
    if (path === '/library/metadata/3001/allLeaves') return box({ Metadata: plexEpisodes });
    const found = plexMovies.concat(plexShow).find((x) => path === '/library/metadata/' + x.ratingKey);
    return found ? box({ Metadata: [{ ...found, Role: [{ tag: 'Ana Reyes' }], Director: [{ tag: 'Sam Holt' }], Guid: [{ id: 'tmdb://603' }] }] }) : json(res, 404);
  }

  /** Answers a request under /test-jellyfin, /test-emby, /test-plex or /test-plex-account (…2: an account with two servers); false when it is none. */
  async function handle(req, res, origin, playClip) {
    const url = new URL(req.url, origin), m = /^\/test-(jellyfin|emby|plex-account2?|plex)(\/.*)$/.exec(decodeURI(url.pathname));
    if (!m) return false;
    state.requests.push(`${req.method} ${m[1]}${m[2]}`);
    if (m[1].startsWith('plex-account')) return plexAccount(m[2], req, res, origin, m[1].endsWith('2') ? 2 : 1);
    if (m[1] === 'plex') return plex(m[2], req, res, url, playClip);
    if (m[1] === 'emby') return m[2].startsWith('/emby/') ? mediaBrowser('emby', m[2].slice(5), req, res, url, playClip) : m[2] === '/System/Info/Public' ? mediaBrowser('emby', m[2], req, res, url, playClip) : json(res, 404);
    return mediaBrowser('jellyfin', m[2], req, res, url, playClip);
  }
  return { state, handle };
}
