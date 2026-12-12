// HDR flagging on the real Electron app (macOS): a tiny HEVC 10-bit PQ clip (HDR10) is served by a
// throwaway Xtream-style server; the desktop media engine probes it with the bundled ffprobe and the
// player reports "HDR10" in __relayPlayer.info() and in the quality tag. shell/hdr.js is evaluated in the
// page when the bundle does not inject it yet (scripts/build-www.mjs wiring is separate).
import { test, expect, _electron as electron } from '@playwright/test';
import { createRequire } from 'node:module';
import path from 'node:path';
import http from 'node:http';
import { mkdtempSync, readFileSync, statSync, createReadStream, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import { waitForBoot } from './helpers';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP_DIR = path.resolve(HERE, '..', 'desktop');
const electronBinary: string = createRequire(path.join(DESKTOP_DIR, 'package.json'))('electron');
const FFMPEG = '/opt/homebrew/bin/ffmpeg';
const HDR_JS = readFileSync(path.resolve(HERE, '..', 'shell', 'hdr.js'), 'utf8');

function hdr10Clip(dir: string): string {
  const out = path.join(dir, 'hdr10.mp4');
  execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=25:d=6', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=6',
    '-c:v', 'libx265', '-pix_fmt', 'yuv420p10le', '-x265-params', 'log-level=error:keyint=25:colorprim=bt2020:transfer=smpte2084:colormatrix=bt2020nc',
    '-color_trc', 'smpte2084', '-color_primaries', 'bt2020', '-colorspace', 'bt2020nc', '-tag:v', 'hvc1', '-c:a', 'aac', '-shortest', '-movflags', '+faststart', out]);
  return out;
}

function provider(file: string) {
  const size = statSync(file).size;
  const api: Record<string, unknown> = {
    '': { user_info: { auth: 1, status: 'Active', exp_date: String(Math.floor(Date.now() / 1000) + 86400), max_connections: '2', active_cons: '0', allowed_output_formats: ['ts'] }, server_info: {} },
    get_live_categories: [], get_live_streams: [], get_series_categories: [], get_series: [],
    get_vod_categories: [{ category_id: '1', category_name: 'HDR' }],
    get_vod_streams: [{ stream_id: 1, name: 'HDR Fixture', category_id: '1', container_extension: 'mp4' }],
    get_vod_info: { info: { name: 'HDR Fixture', plot: 'PQ test clip.', duration_secs: 6, video: { width: 1280, height: 720, codec_name: 'hevc', color_transfer: 'smpte2084' } }, movie_data: { stream_id: 1, name: 'HDR Fixture' } },
  };
  return http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://x');
    if (url.pathname === '/player_api.php') {
      const ok = url.searchParams.get('username') === 'u' && url.searchParams.get('password') === 'p';
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(ok ? api[url.searchParams.get('action') || ''] ?? [] : { user_info: { auth: 0 } }));
      return;
    }
    if (url.pathname === '/movie/u/p/1.mp4') {
      const m = /bytes=(\d+)-(\d*)/.exec(String(req.headers.range || ''));
      const start = m ? Number(m[1]) : 0, end = m && m[2] ? Number(m[2]) : size - 1;
      res.writeHead(m ? 206 : 200, { 'content-type': 'video/mp4', 'accept-ranges': 'bytes', 'content-length': end - start + 1, ...(m ? { 'content-range': `bytes ${start}-${end}/${size}` } : {}) });
      createReadStream(file, { start, end }).pipe(res);
      return;
    }
    res.writeHead(404).end();
  });
}

test('Electron: the desktop engine flags an HDR10 clip and the player shows it', async () => {
  test.skip(!existsSync(FFMPEG), 'Homebrew ffmpeg (libx265) is required to make the clip');
  test.setTimeout(120_000);
  const dir = mkdtempSync(path.join(tmpdir(), 'relay-hdr-e2e-'));
  const server = provider(hdr10Clip(dir));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const app = await electron.launch({ executablePath: electronBinary, args: [DESKTOP_DIR], cwd: DESKTOP_DIR, env: { ...process.env, RELAY_USER_DATA: mkdtempSync(path.join(tmpdir(), 'relay-hdr-ud-')) } });
  try {
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1440, height: 900 });
    await waitForBoot(page);
    await page.evaluate((url) => (window as any).relayShell.provider.connect({ name: 'HDR', url, user: 'u', pass: 'p' }), origin);
    await page.reload();
    await page.waitForFunction(() => (window as any).__relayLive?.playlist?.name === 'HDR', null, { timeout: 30_000 });
    await waitForBoot(page);
    if (!(await page.evaluate(() => !!(window as any).RelayHdr))) await page.evaluate((src) => { (0, eval)(src); }, HDR_JS); // the app CSP blocks inline <script> but allows eval

    // The engine's probe (bundled ffprobe) reports the range inside `video`, which crosses IPC.
    const media = await page.evaluate(() => (window as any).relayShell.media.info('movie', 1, 'mp4'));
    expect(media.video.hdr).toBe('HDR10');
    expect(media.video.colorTransfer).toBe('smpte2084');
    expect(media.video.bitDepth).toBe(10);

    await page.evaluate(() => { const r = (window as any).__relayDesign.findRoot((c: any) => typeof c.playVod === 'function'); const L = (window as any).__relayLive; r.playVod(L.movies[0].title, 'Movie', L.movies[0]); });
    await expect.poll(() => page.evaluate(() => (window as any).__relayPlayer.info()?.hdr), { timeout: 30_000 }).toBe('HDR10');
    const info = await page.evaluate(() => (window as any).__relayPlayer.info());
    expect(info.colorPrimaries).toBe('bt2020');
    expect(info.bitDepth).toBe(10);
    expect(typeof info.displayHdr).toBe('boolean');
    const tags = await page.evaluate(() => (window as any).__relayDesign.findRoot((c: any) => typeof c.playVod === 'function').renderVals().player.tags);
    expect(tags).toContain('720p · HDR10');
    // Info panel (I): a "Dynamic range" row with the format, tone-mapped note only on an SDR screen.
    await page.keyboard.press('i');
    const grid = page.locator('.rp-kv');
    await expect(grid).toContainText('Dynamic range');
    const range = await grid.locator('div', { hasText: /^Dynamic range$/ }).locator('xpath=following-sibling::div[1]').textContent();
    expect(range).toBe(info.displayHdr ? 'HDR10 · 10-bit' : 'HDR10 · 10-bit · your display is SDR, shown tone-mapped');
  } finally {
    await app.close();
    server.close();
  }
});
