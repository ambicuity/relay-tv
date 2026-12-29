// A realistic playlist for the iPhone screens (tests only): many categories, artwork, a guide and stubbed
// TMDB answers, served through Playwright's request routing so nothing leaves the computer.
const pick = (list, i) => list[i % list.length];
const LIVE = ['BEIN SPORTS HD', 'BEIN SPORTS FHD', 'BEIN SPORTS 4K', 'BEIN SPORTS SD', 'USA CBS', 'USA ABC', 'USA SPORTS', 'USA NHL', '|DE| DYN SPORTS'];
const SERIES = ['Ramadan Morocco 2026', 'RAMADAN EGYPT 2026', 'RAMADAN PROGRAM 2026', '|SERIES| ARABIC 4K', '|SERIES| TURKISH DUBBED', '|SERIES| KOREAN', '|SERIES| ENGLISH'];
const MOVIES = ['|VOD| INDIA 2024', '|VOD| JAPANESE', '|VOD| KARAOKE', '|VOD| KOREAN', '|VOD| POLSKI', '|VOD| CHINESE', '|VOD| SCANDINAVIA'];
const CHANNELS = ['TEN 1 HD', 'STAR SPORTS 1 HD', 'BAB STAR SPORTS 3 HD', 'SONY TEN 3 FHD', 'BAB WILLOW CRICKET HD', 'NEWS 24'];
const SHOWS = ['Lazarus', '| Sen Anlat Karadeniz | 2018 - 2019 | dubbed', '| An Anatolian Tale | 2020 - 2026 |', 'MULTI Black Clover', 'Dexter Resurrection', 'Pritam and Pedro', 'Operation Safed Sagar: The Untold Story'];
const FILMS = ['The Hunger Games', 'Digger', 'Karaoke Night', 'Winter Road', 'Harbour Lights'];
const categories = (names, base) => names.map((n, i) => ({ category_id: String(base + i), category_name: n }));
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');

export function art(seed, wide) {
  const [w, h] = wide ? [640, 360] : [300, 450], hue = (seed * 67) % 360;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><defs><linearGradient id="g" x2="0" y2="1"><stop stop-color="hsl(${hue},55%,62%)"/><stop offset="1" stop-color="hsl(${(hue + 40) % 360},55%,24%)"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#g)"/><circle cx="${w / 2}" cy="${h * 0.42}" r="${w * 0.22}" fill="hsl(${hue},40%,80%)"/></svg>`;
}
export const logo = (seed) => `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect x="20" y="10" width="160" height="80" rx="8" fill="hsl(${seed * 50},60%,35%)"/><text x="100" y="66" font-size="44" font-family="Arial" font-weight="700" text-anchor="middle" fill="#fff">TV${seed}</text></svg>`;

function guide() {
  const start = Math.floor(Date.now() / 1000) - 1500, stamp = (t) => new Date(t * 1000).toISOString().slice(0, 19).replace('T', ' ');
  return { epg_listings: [['Asia Cup Highlights', 0], ['Evening News', 3600]].map(([title, at], i) => ({ id: String(i), title: b64(title), description: b64('Programme description.'), start: stamp(start + at), end: stamp(start + at + 3600), start_timestamp: String(start + at), stop_timestamp: String(start + at + 3600) })) };
}
export function answer(url) {
  const o = url.origin, p = url.searchParams, id = Number(p.get('stream_id') || 0);
  if (p.get('username') !== 'test-user' || p.get('password') !== 'test-pass') return { user_info: { auth: 0 } };
  return {
    '': { user_info: { auth: 1, status: 'Active', exp_date: '1821700800', max_connections: '1', active_cons: '0', allowed_output_formats: ['ts', 'm3u8'] } },
    get_live_categories: categories(LIVE, 100), get_series_categories: categories(SERIES, 200), get_vod_categories: categories(MOVIES, 300),
    get_live_streams: Array.from({ length: 54 }, (_, i) => ({ stream_id: 1001 + i, name: i < CHANNELS.length ? CHANNELS[i] : `Channel ${i} HD`, epg_channel_id: i === 3 ? 'sony.ten' : '', category_id: String(100 + (i % LIVE.length)), stream_icon: i === 0 ? '' : `${o}/ios-art/logo-${i}.svg` })),
    get_series: Array.from({ length: 84 }, (_, i) => ({ series_id: 2001 + i, name: i < SHOWS.length ? SHOWS[i] : `Series ${i}`, category_id: String(200 + (i % SERIES.length)), cover: `${o}/ios-art/poster-${i + 1}.svg`, genre: pick(['Drama', 'Action', 'Crime'], i), rating: String(6 + (i % 4)), releaseDate: `${2026 - (i % 9)}-01-01`, last_modified: String(1790000000 - i * 1000), plot: 'A sample plot.' })),
    get_vod_streams: Array.from({ length: 84 }, (_, i) => ({ stream_id: 3001 + i, name: i < FILMS.length ? FILMS[i] : `Movie ${i}`, category_id: String(300 + (i % MOVIES.length)), stream_icon: `${o}/ios-art/poster-${i + 90}.svg`, rating: String(6 + (i % 4)), added: String(1790000000 - i * 1000), container_extension: 'mp4' })),
    get_series_info: { info: { plot: 'A sample plot.', genre: 'Drama' }, episodes: { 1: [1, 2].map((n) => ({ id: String(9000 + n), title: `Episode ${n}`, episode_num: n, season: 1, container_extension: 'mp4', info: { duration_secs: 1500 } })) } },
    get_vod_info: { info: { plot: 'A sample plot.', genre: 'Drama' }, movie_data: { stream_id: Number(p.get('vod_id')) } },
    get_short_epg: id === 1004 ? guide() : { epg_listings: [] }, get_simple_data_table: id === 1004 ? guide() : { epg_listings: [] },
  }[p.get('action') || ''] ?? [];
}
function tmdb(url) {
  if (url.pathname.endsWith('/trending/tv/week')) return { results: url.searchParams.get('page') === '1' ? ['Lazarus', 'Black Clover', 'Dexter Resurrection'].map((name, i) => ({ id: 10 + i, name })) : [] };
  if (url.pathname.endsWith('/trending/movie/week')) return { results: url.searchParams.get('page') === '1' ? ['The Hunger Games', 'Digger'].map((title, i) => ({ id: 20 + i, title })) : [] };
  if (url.pathname.endsWith('/search/tv')) return { results: url.searchParams.get('query') === 'Lazarus' ? [{ id: 10, name: 'Lazarus' }] : [] };
  if (url.pathname.endsWith('/tv/10')) return { name: 'Lazarus', first_air_date: '2025-04-05', vote_average: 8.0, genres: [{ name: 'Sci-Fi & Fantasy' }, { name: 'Action & Adventure' }], images: { logos: [{ iso_639_1: 'en', file_path: '/lazarus.png' }], posters: [{ iso_639_1: null, file_path: '/lazarus.jpg' }] } };
  return { results: [] };
}
/** Routes the sample playlists (/ios-provider, /ios-provider-two), their artwork and TMDB on a browser context. */
export async function routeIosLibrary(context, log = []) {
  const cors = { 'access-control-allow-origin': '*' };
  const json = (route, body) => route.fulfill({ status: 200, contentType: 'application/json', headers: cors, body: JSON.stringify(body) });
  const svg = (route, body) => route.fulfill({ status: 200, contentType: 'image/svg+xml', headers: cors, body });
  await context.route(/\/ios-provider(-two)?\/player_api\.php/, (route) => { const url = new URL(route.request().url()); log.push(url.pathname + ' ' + (url.searchParams.get('action') || 'login')); return json(route, answer(url)); });
  await context.route(/\/ios-art\//, (route) => { const [, kind, n] = /(logo|poster)-(\d+)/.exec(route.request().url()); return svg(route, kind === 'logo' ? logo(Number(n)) : art(Number(n))); });
  await context.route(/^https:\/\/api\.themoviedb\.org\//, (route) => json(route, tmdb(new URL(route.request().url()))));
  await context.route(/^https:\/\/image\.tmdb\.org\//, (route) => svg(route, route.request().url().endsWith('lazarus.png') ? '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="180"><text x="300" y="150" font-size="150" font-weight="900" font-family="Impact" text-anchor="middle" fill="#fff">LAZARUS</text></svg>' : art(3)));
}
