'use strict';
// Provider metadata for the title detail screens: get_vod_info / get_series_info parsing, the
// account summary, the runtime's movie-details service and the detail view mapping.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function load(name, deps = {}) {
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../../shell/', name + '.js'), 'utf8'), { module, require: (id) => deps[id], URL, AbortController, setTimeout, clearTimeout, TextEncoder, TextDecoder, Uint8Array, atob, Date, Map, Set, Promise, globalThis: {}, console });
  return module.exports;
}
function loadBrowser(name, window) {
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../../shell/', name + '.js'), 'utf8'), { window, Date, Promise, Math, Number, String, Object, Array, encodeURIComponent, console });
  return window;
}
const lib = load('provider-client');
const stores = load('provider-store');
const { createRuntime } = load('provider-runtime', { './provider-client.js': lib, './provider-store.js': stores, './media-server.js': require('./load-umd.cjs').loadMediaServer().server });
const VOD_INFO = { info: { name: 'Out of Hand - 2023 [MULTI-SUB]', plot: 'An author escapes to a cabin.', cast: 'Louise Linton, Pierson Fodé', director: 'Brian Skiba', genre: 'Thriller, Crime', releasedate: '2023-12-28', rating: '2.5', country: 'United States of America', youtube_trailer: 'T62xY83tAVw', duration_secs: 5157, duration: '01:25:57', backdrop_path: ['https://image.tmdb.org/t/p/w1280/b.jpg', 'javascript:alert(1)'], cover_big: 'https://image.tmdb.org/t/p/w600/p.jpg', video: { width: 1280, height: 536, codec_name: 'h264' }, audio: { codec_name: 'aac', channels: 2 } } };

test('parseVod keeps metadata, drops unsafe artwork and rejects malformed answers', () => {
  const vod = lib.parseVod(7, VOD_INFO);
  assert.equal(vod.id, 7);
  assert.equal(vod.info.plot, 'An author escapes to a cabin.');
  assert.equal(JSON.stringify(vod.info.cast), '["Louise Linton","Pierson Fodé"]');
  assert.equal(JSON.stringify(vod.info.directors), '["Brian Skiba"]');
  assert.equal(JSON.stringify(vod.info.genres), '["Thriller","Crime"]');
  assert.equal(JSON.stringify(vod.info.backdrops), '["https://image.tmdb.org/t/p/w1280/b.jpg"]', 'non-http artwork is dropped');
  assert.equal(vod.info.trailer, 'T62xY83tAVw');
  assert.equal(vod.info.runtimeMin, 86);
  assert.equal(vod.info.rating, '2.5');
  assert.equal(vod.info.height, 536);
  assert.equal(lib.parseVod(1, { info: { youtube_trailer: 'https://evil/x' } }).info.trailer, '', 'only bare YouTube ids are kept');
  assert.throws(() => lib.parseVod(1, []), /valid movie details/);
  assert.throws(() => lib.parseVod(1, { info: null }), /valid movie details/);
});

test('parseSeries adds backdrops, cast, trailer, episode stills and season metadata', () => {
  const data = lib.parseSeries(9, { info: { name: 'Phony', cast: 'A, B', genre: 'Comedy, Drama', rating: 6, backdrop_path: ['https://x/b.jpg'], youtube_trailer: 'y-68gT7y_sc', releaseDate: '2026-10-20' }, seasons: [{ season_number: 1, name: 'Season 1', overview: 'O', cover_big: 'https://x/c.jpg', air_date: '2026-10-20' }], episodes: { '1': [{ id: 3, episode_num: 1, title: 'Phony - S01E01 - Pilot', info: { movie_image: 'https://x/e.jpg', duration_secs: 2130, duration: '00:35:30', plot: 'P' } }] } });
  assert.equal(data.info.rating, '6.0');
  assert.equal(JSON.stringify(data.info.cast), '["A","B"]');
  assert.equal(data.info.trailer, 'y-68gT7y_sc');
  assert.equal(data.seasons[0].cover, 'https://x/c.jpg');
  assert.equal(data.seasons[0].overview, 'O');
  assert.equal(data.seasons[0].episodes[0].image, 'https://x/e.jpg');
  assert.equal(data.seasons[0].episodes[0].durationSecs, 2130);
});

test('accountSummary exposes status, expiry and connections but never credentials', () => {
  const summary = lib.accountSummary({ username: 'secret-user', password: 'secret-pass', status: 'Active', is_trial: '1', exp_date: '1792630389', created_at: '1792537222', active_cons: '1', max_connections: '1', allowed_output_formats: ['m3u8', 'ts'] }, { timezone: 'UTC', url: 'host.example' }, 'http://host.example:80');
  assert.equal(summary.status, 'Active');
  assert.equal(summary.trial, true);
  assert.equal(summary.expires, 1792630389000);
  assert.equal(summary.activeConnections, 1);
  assert.equal(summary.maxConnections, 1);
  assert.equal(summary.server, 'host.example');
  assert.equal(JSON.stringify(summary).includes('secret'), false);
});

test('runtime vod.get fetches get_vod_info once per movie and only for movies in the library', async () => {
  const data = { '': { user_info: { auth: 1, status: 'Active', exp_date: '1792630389' } }, get_live_categories: [], get_live_streams: [], get_vod_categories: [], get_series_categories: [], get_vod_streams: [{ stream_id: 22, name: 'Movie', category_id: '1' }], get_series: [], get_vod_info: VOD_INFO };
  const requests = [];
  const client = lib.createClient({ fetch: async (url) => { requests.push(new URL(url).searchParams.get('action')); return Response.json(data[new URL(url).searchParams.get('action') || '']); } });
  let saved = null;
  const runtime = createRuntime({ client, window: { crypto: require('node:crypto').webcrypto }, store: { read: async () => saved, write: async (v) => { saved = v; }, clear: async () => { saved = null; } } });
  await assert.rejects(runtime.vod.get(22), /not in the connected library/);
  await runtime.provider.connect({ url: 'https://provider.test/get.php?username=a&password=b' });
  const first = await runtime.vod.get(22);
  await runtime.vod.get(22);
  assert.equal(first.info.trailer, 'T62xY83tAVw');
  assert.equal(requests.filter((a) => a === 'get_vod_info').length, 1, 'details are cached');
  await assert.rejects(runtime.vod.get(23), /not in the connected library/);
  const account = await runtime.provider.account();
  assert.equal(account.expires, 1792630389000);
  assert.equal(account.server, 'provider.test');
});

test('detail view maps loaded movie details to the design fields', () => {
  const item = { title: 'Out of Hand', kind: 'movie', sid: 7, genre: 'TOP 2026', category: 'TOP 2026', icon: 'https://x/p.jpg', rating: '2.5' };
  const window = { __relayLive: { movies: [item, { title: 'Other', kind: 'movie', sid: 8, category: 'TOP 2026', art: 'url(x)' }, { title: 'No art', kind: 'movie', sid: 9, category: 'TOP 2026', art: '' }], series: [] } };
  const TD = loadBrowser('title-details', window).__relayTitleDetails;
  const c = { state: { vodState: { id: 7, loading: false, data: lib.parseVod(7, VOD_INFO), error: '' } } };
  const v = TD.view(c, item);
  assert.equal(v.genre, 'Thriller, Crime');
  assert.equal(v.year, '2023');
  assert.equal(v.length, '1 hr 26 min');
  assert.equal(v.desc, 'An author escapes to a cabin.');
  assert.match(v.backdropCss, /^url\("https:\/\/image\.tmdb\.org\/t\/p\/w1280\/b\.jpg"\)$/);
  assert.equal(JSON.stringify(v.facts.map((f) => f.src)), '["Rating","Released","Runtime","Country","Video","Audio"]');
  assert.equal(JSON.stringify(v.cast.map((x) => x.role)), '["Director","Cast","Cast"]');
  assert.equal(v.cast[0].photo, 'BS');
  assert.equal(v.videos.length, 1);
  assert.equal(JSON.stringify(TD.similar(item, 5).map((x) => x.sid)), '[8]', 'recommendations exclude the title itself and titles without artwork');
  const loading = TD.view({ state: {} }, item);
  assert.equal(loading.desc, 'Loading details…');
  assert.equal(loading.videos.length, 0);
});

test('the trailer falls back to TMDB when the provider has none; the provider wins', async () => {
  const item = { title: 'No Trailer Film', kind: 'movie', sid: 77, genre: 'Drama', category: 'Drama', icon: '', rating: '' };
  const window = {
    __relayLive: { movies: [item], series: [] },
    __relayTmdb: { available: () => true, details: async () => ({ cast: [], directors: [], creatorRole: 'Director', imdbId: '', trailer: 'TmdbKey1234' }) },
  };
  const TD = loadBrowser('title-details', window).__relayTitleDetails;
  const data = lib.parseVod(77, { info: { name: 'No Trailer Film', plot: 'P' } });
  const c = { state: { vodState: { id: 77, loading: false, data, error: '' } }, setState() {} };
  assert.equal(TD.view(c, item).videos.length, 0, 'nothing until TMDB resolves');
  await new Promise((r) => setTimeout(r, 0)); await new Promise((r) => setTimeout(r, 0));
  const v = TD.view(c, item);
  assert.equal(v.videos.length, 1);
  assert.ok(v.videos[0].art.indexOf('TmdbKey1234') >= 0, 'TMDB key used');
  const withProvider = lib.parseVod(78, { info: { name: 'Own Trailer', plot: 'P', youtube_trailer: 'T62xY83tAVw' } });
  const item2 = { title: 'Own Trailer', kind: 'movie', sid: 78, genre: 'Drama', category: 'Drama', icon: '', rating: '' };
  window.__relayLive.movies.push(item2);
  const c2 = { state: { vodState: { id: 78, loading: false, data: withProvider, error: '' } }, setState() {} };
  TD.view(c2, item2);
  await new Promise((r) => setTimeout(r, 0)); await new Promise((r) => setTimeout(r, 0));
  const v2 = TD.view(c2, item2);
  assert.equal(v2.videos.length, 1);
  assert.ok(v2.videos[0].art.indexOf('T62xY83tAVw') >= 0, 'provider trailer wins');
  assert.ok(v2.videos[0].art.indexOf('TmdbKey1234') < 0);
});

test('episode titles drop the repeated series prefix and lengths read provider durations', () => {
  const TD = loadBrowser('title-details', {}).__relayTitleDetails;
  assert.equal(TD.episodeTitle({ number: 1, title: 'Homebuddies [MULTI-SUB] - S01E01 - Pilot' }), 'Pilot');
  assert.equal(TD.episodeTitle({ number: 4, title: 'Homebuddies [MULTI-SUB] - S01E04' }), 'Episode 4');
  assert.equal(TD.episodeTitle({ number: 2, title: 'The Wedding' }), 'The Wedding');
  const eps = TD.episodes({}, {}, { episodes: [{ number: 1, title: 'X - S01E01 - A', duration: '00:11:31', image: '' }, { number: 2, title: 'B', durationSecs: 3720, image: 'https://x/e.jpg' }] }, () => {});
  assert.equal(JSON.stringify(eps.map((e) => e.dur)), '["12 min","1 hr 2 min"]');
  assert.equal(JSON.stringify(eps.map((e) => e.slotOp)), '[1,0]');
});

test('every fact in the Ratings row has a Lucide icon that ships with the build', () => {
  const TD = loadBrowser('title-details', { __relayLive: { movies: [], series: [] } }).__relayTitleDetails;
  const icons = path.join(__dirname, '../../node_modules/lucide-static/icons');
  for (const [label, name] of Object.entries(TD.FACT_ICONS)) assert.ok(fs.existsSync(path.join(icons, name + '.svg')), `${label} → ${name}.svg`);
  const item = { title: 'Out of Hand', kind: 'movie', sid: 7, genre: 'X' };
  const v = TD.view({ state: { vodState: { id: 7, loading: false, data: lib.parseVod(7, { info: { ...VOD_INFO.info, mpaa_rating: 'R' } }), error: '' } } }, item);
  for (const fact of v.facts) {
    assert.ok(TD.FACT_ICONS[fact.src], `"${fact.src}" has an icon`);
    assert.equal(fact.mask, `url(./vendor/lucide/icons/${TD.FACT_ICONS[fact.src]}.svg) center/contain no-repeat`);
  }
  assert.equal(TD.view({ state: {} }, item).facts[0].icon, 'star', 'the loading/not-rated placeholder has an icon too');
});

test('episodes airing after today are upcoming; Play starts at the first released episode', () => {
  const TD = loadBrowser('title-details', {}).__relayTitleDetails;
  const now = new Date(2026, 9, 21, 23, 30).getTime();
  assert.equal(TD.isUpcoming({ released: '2026-10-21' }, now), false, 'airing today counts as released');
  assert.equal(TD.isUpcoming({ released: '2026-10-22' }, now), true);
  assert.equal(TD.isUpcoming({ released: '' }, now), false, 'no date: treated as released');
  const season = { episodes: [{ number: 1, released: '2026-12-01' }, { number: 2, released: '2026-10-01' }] };
  assert.equal(TD.firstPlayable(season, now).number, 2);
  assert.equal(TD.firstPlayable({ episodes: [{ number: 1, released: '2027-01-01' }] }, now), null);
});

test('autoplay picks the next released episode, across seasons, and stops at the end or an unaired one', () => {
  const win = loadBrowser('title-details', { __relayLive: null });
  const T = win.__relayTitleDetails;
  const seasons = [
    { episodes: [{ id: 11, season: 1, number: 1 }, { id: 12, season: 1, number: 2 }] },
    { episodes: [{ id: 21, season: 2, number: 1 }, { id: 22, season: 2, number: 2, released: '2999-01-01' }] },
  ];
  assert.equal(T.nextEpisode(seasons, 11).id, 12);
  assert.equal(T.nextEpisode(seasons, '12').id, 21, 'the last episode of a season continues with the next season');
  assert.equal(T.nextEpisode(seasons, 21), null, 'an episode that has not aired yet is not started');
  assert.equal(T.nextEpisode(seasons, 99), null);
});
