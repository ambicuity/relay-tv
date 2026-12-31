// Minimal static server for www/ (used by Playwright and for manual checks).
import http from 'node:http';
import { providerFixture } from '../tests/fixtures/provider.mjs';
import { createMediaServers } from '../tests/fixtures/media-servers.mjs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import os from 'node:os';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'www');
const PORT = Number(process.argv[2] || 4173);

// ---- fixture provider streams (tests only) ------------------------------------------------------
// A real 2-minute H.264/AAC clip served like a single-connection provider: byte ranges, a throttled
// network, HTTP 406 while another stream holds the account's only slot, and a slot that stays busy
// for a moment after a connection closes (as real panels do).
const CLIP = path.join(os.tmpdir(), 'relay-fixture-clip-v1.mp4');
const CLIP_SECONDS = 120;
const STREAM_BYTES_PER_SECOND = 3 * 1024 * 1024;
const SLOT_RELEASE_MS = 500;
const streams = { active: 0, peak: 0, opens: [], refused: 0 };
const fixtureAccount = { expired: false, connections: 1 }; // tests flip these: an expired trial, a provider with more connections
function fixtureClip() {
  if (existsSync(CLIP)) return CLIP;
  const ffmpeg = createRequire(path.join(ROOT, '..', 'desktop', 'package.json'))('ffmpeg-static');
  execFileSync(ffmpeg, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', `testsrc2=size=640x360:rate=25:duration=${CLIP_SECONDS}`, '-f', 'lavfi', '-i', `sine=frequency=440:duration=${CLIP_SECONDS}`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '25', '-b:v', '1200k', '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart', CLIP]);
  return CLIP;
}
function serveFixtureStream(req, res) {
  if (fixtureAccount.expired) { res.writeHead(403); return res.end('Account expired'); }
  if (streams.active >= fixtureAccount.connections) { streams.refused += 1; res.writeHead(406); return res.end('Not Acceptable'); }
  const file = fixtureClip(), size = statSync(file).size;
  const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
  const start = m ? Number(m[1]) : 0, end = m && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  if (start >= size) { res.writeHead(416, { 'content-range': `bytes */${size}` }); return res.end(); }
  streams.active += 1; streams.peak = Math.max(streams.peak, streams.active); streams.opens.push(start);
  let released = false;
  const release = () => { if (released) return; released = true; setTimeout(() => { streams.active -= 1; }, SLOT_RELEASE_MS); };
  res.on('close', release);
  res.writeHead(m ? 206 : 200, { 'content-type': 'video/mp4', 'accept-ranges': 'bytes', 'content-length': String(end - start + 1), ...(m ? { 'content-range': `bytes ${start}-${end}/${size}` } : {}) });
  const chunk = 64 * 1024, interval = Math.round(1000 * chunk / STREAM_BYTES_PER_SECOND);
  const reader = createReadStream(file, { start, end, highWaterMark: chunk });
  reader.on('data', (buf) => { reader.pause(); res.write(buf); setTimeout(() => reader.resume(), interval); });
  reader.on('end', () => res.end());
  res.on('close', () => reader.destroy());
}
// Plain M3U fixture (tests only): a playlist whose channels point at an MPEG-TS copy of the clip.
const CLIP_TS = path.join(os.tmpdir(), 'relay-fixture-clip-v1.ts');
function fixtureTs() {
  if (existsSync(CLIP_TS)) return CLIP_TS;
  const ffmpeg = createRequire(path.join(ROOT, '..', 'desktop', 'package.json'))('ffmpeg-static');
  execFileSync(ffmpeg, ['-y', '-loglevel', 'error', '-i', fixtureClip(), '-c', 'copy', '-bsf:v', 'h264_mp4toannexb', '-f', 'mpegts', CLIP_TS]);
  return CLIP_TS;
}
function fixtureM3u(origin) {
  return ['#EXTM3U x-tvg-url="' + origin + '/test-m3u/guide.xml"',
    '#EXTINF:-1 tvg-id="fixture.one" tvg-logo="' + origin + '/test-art/logo.svg" group-title="M3U News",M3U One',
    origin + '/test-m3u/stream/1.ts',
    '#EXTINF:-1 tvg-id="fixture.two" group-title="M3U News",M3U Two',
    origin + '/test-m3u/stream/2.ts',
    '#EXTINF:-1 group-title="M3U Sports",M3U Three',
    origin + '/test-m3u/stream/3.ts', ''].join('\n');
}
const m3uStats = { streams: 0 };
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.map': 'application/json' };

// Media servers have no limit on connections: the clip as it is, with byte ranges.
const mediaServers = createMediaServers({ autoApprove: true });
function serveClip(req, res) {
  const file = fixtureClip(), size = statSync(file).size, m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
  const start = m ? Number(m[1]) : 0, end = m && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  res.writeHead(m ? 206 : 200, { 'content-type': 'video/mp4', 'accept-ranges': 'bytes', 'content-length': String(end - start + 1), ...(m ? { 'content-range': `bytes ${start}-${end}/${size}` } : {}) });
  if (req.method === 'HEAD') return res.end();
  const reader = createReadStream(file, { start, end });
  res.on('close', () => reader.destroy());
  return reader.pipe(res);
}
http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || `127.0.0.1:${PORT}`}`);
    if (process.env.RELAY_TEST_PROVIDER === '1' && url.pathname.startsWith('/test-') && await mediaServers.handle(req, res, url.origin, serveClip) !== false) return;
    if (process.env.RELAY_TEST_PROVIDER === '1' && /^\/test-art\/[a-z]+\.svg$/.test(url.pathname)) {
      // Artwork for fixture titles (backdrops, stills, posters): a flat labelled image.
      const label = url.pathname.slice(10, -4);
      res.writeHead(200, { 'content-type': 'image/svg+xml', 'cache-control': 'no-store', 'access-control-allow-origin': '*' });
      return res.end(`<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="#3a5f8a"/><text x="320" y="190" font-size="40" text-anchor="middle" fill="#fff">${label}</text></svg>`);
    }
    if (process.env.RELAY_TEST_PROVIDER === '1' && /^\/test-provider\/(movie|series)\/test-user\/test-pass\/\d+\.[a-z0-9]+$/.test(url.pathname)) return serveFixtureStream(req, res);
    if (process.env.RELAY_TEST_PROVIDER === '1' && url.pathname === '/test-provider/stats') {
      if (url.searchParams.get('reset') === '1') Object.assign(streams, { peak: streams.active, opens: [], refused: 0 });
      if (url.searchParams.has('expired')) fixtureAccount.expired = url.searchParams.get('expired') === '1';
      if (url.searchParams.has('connections')) fixtureAccount.connections = Number(url.searchParams.get('connections')) || 1;
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      return res.end(JSON.stringify(streams));
    }
    if (process.env.RELAY_TEST_PROVIDER === '1' && url.pathname === '/test-provider/player_api.php') {
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store', 'access-control-allow-origin': '*' });
      return res.end(JSON.stringify(providerFixture(url, { activeCons: streams.active, expired: fixtureAccount.expired })));
    }
    if (process.env.RELAY_TEST_PROVIDER === '1' && url.pathname === '/test-m3u/list.m3u') {
      res.writeHead(200, { 'content-type': 'audio/x-mpegurl', 'cache-control': 'no-store', 'access-control-allow-origin': '*' });
      return res.end(fixtureM3u(url.origin));
    }
    if (process.env.RELAY_TEST_PROVIDER === '1' && url.pathname === '/test-m3u/stats') {
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      return res.end(JSON.stringify(m3uStats));
    }
    if (process.env.RELAY_TEST_PROVIDER === '1' && /^\/test-m3u\/stream\/\d\.ts$/.test(url.pathname)) {
      m3uStats.streams += 1;
      res.writeHead(200, { 'content-type': 'video/mp2t', 'cache-control': 'no-store', 'access-control-allow-origin': '*' });
      const reader = createReadStream(fixtureTs(), { highWaterMark: 64 * 1024 });
      reader.on('data', (buf) => { reader.pause(); res.write(buf); setTimeout(() => reader.resume(), 20); });
      reader.on('end', () => res.end());
      res.on('close', () => reader.destroy());
      return;
    }
    let p = decodeURIComponent(url.pathname);
    if (p.endsWith('/')) p += 'index.html';
    const file = path.normalize(path.join(ROOT, p));
    if (!file.startsWith(ROOT + path.sep)) { res.writeHead(403); return res.end(); }
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(body);
  } catch (err) {
    if (err.code !== 'ENOENT' && err.code !== 'EISDIR') console.error('[serve]', req.url, err.message);
    res.writeHead(err.code === 'ENOENT' || err.code === 'EISDIR' ? 404 : 500, { 'content-type': 'text/plain' });
    res.end(err.code === 'ENOENT' || err.code === 'EISDIR' ? 'not found' : 'server error');
  }
}).listen(PORT, '127.0.0.1', () => console.log(`[serve] http://127.0.0.1:${PORT}/ -> ${ROOT}`));
