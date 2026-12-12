// Read-only verification of every provider server named in the credential document.
// Results are safe to print: they never contain URLs, usernames or passwords.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const USER_AGENT = 'RelayTV/2.0';
const AUTH_TIMEOUT_MS = 20_000;
const CATALOG_TIMEOUT_MS = 180_000;
const STREAM_TIMEOUT_MS = 30_000;
const STREAM_SAMPLE_BYTES = 1024;
const NETWORK_FAILURES = ['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ETIMEDOUT', 'ECONNRESET'];

// The shared browser/native/desktop Xtream client; a UMD file, so it is evaluated in a sandbox.
const clientModule = { exports: {} };
vm.runInNewContext(await readFile(path.join(ROOT, 'shell/provider-client.js'), 'utf8'), { module: clientModule, URL, AbortController, setTimeout, clearTimeout }, { filename: 'provider-client.js' });
export const client = clientModule.exports;

export function maskHost(url) {
  const hostname = new URL(url).hostname;
  const parts = hostname.split('.');
  return parts.length > 2 ? '*.' + parts.slice(1).join('.') : hostname;
}

/** One connection per server URL in the document, all sharing the get.php credentials. */
export function parseCredentialDocument(text) {
  const link = text.match(/https?:\/\/\S+get\.php\?\S+/)?.[0];
  if (!link) throw new Error('The credential document has no get.php link.');
  const { host, user, pass } = client.normalizeConnection({ url: link });
  const servers = [host];
  for (const match of text.matchAll(/https?:\/\/[a-z0-9.-]+(?::\d+)?/gi)) {
    const url = match[0].replace(/\/+$/, '');
    if (!servers.includes(url)) servers.push(url);
  }
  return servers.map((url) => ({ label: maskHost(url), url, user, pass }));
}

function failureOf(error, hadResponse) {
  const code = error?.cause?.code;
  if (NETWORK_FAILURES.includes(code)) return code;
  if (error?.name === 'TimeoutError' || /too long/.test(error?.message || '')) return 'TIMEOUT';
  return hadResponse ? 'INVALID_RESPONSE' : 'CONNECTION_OR_INPUT_ERROR';
}

async function authenticate(credentials, fetchImpl) {
  const url = new URL('player_api.php', credentials.host + '/');
  url.searchParams.set('username', credentials.user);
  url.searchParams.set('password', credentials.pass);
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(AUTH_TIMEOUT_MS), headers: { 'User-Agent': USER_AGENT } });
  const data = await response.json();
  const authenticated = response.ok && String(data?.user_info?.auth) === '1';
  const status = data?.user_info?.status;
  return { httpStatus: response.status, authenticated, active: authenticated && (!status || status === 'Active'), status: status || null, expires: data?.user_info?.exp_date ? new Date(Number(data.user_info.exp_date) * 1000).toISOString() : null, formats: data?.user_info?.allowed_output_formats || null };
}

async function sampleStream(url, fetchImpl) {
  if (!url) return { ok: false, failure: 'NO_STREAM_URL' };
  let response;
  try {
    response = await fetchImpl(url, { signal: AbortSignal.timeout(STREAM_TIMEOUT_MS), headers: { 'User-Agent': USER_AGENT, Range: `bytes=0-${STREAM_SAMPLE_BYTES - 1}` } });
    let bytes = 0;
    let head = '';
    const reader = response.body?.getReader();
    while (reader && bytes < STREAM_SAMPLE_BYTES) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!head) head = new TextDecoder().decode(value.slice(0, 7));
      bytes += value.length;
    }
    await reader?.cancel().catch(() => {});
    const contentType = response.headers.get('content-type');
    const sample = { ok: response.ok && bytes > 0, status: response.status, contentType, bytes };
    // Some providers advertise HLS but answer .m3u8 URLs with raw MPEG-TS; players must not rely on it.
    if (/\.m3u8$/i.test(new URL(url).pathname)) sample.hls = head === '#EXTM3U' || /mpegurl/i.test(contentType || '');
    return sample;
  } catch (error) {
    return { ok: false, status: response?.status ?? null, failure: failureOf(error, !!response) };
  }
}

async function verifyCatalog(credentials, fetchImpl) {
  const xtream = client.createClient({ fetch: fetchImpl, timeout: CATALOG_TIMEOUT_MS });
  const catalog = await xtream.importCatalog(credentials, '');
  const result = { counts: catalog.counts, categories: { live: catalog.liveCategories.length, movies: catalog.vodCategories.length, series: catalog.seriesCategories.length }, series: null, streams: {}, warnings: [] };
  const [live] = catalog.liveStreams, [movie] = catalog.movies, [series] = catalog.series;
  const hls = (catalog.account.formats || []).some((f) => String(f).toLowerCase() === 'm3u8');
  if (live) {
    result.streams['live-ts'] = await sampleStream(client.streamUrl(credentials, 'live', live.id, 'ts'), fetchImpl);
    if (hls) {
      result.streams['live-m3u8'] = await sampleStream(client.streamUrl(credentials, 'live', live.id, 'm3u8'), fetchImpl);
      if (result.streams['live-m3u8'].ok && !result.streams['live-m3u8'].hls) result.warnings.push('HLS is advertised but the .m3u8 live URL serves MPEG-TS; native HLS players fall back to TS.');
    }
  }
  if (movie) result.streams.movie = await sampleStream(client.streamUrl(credentials, 'movie', movie.id, movie.ext), fetchImpl);
  if (series) {
    const details = await xtream.series(credentials, series.id);
    const episodes = details.seasons.flatMap((s) => s.episodes);
    result.series = { seasons: details.seasons.length, episodes: episodes.length };
    if (episodes[0]) result.streams.series = await sampleStream(client.streamUrl(credentials, 'series', episodes[0].id, episodes[0].ext), fetchImpl);
  }
  return result;
}

/** Verifies one server: authentication always; with `full`, the whole catalog, series details and a sample of each stream kind. */
export async function verifyConnection(connection, options = {}) {
  // Results cross a sandbox boundary; a JSON round-trip makes them plain, printable objects.
  return JSON.parse(JSON.stringify(await verify(connection, options)));
}

async function verify(connection, { fetch: fetchImpl = fetch, full = false } = {}) {
  const base = { label: connection.label, verified: false, phase: 'authentication' };
  let credentials;
  try { credentials = client.normalizeConnection(connection); }
  catch (error) { return { ...base, phase: 'configuration', failure: 'INVALID_CONNECTION', message: error.message }; }
  let auth;
  try { auth = await authenticate(credentials, fetchImpl); }
  catch (error) { return { ...base, phase: 'connection', failure: failureOf(error, false) }; }
  if (!auth.active) return { ...base, ...auth };
  if (!full) return { ...base, ...auth, verified: true };
  try {
    const catalog = await verifyCatalog(credentials, fetchImpl);
    const streamsOk = Object.values(catalog.streams).every((s) => s.ok);
    return { ...base, ...auth, ...catalog, phase: 'catalog', verified: streamsOk, ...(streamsOk ? {} : { failure: 'STREAM_UNAVAILABLE' }) };
  } catch (error) {
    return { ...base, ...auth, phase: 'catalog', failure: failureOf(error, true), message: error.message };
  }
}

export async function verifyConnections(connections, options = {}) {
  const hosts = [];
  for (const connection of connections) hosts.push(await verifyConnection(connection, options));
  return { verified: hosts.length > 0 && hosts.every((h) => h.verified), full: !!options.full, hosts };
}
