// Checks the Jellyfin client against real servers: the project's public demo, or the one given in
// RELAY_MEDIA_URL / RELAY_MEDIA_USER / RELAY_MEDIA_PASS (Jellyfin or Emby). Read-only; prints no secrets.
import { createRequire } from 'node:module';

const { server } = createRequire(import.meta.url)('../tests/unit/load-umd.cjs').loadMediaServer();
const { RELAY_MEDIA_URL: url, RELAY_MEDIA_USER: user, RELAY_MEDIA_PASS: pass } = process.env;
const targets = url ? [{ url, user, pass }] : ['stable', 'unstable'].map((v) => ({ url: `https://demo.jellyfin.org/${v}`, user: 'demo', pass: '' }));
const plays = async (address) => (await fetch(address, { headers: { Range: 'bytes=1000-1099' } })).status === 206;

async function check(target) {
  const client = server.createClient({ send: server.fetchSend(fetch) });
  const creds = await client.signIn({ type: 'jellyfin', ...target }), catalog = await client.importCatalog(creds, 'Check');
  const film = catalog.movies[0], show = catalog.series[0], lines = [`${target.url}: ${creds.kind}, ${server.LABELS[creds.kind]} signed in, ${catalog.counts.movies} movies, ${catalog.counts.series} series`];
  if (film) {
    const { info } = await client.vod(creds, catalog.refs, film.id);
    lines.push(`  film: ${info.durationSecs} s, ${info.width}×${info.height}, seekable: ${await plays(client.streamUrl(creds, catalog.refs, 'movie', film.id, film.ext))}, poster: ${(await fetch(film.icon)).status}`);
  }
  if (show) {
    const { detail } = await client.series(creds, catalog.refs, show.id), episode = detail.seasons[0].episodes[0];
    lines.push(`  series: ${detail.seasons.length} season(s), ${detail.seasons[0].episodes.length} episodes in the first, seekable: ${await plays(client.streamUrl(creds, catalog.refs, 'series', episode.id, episode.ext))}`);
  }
  return lines.join('\n');
}
const results = await Promise.allSettled(targets.map(check));
results.forEach((r) => console.info(r.status === 'fulfilled' ? r.value : `FAILED: ${r.reason.message}`));
process.exitCode = results.every((r) => r.status === 'fulfilled') ? 0 : 1;
