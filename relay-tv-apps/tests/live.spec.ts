// Live end-to-end tests against the real playlist provider, inside the Electron app.
// Enabled with RELAY_LIVE=1. Credentials come from RELAY_XTREAM_URL / RELAY_XTREAM_USER /
// RELAY_XTREAM_PASS, or, on macOS, from the get.php link in docs/url_connection.rtf.
// The provider allows one concurrent stream, so playback checks run one at a time.
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { waitForBoot, screen } from './helpers';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DESKTOP_DIR = path.join(ROOT, 'desktop');
const electronBinary: string = createRequire(path.join(DESKTOP_DIR, 'package.json'))('electron');
const ENABLED = process.env.RELAY_LIVE === '1';

function credentials() {
  if (process.env.RELAY_XTREAM_URL && process.env.RELAY_XTREAM_USER && process.env.RELAY_XTREAM_PASS) {
    return { url: process.env.RELAY_XTREAM_URL, user: process.env.RELAY_XTREAM_USER, pass: process.env.RELAY_XTREAM_PASS };
  }
  const rtf = path.join(ROOT, 'docs', 'url_connection.rtf');
  if (!existsSync(rtf)) throw new Error('no provider credentials: set RELAY_XTREAM_URL/USER/PASS or add docs/url_connection.rtf');
  const txt = execFileSync('textutil', ['-convert', 'txt', '-stdout', rtf], { encoding: 'utf8' });
  const link = txt.match(/https?:\/\/\S+get\.php\?\S+/)?.[0];
  if (!link) throw new Error('docs/url_connection.rtf has no get.php link');
  const u = new URL(link);
  return { url: `${u.protocol}//${u.host}`, user: u.searchParams.get('username')!, pass: u.searchParams.get('password')! };
}

async function launch(userData: string): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({ executablePath: electronBinary, args: [DESKTOP_DIR], cwd: DESKTOP_DIR, env: { ...process.env, RELAY_USER_DATA: userData } });
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1440, height: 900 });
  return { app, page };
}
const ob = (page: Page) => page.locator('#relay-onboarding');
/** The trial account allows one stream and the panel keeps counting a closed stream for a while:
 *  wait until the account reports no active connection before a playback test starts. */
async function waitForFreeSlot(timeoutMs = 90_000) {
  const c = credentials();
  const u = new URL('player_api.php', (/^https?:\/\//.test(c.url) ? c.url : 'http://' + c.url).replace(/\/?(get|player_api)\.php.*$/, '') + '/');
  u.searchParams.set('username', c.user); u.searchParams.set('password', c.pass);
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const info = await (await fetch(u, { headers: { 'User-Agent': 'RelayTV/2.0' }, signal: AbortSignal.timeout(10_000) })).json();
      if (String(info?.user_info?.active_cons ?? '0') === '0') return;
    } catch { /* transient; keep polling */ }
    await new Promise((r) => setTimeout(r, 3_000));
  }
  console.log('warning: the account still reports an active connection; playback may be refused');
}
/** Boots to Home with the real catalog, importing it first if this data directory has no account yet. */
async function bootConnected(page: Page) {
  await expect(page.locator('[data-screen-label]').first()).toBeVisible({ timeout: 20_000 });
  const connected = await page.evaluate(async () => (await (window as any).relayShell.provider.status()).connected);
  if (!connected) {
    const creds = credentials();
    await page.evaluate((c) => (window as any).relayShell.provider.connect({ name: 'Live Provider', ...c }), creds);
    await page.reload();
  }
  await page.waitForFunction(() => !!(window as any).__relayLive && !!document.querySelector('[data-screen-label="Home"]'), null, { timeout: 120_000 });
  await waitForBoot(page);
}
const primary = (page: Page) => ob(page).locator('.ob-primary');

async function fillSheet(page: Page, c: { name: string; url: string; user: string; pass: string }) {
  await screen(page, 'Sheet').getByText('Continue', { exact: true }).click();
  const inputs = screen(page, 'Sheet').locator('input');
  await expect(inputs).toHaveCount(4);
  await inputs.nth(0).fill(c.name); await inputs.nth(1).fill(c.url); await inputs.nth(2).fill(c.user); await inputs.nth(3).fill(c.pass);
  await screen(page, 'Sheet').getByText('Import', { exact: true }).click();
}

test.describe('Relay TV desktop — live provider (Xtream Codes)', () => {
  test.skip(!ENABLED, 'set RELAY_LIVE=1 (needs network and provider credentials)');
  test.setTimeout(300_000);
  let userData: string;
  const open: ElectronApplication[] = [];
  let diagnostics: string[] = [];
  const launchTracked = async (dir: string) => {
    const r = await launch(dir); open.push(r.app);
    r.app.process().stderr?.on('data', (d) => diagnostics.push('[main] ' + String(d).trim()));
    r.app.process().stdout?.on('data', (d) => diagnostics.push('[main] ' + String(d).trim()));
    r.page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') diagnostics.push(`[renderer ${m.type()}] ${m.text().slice(0, 200)}`); });
    return r;
  };
  test.beforeAll(() => { userData = mkdtempSync(path.join(tmpdir(), 'relay-live-')); });
  test.afterEach(async ({}, info) => {
    if (info.status !== info.expectedStatus) console.log('diagnostics:\n' + diagnostics.filter((l) => /provider|media|relay-|refused|unreachable|503|Error/i.test(l)).slice(-20).join('\n'));
    diagnostics = [];
    while (open.length) await open.pop()!.close().catch(() => {});
  });

  test('first run imports the real playlist, then the app restarts with the real catalog', async () => {
    const creds = credentials();
    const { app, page } = await launchTracked(userData);
    await expect(page.locator('[data-screen-label]').first()).toBeVisible({ timeout: 20_000 });
    await expect(primary(page)).toBeVisible();
    await primary(page).click(); await primary(page).click();
    await expect(screen(page, 'Sheet')).toBeVisible();
    await fillSheet(page, { name: 'Live Provider', ...creds });
    await expect(screen(page, 'Sheet').getByText('Playlist Added')).toBeVisible({ timeout: 240_000 });
    const summary = (await screen(page, 'Sheet').innerText()).replace(/\s+/g, ' ');
    expect(summary).toMatch(/\d{1,3}(,\d{3})+ channels · \d{1,3}(,\d{3})* series · \d{1,3}(,\d{3})* movies/);
    expect(summary).not.toContain('2,418 channels');
    await screen(page, 'Sheet').getByText(/^Done$/).last().click();
    await expect(ob(page).getByText('You’re ready to watch')).toBeVisible();
    await primary(page).click();
    // The shell reloads the window with the imported catalog.
    await page.waitForFunction(() => !!(window as any).__relayLive && !!document.querySelector('[data-screen-label="Home"]'), null, { timeout: 90_000 });
    const live = await page.evaluate(() => { const L = (window as any).__relayLive; return { counts: L.counts, cats: L.liveCats.length, channels: L.channels.length, series: L.series.length, movies: L.movies.length }; });
    expect(live.cats).toBeGreaterThan(10);
    expect(live.channels).toBeGreaterThan(10);
    expect(live.series).toBeGreaterThan(0);
    expect(live.movies).toBeGreaterThan(0);
    // The saved library applies a tick after the reload; poll instead of reading the sidebar once.
    const sidebarText = async () => (await screen(page, 'Main window').locator('aside').innerText()).replace(/\s+/g, ' ');
    await expect.poll(sidebarText, { timeout: 15_000 }).toContain('Live Provider');
    const sidebar = await sidebarText();
    expect(sidebar).toContain(live.counts.live);
    expect(sidebar).toContain(live.counts.series);
    expect(sidebar).toContain(live.counts.movies);
    expect(sidebar).not.toContain('Home Fiber');
    // Credentials are stored encrypted by the OS keychain (safeStorage), never in clear text.
    const stored = JSON.parse(readFileSync(path.join(userData, 'provider.json'), 'utf8'));
    expect(stored.enc, 'credentials must be encrypted').toBeTruthy();
    expect(JSON.stringify(stored)).not.toContain(creds.pass);
    await app.close();
  });

  test('Live TV lists the provider\'s categories and plays a real channel', async () => {
    await waitForFreeSlot();
    const { app, page } = await launchTracked(userData);
    await page.waitForFunction(() => !!(window as any).__relayLive && !!document.querySelector('[data-screen-label="Home"]'), null, { timeout: 90_000 });
    await waitForBoot(page);
    const pick = await page.evaluate(() => { const L = (window as any).__relayLive; const idx = L.liveCats.findIndex((n: string, i: number) => !/acco?unt|information/i.test(n) && L.catChannels(i, []).length > 0); const list = L.catChannels(idx, []); return { cat: L.liveCats[idx], channel: list[0].name, count: list.length }; });
    await page.keyboard.press('Meta+2');
    await expect(screen(page, 'Live TV')).toBeVisible();
    await expect(screen(page, 'Live TV').getByText(pick.cat, { exact: true }).first()).toBeVisible();
    await expect(screen(page, 'Live TV').getByText('LIVE | Football')).toHaveCount(0); // demo categories gone
    await screen(page, 'Live TV').getByText(pick.cat, { exact: true }).first().click();
    await expect(screen(page, 'Live category')).toBeVisible();
    await expect(screen(page, 'Live category').getByText(pick.channel, { exact: true }).first()).toBeVisible();
    await screen(page, 'Live category').getByText(pick.channel, { exact: true }).first().click();
    await expect(screen(page, 'Player')).toBeVisible();
    const video = page.locator('video.relay-video');
    await expect(video).toHaveCount(1);
    await expect.poll(async () => video.evaluate((v: HTMLVideoElement) => ({ t: v.currentTime, w: v.videoWidth })), { timeout: 45_000 }).toMatchObject({ w: expect.any(Number) });
    await expect.poll(async () => video.evaluate((v: HTMLVideoElement) => v.videoWidth), { timeout: 45_000 }).toBeGreaterThan(0);
    const t1 = await video.evaluate((v: HTMLVideoElement) => v.currentTime);
    await expect.poll(async () => video.evaluate((v: HTMLVideoElement) => v.currentTime), { timeout: 30_000 }).toBeGreaterThan(t1 + 2);
    expect(await video.getAttribute('data-relay-stream')).toMatch(/^app:\/\/relay\/stream\/live\/\d+$/);
    await expect(screen(page, 'Player').getByText('Can’t Play This Stream')).toHaveCount(0);
    // Space pauses through the design's own state; Esc closes the player and tears the stream down.
    await page.keyboard.press(' ');
    await expect.poll(async () => video.evaluate((v: HTMLVideoElement) => v.paused)).toBe(true);
    await page.keyboard.press(' ');
    await expect.poll(async () => video.evaluate((v: HTMLVideoElement) => v.paused)).toBe(false);
    await page.keyboard.press('Escape');
    await expect(screen(page, 'Player')).toHaveCount(0);
    await expect(video).toHaveCount(0);
    await app.close();
  });

  test('Live TV rows show the provider\'s real programme guide for channels that have EPG ids', async () => {
    const { app, page } = await launchTracked(userData);
    await bootConnected(page);
    // Pick a category whose channels carry EPG ids (e.g. UK channels) and open it through the UI.
    const pick = await page.evaluate(() => { const L = (window as any).__relayLive; for (let i = 0; i < L.liveCats.length; i++) { const list = L.catChannels(i, []); const withEpg = list.filter((c: any) => c.epg); if (withEpg.length >= 5 && /\bUK\b/i.test(L.liveCats[i])) return { cat: L.liveCats[i], channel: withEpg[0].name }; } for (let i = 0; i < L.liveCats.length; i++) { const list = L.catChannels(i, []); const withEpg = list.filter((c: any) => c.epg); if (withEpg.length >= 5 && /uk|bbc|news/i.test(L.liveCats[i])) return { cat: L.liveCats[i], channel: withEpg[0].name }; } return null; });
    expect(pick, 'the catalog should have a category with EPG channels').not.toBeNull();
    await page.keyboard.press('Meta+2');
    await screen(page, 'Live TV').getByText(pick!.cat, { exact: true }).first().click();
    await expect(screen(page, 'Live category')).toBeVisible();
    // Guide data arrives asynchronously; the visible rows then show real programme times and titles
    // instead of the "12:00 No guide data" placeholder (the design renders the channel objects it registered).
    const list = screen(page, 'Live category');
    const realRows = async () => ((await list.innerText()).replace(/\s+/g, ' ').match(/\d{1,2}:\d{2} (?!No guide data)/g) || []).length;
    await expect.poll(realRows, { timeout: 60_000 }).toBeGreaterThan(0);
    const text = (await list.innerText()).replace(/\s+/g, ' ');
    console.log('guide rows', text.slice(0, 300));
    expect(text).toMatch(/\d{1,2}:\d{2} (?!No guide data)\S/);
    await app.close();
  });

  test('playback session: a movie, an episode and the player controls, streams closed cleanly between them', async () => {
    await waitForFreeSlot();
    const { app, page } = await launchTracked(userData);
    await bootConnected(page);
    const video = page.locator('video.relay-video');
    const player = screen(page, 'Player');
    const sample = () => video.evaluate((v: HTMLVideoElement) => ({ t: (window as any).__relayPlayer.position() as number, w: v.videoWidth, audio: (v as any).webkitAudioDecodedByteCount as number, err: v.error && v.error.code }));
    const t = () => page.evaluate(() => (window as any).__relayPlayer.position() as number);
    const closePlayer = async () => { await page.keyboard.press('Escape'); await expect(video).toHaveCount(0); await page.waitForTimeout(1500); };
    // Titles added minutes ago may not be served yet (the provider answers 406): pick an MKV at least a day old.
    const movie = await page.evaluate(async () => { const L = (window as any).__relayLive; const catalog = await (window as any).relayShell.catalog.get(); const dayAgo = Date.now() / 1000 - 86_400; const old = new Set(catalog.movies.filter((m: any) => m.ext === 'mkv' && m.added && m.added < dayAgo).map((m: any) => m.id)); const m = L.movies.find((x: any) => old.has(x.sid)) || L.movies.find((x: any) => x.ext === 'mkv') || L.movies[0]; return { title: m.title, sid: m.sid, ext: m.ext, kind: 'movie' }; });
    console.log('movie under test:', movie.title, movie.ext);
    // 1. Movie: plays, keeps advancing, decodes audio, seeks.
    await page.evaluate((m) => { const r = (window as any).__relayDesign.findRoot((l: any) => !!l.state.win); r.playVod(m.title, 'Movie', m); }, movie);
    await expect(player).toBeVisible();
    await expect.poll(async () => (await sample()).w, { timeout: 60_000 }).toBeGreaterThan(0);
    const t0 = (await sample()).t;
    await page.waitForTimeout(8_000);
    const after = await sample();
    expect(after.err).toBeNull();
    expect(after.t, 'the movie must keep playing instead of snapping back to 0').toBeGreaterThan(t0 + 5);
    expect(after.audio, 'audio must be decoded').toBeGreaterThan(0);
    await page.evaluate(() => { const r = (window as any).__relayDesign.findRoot((l: any) => !!l.state.win); r.setState({ vodPct: 0.5 }); });
    await expect.poll(async () => (await sample()).t, { timeout: 30_000 }).toBeGreaterThan(600);
    await expect.poll(async () => (await sample()).w, { timeout: 30_000 }).toBeGreaterThan(0);
    // 2. Controls on the same movie: real time labels, skip keys and buttons, pause, subtitles.
    await expect.poll(async () => (await player.innerText()).replace(/\s+/g, ' '), { timeout: 20_000 }).toMatch(/\b\d{1,2}:\d{2}(?::\d{2})?\b.*−\d{1,2}:\d{2}(?::\d{2})?/);
    expect(await player.innerText()).not.toContain('−1:1');
    const before = await t();
    await page.keyboard.press('ArrowRight');
    await expect.poll(t, { timeout: 15_000 }).toBeGreaterThan(before + 8);
    const afterKey = await t();
    await page.keyboard.press('ArrowLeft');
    await expect.poll(t, { timeout: 15_000 }).toBeLessThan(afterKey - 5);
    await page.mouse.move(720, 460);
    const fwdButton = player.locator('[data-relay-transport] [title="Skip Forward (→)"]');
    await expect(fwdButton).toBeVisible();
    const beforeButton = await t();
    await fwdButton.click();
    await expect.poll(t, { timeout: 15_000 }).toBeGreaterThan(beforeButton + 8);
    await page.keyboard.press(' ');
    await expect.poll(async () => video.evaluate((v: HTMLVideoElement) => v.paused)).toBe(true);
    const paused = await t();
    await page.waitForTimeout(1500);
    expect(Math.abs((await t()) - paused)).toBeLessThan(0.5);
    await page.keyboard.press(' ');
    await expect.poll(async () => video.evaluate((v: HTMLVideoElement) => v.paused)).toBe(false);
    await page.keyboard.press('Meta+t');
    await expect.poll(async () => video.evaluate((v: HTMLVideoElement) => Array.from(v.textTracks).filter((x) => x.mode === 'showing').length), { timeout: 20_000 }).toBe(1);
    await expect.poll(async () => video.evaluate((v: HTMLVideoElement) => { const tr = Array.from(v.textTracks).find((x) => x.mode === 'showing'); return tr && tr.cues ? tr.cues.length : 0; }), { timeout: 30_000 }).toBeGreaterThan(0);
    expect(await player.innerText()).not.toContain('We’re not leaving until it’s done');
    await page.keyboard.press('Meta+t');
    await expect.poll(async () => video.evaluate((v: HTMLVideoElement) => Array.from(v.textTracks).filter((x) => x.mode === 'showing').length)).toBe(0);
    await closePlayer();
    // 3. Series episode: plays and keeps advancing.
    const series = await page.evaluate(() => (window as any).__relayLive.series[0]);
    await page.evaluate(async (sr) => { const r = (window as any).__relayDesign.findRoot((l: any) => !!l.state.win); await (window as any).__relayCatalogUI.playSeries(r, sr); }, series);
    await expect(player).toBeVisible({ timeout: 30_000 });
    await expect.poll(async () => (await sample()).w, { timeout: 60_000 }).toBeGreaterThan(0);
    const s0 = (await sample()).t;
    await page.waitForTimeout(8_000);
    const s1 = await sample();
    expect(s1.t, 'the episode must keep playing').toBeGreaterThan(s0 + 5);
    expect(s1.audio).toBeGreaterThan(0);
    await closePlayer();
    await app.close();
  });

  test('wrong password is rejected with the design\'s own alert and nothing is stored', async () => {
    const creds = credentials();
    const scratch = mkdtempSync(path.join(tmpdir(), 'relay-live-bad-'));
    const { app, page } = await launchTracked(scratch);
    await expect(primary(page)).toBeVisible({ timeout: 20_000 });
    await primary(page).click(); await primary(page).click();
    await fillSheet(page, { name: 'Bad', url: creds.url, user: creds.user, pass: 'definitely-wrong' });
    await expect(screen(page, 'Alert')).toBeVisible({ timeout: 120_000 });
    await expect(screen(page, 'Alert').getByText('Couldn’t add playlist')).toBeVisible();
    await expect(screen(page, 'Alert').getByText(/Invalid username or password|could not reach|server/i)).toBeVisible();
    await screen(page, 'Alert').getByText('OK', { exact: true }).click();
    await expect(screen(page, 'Sheet')).toHaveCount(0);
    await expect(ob(page).getByText('Add your first playlist')).toBeVisible();
    expect(existsSync(path.join(scratch, 'provider.json'))).toBe(false);
    expect(existsSync(path.join(scratch, 'catalog.json'))).toBe(false);
    await app.close();
  });
});
