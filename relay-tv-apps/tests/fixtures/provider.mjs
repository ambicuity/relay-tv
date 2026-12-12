// Deterministic HTTP provider for E2E tests; enabled only by the Playwright server command.
export function providerFixture(url, { activeCons = 0, expired = false } = {}) {
  const origin = url.origin;
  const authenticated = url.searchParams.get('username') === 'test-user' && url.searchParams.get('password') === 'test-pass';
  const action = url.searchParams.get('action') || '';
  if (!authenticated) return { user_info: { auth: 0 } };
  const catalog = {
    '': { user_info: { auth: 1, status: expired ? 'Expired' : 'Active', is_trial: '1', exp_date: String(Math.floor(Date.now() / 1000) + (expired ? -3600 : 86400)), max_connections: '1', active_cons: String(activeCons), allowed_output_formats: ['ts', 'm3u8'] }, server_info: {} },
    get_live_categories: [{ category_id: '1', category_name: 'Fixture Live' }],
    get_live_streams: [{ stream_id: 11, name: 'Fixture Channel', category_id: '1', stream_icon: `${origin}/test-art/logo.svg` }],
    get_vod_categories: [{ category_id: '2', category_name: 'Fixture Movies' }],
    get_vod_streams: [{ stream_id: 22, name: 'Fixture Movie', category_id: '2', container_extension: 'mp4' }],
    get_series_categories: [{ category_id: '3', category_name: 'Fixture Series Category' }],
    get_series: [{ series_id: 33, name: 'Fixture Series', category_id: '3', genre: 'Drama' }],
    get_series_info: { info: { plot: 'Actual fixture plot.', cast: 'Series Actor One, Series Actor Two', director: 'Series Director', genre: 'Drama, Mystery', releaseDate: '2021-03-04', rating: '7.4', youtube_trailer: 'abcDEF12345', backdrop_path: [`${origin}/test-art/backdrop.svg`] }, seasons: [{ season_number: 4, name: 'Season 4' }, { season_number: 5, name: 'Season 5' }], episodes: { '4': [{ id: 44, episode_num: 7, title: 'Fixture Series - S04E07 - Fixture Episode', container_extension: 'mp4', info: { duration: '00:42:00', duration_secs: 2520, releasedate: '2021-03-04', movie_image: `${origin}/test-art/still.svg` } }, { id: 45, episode_num: 8, title: 'Fixture Series - S04E08 - Future Finale', container_extension: 'mp4', info: { duration: '00:42:01', releasedate: '2099-01-01' } }], '5': [{ id: 55, episode_num: 1, title: 'Fixture Series - S05E01 - Second Season Opener', container_extension: 'mp4', info: { duration: '00:50:00' } }] } },
    get_vod_info: { info: { name: 'Fixture Movie', plot: 'Fixture movie plot from get_vod_info.', cast: 'Movie Actor One, Movie Actor Two', director: 'Movie Director', genre: 'Thriller, Crime', releasedate: '2023-12-28', rating: '6.5', country: 'Fixtureland', youtube_trailer: 'T62xY83tAVw', duration_secs: 5157, duration: '01:25:57', backdrop_path: [`${origin}/test-art/backdrop.svg`], video: { width: 1920, height: 1080, codec_name: 'h264' }, audio: { codec_name: 'aac', channels: 6 } }, movie_data: { stream_id: 22, name: 'Fixture Movie' } },
  };
  return catalog[action] ?? [];
}
