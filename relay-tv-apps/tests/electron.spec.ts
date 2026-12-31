import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { createRequire } from 'node:module';
import path from 'node:path';
import { mkdtempSync, statSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { collectErrors, waitForBoot } from './helpers';
import { desktopFlows } from './flows/desktop';
import { onboardingFlows } from './flows/onboarding';
import { profileFlows, settingsEntryFlow } from './flows/profiles';

const DESKTOP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'desktop');
const electronBinary: string = createRequire(path.join(DESKTOP_DIR, 'package.json'))('electron');
// RELAY_PACKAGED_APP=<path to the app's executable> runs the same flows against a packaged build
// (e.g. desktop/dist/mac-arm64/Relay TV.app/Contents/MacOS/Relay TV) instead of the source tree.
const PACKAGED_APP = process.env.RELAY_PACKAGED_APP || '';

// Each launch gets its own scratch app-data directory: these flows exercise the design's demo
// state and must not see (or touch) a playlist connected on this machine.
async function launch(): Promise<{ app: ElectronApplication; page: Page }> {
  const userData = mkdtempSync(path.join(tmpdir(), 'relay-electron-'));
  const app = await electron.launch({ executablePath: PACKAGED_APP || electronBinary, args: PACKAGED_APP ? [] : [DESKTOP_DIR], cwd: DESKTOP_DIR, env: { ...process.env, RELAY_USER_DATA: userData } });
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1440, height: 900 });
  return { app, page };
}

test.describe('Relay TV desktop — Electron app', () => {
  test('serves the bundle over app:// with a frameless 1440×900 window', async () => {
    const { app, page } = await launch();
    const errs = collectErrors(page);
    await waitForBoot(page);
    expect(page.url()).toBe('app://relay/index.html');
    const info = await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; return { size: w.getSize(), minSize: w.getMinimumSize(), title: w.getTitle(), visible: w.isVisible() }; });
    expect(info.size).toEqual([1440, 900]);
    expect(info.minSize).toEqual([960, 600]);
    expect(info.title).toBe('Relay TV');
    expect(info.visible).toBe(true);
    expect(await page.evaluate(() => (window as any).relayShell?.kind)).toBe('electron');
    errs.assertClean();
    await app.close();
  });
  test('the design window fills the app window; ⌘M, ⌃⌘F and ⌘W drive the real window', async () => {
    const { app, page } = await launch();
    await waitForBoot(page);
    const winState = () => app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; return w ? { minimized: w.isMinimized(), full: w.isFullScreen(), count: BrowserWindow.getAllWindows().length } : { count: 0 }; });
    const geometry = async () => { const b = (await page.locator('[data-screen-label="Main window"]').boundingBox())!; return [b.x, b.y, b.width, b.height].map(Math.round); };
    await expect.poll(geometry, { timeout: 5_000 }).toEqual([0, 0, 1440, 900]);
    if (process.platform === 'darwin') await expect(page.locator('[title="Close (⌘W)"]')).toBeHidden();
    else await expect(page.locator('[title="Close (⌘W)"]')).toBeVisible();
    await page.keyboard.press('Control+Meta+f');
    await expect.poll(async () => (await winState()).full, { timeout: 15_000 }).toBe(true);
    await page.keyboard.press('Control+Meta+f');
    await expect.poll(async () => (await winState()).full, { timeout: 15_000 }).toBe(false);
    // macOS ignores minimising while the full-screen animation still runs (any app's window).
    await expect(async () => { await page.keyboard.press('Meta+m'); await expect.poll(async () => (await winState()).minimized, { timeout: 1500 }).toBe(true); }).toPass({ timeout: 10_000 });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].restore());
    // ⌘W closes the design's Settings window first, then the app window.
    await page.keyboard.press('Meta+,');
    await expect(page.locator('[data-screen-label="Settings window"]')).toBeVisible();
    await page.keyboard.press('Meta+w');
    await expect(page.locator('[data-screen-label="Settings window"]')).toHaveCount(0);
    expect((await winState()).count).toBe(1);
    // The window closes on keydown, so the key-up may never be delivered.
    await page.keyboard.press('Meta+w').catch(() => {});
    await expect.poll(async () => (await winState()).count).toBe(0);
    await app.close();
  });
  test('the Settings window keeps its own close control (only the main window\'s traffic lights are replaced)', async () => {
    const { app, page } = await launch();
    await waitForBoot(page);
    await page.keyboard.press('Meta+,');
    const settings = page.locator('[data-screen-label="Settings window"]');
    await expect(settings).toBeVisible();
    const close = settings.locator('[title="Close (⌘W)"]');
    await expect(close).toBeVisible();
    await close.click();
    await expect(settings).toHaveCount(0);
    await app.close();
  });
  test('Settings ▸ Playlists ▸ + opens the Add Playlist sheet in front of the Settings window', async () => {
    const { app, page } = await launch();
    await waitForBoot(page);
    await page.keyboard.press('Meta+,');
    const settings = page.locator('[data-screen-label="Settings window"]');
    await expect(settings).toBeVisible();
    await settings.getByText('Playlists', { exact: true }).first().click();
    await settings.getByText('+', { exact: true }).click();
    const sheet = page.locator('[data-screen-label="Sheet"]');
    await expect(sheet).toBeVisible();
    // Playwright refuses clicks on elements covered by another element: the sheet must be in front.
    await sheet.getByText('Continue', { exact: true }).click({ timeout: 5_000 });
    await expect(sheet.locator('input')).toHaveCount(4);
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
    await expect(settings).toBeVisible(); // Settings is still open and usable afterwards
    await settings.getByText('General', { exact: true }).first().click({ timeout: 5_000 });
    await app.close();
  });
  test('the player shows transport buttons that drive the design (pause, previous/next channel)', async () => {
    const { app, page } = await launch();
    await waitForBoot(page);
    await page.evaluate(() => (window as any).relayShell.provider.connect({ name: 'Transport', url: 'http://127.0.0.1:4173/test-provider', user: 'test-user', pass: 'test-pass' }));
    await page.reload();
    await page.waitForFunction(() => (window as any).__relayLive?.playlist?.name === 'Transport');
    await waitForBoot(page);
    await page.evaluate(() => { const r = (window as any).__relayDesign.findRoot((l: any) => !!l.state.win); r.playChannel(0); });
    const player = page.locator('[data-screen-label="Player"]');
    await expect(player).toBeVisible();
    await page.mouse.move(700, 450);
    const bar = player.locator('[data-relay-transport]');
    await expect(bar.locator('[title="Play/Pause (Space)"]')).toBeVisible();
    await expect(bar.locator('[title="Previous Channel (↑)"]')).toBeVisible();
    await expect(bar.locator('[title="Next Channel (↓)"]')).toBeVisible();
    await bar.locator('[title="Play/Pause (Space)"]').click();
    expect(await page.evaluate(() => (window as any).__relayDesign.findRoot((l: any) => !!l.state.win).state.paused)).toBe(true);
    await bar.locator('[title="Play/Pause (Space)"]').click();
    expect(await page.evaluate(() => (window as any).__relayDesign.findRoot((l: any) => !!l.state.win).state.paused)).toBe(false);
    await app.close();
  });
  test('the player reports the real window fullscreen state on its one toggle button and offers the extended More menu', async () => {
    const { app, page } = await launch();
    await waitForBoot(page);
    await page.evaluate(() => (window as any).relayShell.provider.connect({ name: 'Full', url: 'http://127.0.0.1:4173/test-provider', user: 'test-user', pass: 'test-pass' }));
    await page.reload();
    await page.waitForFunction(() => (window as any).__relayLive?.playlist?.name === 'Full');
    await waitForBoot(page);
    await page.evaluate(() => { const r = (window as any).__relayDesign.findRoot((l: any) => !!l.state.win); const L = (window as any).__relayLive; r.playVod(L.movies[0].title, 'Movie', L.movies[0]); });
    const player = page.locator('[data-screen-label="Player"]');
    await expect(player).toBeVisible();
    await page.mouse.move(700, 450);
    const cluster = player.locator('.rp-cluster.rp-extras');
    await expect(cluster.locator('[title="Full Screen (F)"]')).toBeVisible();
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFullScreen())).toBe(false);
    await cluster.locator('[title="Full Screen (F)"]').click();
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFullScreen()), { timeout: 15_000 }).toBe(true);
    await expect(cluster.locator('[title="Exit Full Screen (F)"]')).toBeVisible({ timeout: 15_000 });
    await page.keyboard.press('f');
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFullScreen()), { timeout: 15_000 }).toBe(false);
    await expect(cluster.locator('[title="Full Screen (F)"]')).toBeVisible({ timeout: 15_000 });
    await player.locator('[title="More"]').dispatchEvent('mousedown', { clientX: 1300, clientY: 30 });
    for (const label of ['Playback Speed (1×)…', 'Aspect Ratio…', 'Subtitles…', 'Deinterlace…', 'Lock Controls', 'Stream Info', 'Copy Stream URL']) await expect(page.getByText(label, { exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await expect(player).toHaveCount(0);
    await app.close();
  });
  test('⌘[ closes an open player instead of being ignored', async () => {
    const { app, page } = await launch();
    await waitForBoot(page);
    await page.evaluate(() => (window as any).relayShell.provider.connect({ name: 'Back', url: 'http://127.0.0.1:4173/test-provider', user: 'test-user', pass: 'test-pass' }));
    await page.reload();
    await page.waitForFunction(() => (window as any).__relayLive?.playlist?.name === 'Back');
    await waitForBoot(page);
    await page.evaluate(() => { const r = (window as any).__relayDesign.findRoot((l: any) => !!l.state.win); r.playChannel(0); });
    await expect(page.locator('[data-screen-label="Player"]')).toBeVisible();
    // The sidebar moves the OS window, but not while the player covers it: a drag region would
    // swallow real clicks on the player's Back button (synthetic clicks never notice).
    const region = () => page.locator('[data-screen-label="Main window"] aside').first().evaluate((el) => getComputedStyle(el).getPropertyValue('-webkit-app-region') || (getComputedStyle(el) as any).webkitAppRegion);
    await expect.poll(region).toBe('no-drag');
    await page.keyboard.press('Meta+[');
    await expect(page.locator('[data-screen-label="Player"]')).toHaveCount(0);
    await expect(page.locator('[data-screen-label="Home"]')).toBeVisible();
    await expect.poll(region).toBe('drag');
    await app.close();
  });
  test('movies play through the single-connection cache: drag-to-scrub seeks once and never opens a second provider connection', async () => {
    test.setTimeout(150_000);
    const { app, page } = await launch();
    await waitForBoot(page);
    await page.evaluate(() => (window as any).relayShell.provider.connect({ name: 'Scrub', url: 'http://127.0.0.1:4173/test-provider', user: 'test-user', pass: 'test-pass' }));
    await page.reload();
    await page.waitForFunction(() => (window as any).__relayLive?.playlist?.name === 'Scrub');
    await waitForBoot(page);
    const stats = async () => (await fetch('http://127.0.0.1:4173/test-provider/stats')).json();
    await fetch('http://127.0.0.1:4173/test-provider/stats?reset=1');
    await page.evaluate(() => { const r = (window as any).__relayDesign.findRoot((c: any) => typeof c.playVod === 'function'); const L = (window as any).__relayLive; r.playVod(L.movies[0].title, 'Movie', L.movies[0]); });
    const time = () => page.evaluate(() => (window as any).__relayPlayer.position());
    await expect.poll(time, { timeout: 30_000 }).toBeGreaterThan(1);
    await expect.poll(() => page.evaluate(() => (window as any).__relayPlayer.duration()), { timeout: 30_000 }).toBeGreaterThan(100);
    // The light bar shows what is really loaded (ahead of the playhead), and tags/length are real.
    const progress = () => page.evaluate(() => { const v = (window as any).__relayDesign.findRoot((c: any) => typeof c.playVod === 'function').renderVals().player; return { buf: parseFloat(v.buf), pct: parseFloat(v.pct), tags: v.tags, right: v.right }; });
    await expect.poll(async () => { const b = await progress(); return b.buf > b.pct; }, { timeout: 20_000 }).toBe(true);
    await expect.poll(async () => (await progress()).tags, { timeout: 20_000 }).toContain('SD'); // read from the file in the background
    const shown = await progress();
    expect(shown.tags).not.toContain('4K');
    expect(shown.right).toMatch(/^−1:\d\d$/);
    // Drag the real seek bar with the mouse: the bar and tooltip follow, the stream seeks on release.
    await page.mouse.move(700, 450);
    const bar = page.locator('[data-relay-seekbar]');
    await expect(bar).toBeVisible();
    const box = (await bar.boundingBox())!;
    const y = box.y + box.height / 2;
    await page.mouse.move(box.x + box.width * 0.15, y);
    await page.mouse.down();
    const opensAtDragStart = (await stats()).opens.length;
    for (let i = 1; i <= 12; i++) await page.mouse.move(box.x + box.width * (0.15 + 0.05 * i), y);
    await expect(page.locator('.rp-seek-tip.rp-show')).toBeVisible();
    await expect(page.locator('.rp-seek-tip')).toHaveText(/^1:[23]\d$/);
    expect((await stats()).opens.length - opensAtDragStart, 'dragging alone never seeks the stream').toBeLessThanOrEqual(1);
    await page.mouse.up();
    await expect.poll(time, { timeout: 30_000 }).toBeGreaterThan(85);
    expect(await time()).toBeLessThan(100);
    await expect(page.locator('.rp-spinner.rp-show')).toHaveCount(0, { timeout: 30_000 });
    // Seeking back into data that is already downloaded never asks the provider again.
    // Wait until the whole title is cached: the provider idle and no new downloads for three polls in
    // a row (the cache pauses ~0.7 s between its own connections, so one quiet poll is not enough).
    let lastOpens = -1, quiet = 0;
    await expect.poll(async () => { const st = await stats(); quiet = st.active === 0 && st.opens.length === lastOpens ? quiet + 1 : 0; lastOpens = st.opens.length; return quiet >= 3; }, { timeout: 60_000, intervals: [1_500] }).toBe(true);
    const opensBefore = (await stats()).opens.length;
    await page.mouse.move(700, 450);
    await page.mouse.click(box.x + box.width * 0.2, y);
    await expect.poll(time, { timeout: 10_000 }).toBeLessThan(40);
    const after = await stats();
    console.log('OPENS', JSON.stringify(after.opens));
    expect(after.opens.length, 'a seek inside the cached title reuses the cache').toBe(opensBefore);
    expect(after.peak, 'never more than one provider connection').toBe(1);
    expect(after.refused, 'the provider never had to refuse a second connection').toBe(0);
    await app.close();
  });
  test('an expired provider trial shows a red alert on the playlist, a red Settings badge and a clear player error', async () => {
    const { app, page } = await launch();
    await waitForBoot(page);
    await page.evaluate(() => (window as any).relayShell.provider.connect({ name: 'Trial', url: 'http://127.0.0.1:4173/test-provider', user: 'test-user', pass: 'test-pass' }));
    await fetch('http://127.0.0.1:4173/test-provider/stats?expired=1');
    try {
      await page.reload();
      await page.waitForFunction(() => (window as any).__relayLive?.playlist?.name === 'Trial');
      await waitForBoot(page);
      const alert = page.locator('aside [data-relay-account-alert]');
      await expect(alert).toBeVisible({ timeout: 15_000 });
      await expect(alert).toHaveAttribute('aria-label', /trial expired on .+ Renew it with your provider/);
      expect(await alert.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(255, 69, 58)');
      await page.keyboard.press('Meta+,');
      const settings = page.locator('[data-screen-label="Settings window"]');
      await settings.getByText('Playlists', { exact: true }).first().click();
      const badge = settings.getByText('Trial expired', { exact: true }).last();
      await expect(badge).toBeVisible({ timeout: 15_000 });
      expect(await badge.evaluate((el) => getComputedStyle(el).color)).toBe('rgb(255, 69, 58)');
      await page.keyboard.press('Meta+w');
      await page.evaluate(() => { const r = (window as any).__relayDesign.findRoot((c: any) => typeof c.playVod === 'function'); const L = (window as any).__relayLive; r.playVod(L.movies[0].title, 'Movie', L.movies[0]); });
      await expect(page.getByText(/Your provider trial expired on .+ Renew it with your provider/).first()).toBeVisible({ timeout: 30_000 });
      // An active account shows no alert.
      await fetch('http://127.0.0.1:4173/test-provider/stats?expired=0');
      await page.evaluate(() => (window as any).__relayAccount.refresh(true));
      await expect(alert).toHaveCount(0);
    } finally { await fetch('http://127.0.0.1:4173/test-provider/stats?expired=0'); }
    await app.close();
  });
  test('live channel badges show the provider logo once it has loaded', async () => {
    const { app, page } = await launch();
    await waitForBoot(page);
    await page.evaluate(() => (window as any).relayShell.provider.connect({ name: 'Logos', url: 'http://127.0.0.1:4173/test-provider', user: 'test-user', pass: 'test-pass' }));
    await page.reload();
    await page.waitForFunction(() => (window as any).__relayLive?.playlist?.name === 'Logos');
    await waitForBoot(page);
    // Every badge for the fixture channel ("FC") draws the logo and hides the initials.
    // The badge is the innermost <div> whose whole text is the initials (the design wraps text nodes).
    const badges = async () => page.evaluate(() => [...document.querySelectorAll('div')]
      .filter((el) => (el.textContent || '').trim() === 'FC' && !el.querySelector('div') && (el as HTMLElement).offsetWidth > 0)
      .map((el) => { const cs = getComputedStyle(el); return { image: cs.backgroundImage, color: cs.color }; }));
    await expect.poll(async () => (await badges()).length).toBeGreaterThan(0);
    await expect.poll(async () => (await badges()).every((b) => b.image.includes('app://relay/logo?u=' + encodeURIComponent('http://127.0.0.1:4173/test-art/logo.svg')) && b.color === 'rgba(0, 0, 0, 0)'), { timeout: 10_000 }).toBe(true);
    // Live TV (the guide grid, another badge layout) does the same.
    await page.locator('aside').getByText('Live TV', { exact: true }).click();
    await expect(page.locator('[data-screen-label="TV Guide"]')).toBeVisible();
    await expect.poll(async () => { const b = await badges(); return b.length > 0 && b.every((x) => x.image.includes('app://relay/logo?u=' + encodeURIComponent('http://127.0.0.1:4173/test-art/logo.svg'))); }, { timeout: 10_000 }).toBe(true);
    await app.close();
  });
  test('a saved login macOS Keychain will not unlock asks to relaunch and allow access instead of showing an empty library', async () => {
    const { app, page } = await launch();
    await waitForBoot(page);
    await page.evaluate(() => (window as any).relayShell.provider.connect({ name: 'Keychain', url: 'http://127.0.0.1:4173/test-provider', user: 'test-user', pass: 'test-pass' }));
    await page.reload();
    await page.waitForFunction(() => (window as any).__relayLive?.playlist?.name === 'Keychain');
    await waitForBoot(page);
    const savedLibrary = () => page.evaluate(() => localStorage.getItem('relay.library.v1'));
    await expect.poll(savedLibrary).toContain('Keychain');
    const before = await savedLibrary();
    // What a re-signed app sees when the Keychain prompt is denied or cannot be shown (screen locked).
    await app.evaluate(({ app: electronApp, safeStorage }) => {
      const g = globalThis as any;
      g.__relayKeychain = { available: safeStorage.isEncryptionAvailable, decrypt: safeStorage.decryptString, relaunch: electronApp.relaunch, quit: electronApp.quit, relaunched: 0 };
      safeStorage.isEncryptionAvailable = () => false;
      safeStorage.decryptString = () => { throw new Error('Error while decrypting the ciphertext provided to safeStorage.decryptString. Decryption is not available.'); };
      electronApp.relaunch = () => { g.__relayKeychain.relaunched++; };
      electronApp.quit = () => {};
    });
    await page.reload();
    await waitForBoot(page);
    await expect(page.getByText('Allow Keychain access', { exact: true })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(/Choose Relaunch, then click Always Allow/)).toBeVisible();
    await expect(page.getByText('Reconnect your playlist', { exact: true })).toHaveCount(0);
    // The saved playlist keeps its name; none of the design's demo playlists or demo alerts appear.
    await expect(page.getByText('Keychain', { exact: true }).first()).toBeVisible();
    for (const demo of ['Home Fiber', 'Sports Pack', 'Euro Mix']) await expect(page.getByText(demo)).toHaveCount(0);
    expect(await savedLibrary()).toBe(before);
    expect((await page.evaluate(() => (window as any).relayShell.provider.status())).credentials).toBe('locked');
    await page.getByText('Relaunch', { exact: true }).click();
    await expect.poll(() => app.evaluate(() => (globalThis as any).__relayKeychain.relaunched)).toBe(1);
    // Once access is allowed the saved library loads again — nothing had to be re-imported.
    await app.evaluate(({ app: electronApp, safeStorage }) => { const k = (globalThis as any).__relayKeychain; safeStorage.isEncryptionAvailable = k.available; safeStorage.decryptString = k.decrypt; electronApp.relaunch = k.relaunch; electronApp.quit = k.quit; });
    await page.reload();
    await page.waitForFunction(() => (window as any).__relayLive?.playlist?.name === 'Keychain');
    expect((await page.evaluate(() => (window as any).relayShell.provider.status())).credentials).toBe('ok');
    await app.close();
  });
  test('downloads: right-click Download saves to the chosen folder, pause/resume work, it plays offline and Remove deletes the file', async () => {
    test.setTimeout(150_000);
    const { app, page } = await launch();
    await waitForBoot(page);
    await page.evaluate(() => (window as any).relayShell.provider.connect({ name: 'Offline', url: 'http://127.0.0.1:4173/test-provider', user: 'test-user', pass: 'test-pass' }));
    await page.reload();
    await page.waitForFunction(() => (window as any).__relayLive?.playlist?.name === 'Offline');
    await waitForBoot(page);
    const folder = mkdtempSync(path.join(tmpdir(), 'relay-downloads-'));
    await page.evaluate((dir) => (window as any).relayShell.downloads.setFolder(dir), folder);
    const stats = async () => (await fetch('http://127.0.0.1:4173/test-provider/stats')).json();
    // Movies ▸ All ▸ right-click the poster ▸ Download
    await page.evaluate(() => { const r = (window as any).__relayDesign.findRoot((c: any) => typeof c.playVod === 'function'); r.nav('movies'); r.setState({ vodCat: 'All', bCat: 'All', libraryBrowsePage: 0 }); });
    await page.locator('[data-screen-label="Browse"]').getByText('Fixture Movie', { exact: true }).first().click({ button: 'right' });
    await page.getByText('Download', { exact: true }).last().click();
    await expect(page.getByText('Downloading “Fixture Movie”')).toBeVisible();
    await page.getByText('Downloads', { exact: true }).first().click();
    const screenEl = page.locator('[data-screen-label="Downloads"]');
    await expect(screenEl.getByText(/Downloading · \d+%/)).toBeVisible({ timeout: 20_000 });
    await expect(screenEl.getByText(/in .*relay-downloads-/)).toBeVisible();
    await screenEl.locator('[title="Pause"]').click();
    await expect(screenEl.getByText(/^Paused · \d+%/)).toBeVisible();
    await screenEl.locator('[title="Resume"]').click();
    await expect(screenEl.getByText(/Ready to watch offline/)).toBeVisible({ timeout: 60_000 });
    const file = path.join(folder, 'Fixture Movie.mp4');
    const clip = path.join(tmpdir(), 'relay-fixture-clip-v1.mp4');
    expect(statSync(file).size).toBe(statSync(clip).size);
    expect(readFileSync(file).equals(readFileSync(clip))).toBe(true);
    // Plays from disk: the provider is not asked for anything.
    await expect.poll(async () => (await stats()).active, { timeout: 10_000 }).toBe(0);
    const opens = (await stats()).opens.length;
    await screenEl.locator('[title="Play"]').click();
    await expect.poll(() => page.evaluate(() => (window as any).__relayPlayer.position()), { timeout: 20_000 }).toBeGreaterThan(1);
    expect((await stats()).opens.length).toBe(opens);
    await page.keyboard.press('Escape');
    // Settings ▸ General shows the chosen folder.
    await page.keyboard.press('Meta+,');
    const settings = page.locator('[data-screen-label="Settings window"]');
    await settings.getByText('General', { exact: true }).last().click(); // the tab (the title bar repeats the name)
    await expect(settings.getByText('Download folder', { exact: true })).toBeVisible();
    await expect(settings.getByText(/relay-downloads-/).first()).toBeVisible();
    await page.keyboard.press('Meta+w');
    // Right-click ▸ Remove Download deletes the file.
    await screenEl.getByText('Fixture Movie', { exact: true }).first().click({ button: 'right' });
    await page.getByText('Remove Download', { exact: true }).click();
    await page.locator('[data-screen-label="Alert"]').getByText('Remove', { exact: true }).click();
    await expect(screenEl.getByText('No Downloads', { exact: true })).toBeVisible();
    expect(existsSync(file)).toBe(false);
    await app.close();
  });
  test('an M3U entry that is a video file plays from its start, not as a live broadcast', async () => {
    const { app, page } = await launch();
    await waitForBoot(page);
    await page.evaluate(() => (window as any).relayShell.provider.connect({ type: 'file', fileName: 'films.m3u', name: 'Films', content: '#EXTM3U\n#EXTINF:-1,Fixture Film\nhttp://127.0.0.1:4173/test-provider/movie/test-user/test-pass/22.mp4\n' }));
    await page.reload();
    await page.waitForFunction(() => (window as any).__relayLive?.playlist?.name === 'Films');
    await waitForBoot(page);
    await page.evaluate(() => { const r = (window as any).__relayDesign.findRoot((c: any) => typeof c.playVod === 'function'); r.setState({ player: { live: true, ch: (window as any).__relayLive.channels[0].i } }); });
    const video = () => page.evaluate(() => { const v = document.querySelector('video'); return v ? { at: v.currentTime, src: v.src, seekable: Number.isFinite(v.duration) && v.duration > 0 } : null; });
    await expect.poll(async () => (await video())?.at ?? 0, { timeout: 20_000 }).toBeGreaterThan(1);
    const playing = (await video())!;
    expect(playing.src).toMatch(/^app:\/\/relay\/stream\/live\//); // the media element reads it directly, no TS engine or conversion
    expect(playing.at).toBeLessThan(15);
    expect(playing.seekable).toBe(true);
    await app.close();
  });
  test('downloads: the detail page button and the episode menu queue downloads', async () => {
    const { app, page } = await launch();
    await waitForBoot(page);
    await page.evaluate(() => (window as any).relayShell.provider.connect({ name: 'Buttons', url: 'http://127.0.0.1:4173/test-provider', user: 'test-user', pass: 'test-pass' }));
    await page.reload();
    await page.waitForFunction(() => (window as any).__relayLive?.playlist?.name === 'Buttons');
    await waitForBoot(page);
    const folder = mkdtempSync(path.join(tmpdir(), 'relay-downloads-'));
    await page.evaluate((dir) => (window as any).relayShell.downloads.setFolder(dir), folder);
    const open = (kind: string) => page.evaluate((k) => { const r = (window as any).__relayDesign.findRoot((c: any) => typeof c.playVod === 'function'); const L = (window as any).__relayLive; const it = k === 'movie' ? L.movies[0] : L.series[0]; r.openTitle(it.title, k, it); }, kind);
    await open('movie');
    const detail = page.locator('[data-screen-label="Detail"]');
    await detail.locator('[title="Download"]').click();
    await expect(page.getByText('Downloading “Fixture Movie”')).toBeVisible();
    await expect(detail.locator('[title^="In Downloads"], [title^="Downloaded"]').first()).toBeVisible();
    await open('series');
    await expect(detail.getByText(/Fixture Episode/).first()).toBeVisible();
    await detail.getByText(/Fixture Episode/).first().click({ button: 'right' });
    await page.getByText('Download Episode', { exact: true }).click();
    await expect(page.getByText(/Downloading S4, E7 · Fixture Episode/)).toBeVisible();
    await expect.poll(async () => (await page.evaluate(() => (window as any).relayShell.downloads.list())).items.map((x: any) => x.id).sort().join(','), { timeout: 10_000 }).toBe('episode:44,movie:22');
    await page.evaluate(() => (window as any).relayShell.downloads.removeAll());
    await app.close();
  });
  test('Settings ▸ Playlists ▸ Refresh now re-imports the connected playlist and reloads it', async () => {
    const { app, page } = await launch();
    await waitForBoot(page);
    await page.evaluate(() => (window as any).relayShell.provider.connect({ name: 'Refreshed', url: 'http://127.0.0.1:4173/test-provider', user: 'test-user', pass: 'test-pass' }));
    await page.reload();
    await page.waitForFunction(() => (window as any).__relayLive?.playlist?.name === 'Refreshed');
    await waitForBoot(page);
    const before = await page.evaluate(async () => (await (window as any).relayShell.provider.status()).importedAt);
    await page.keyboard.press('Meta+,');
    const settings = page.locator('[data-screen-label="Settings window"]');
    await settings.getByText('Playlists', { exact: true }).first().click();
    await expect(settings.getByText('2 hours ago')).toHaveCount(0);
    await expect(settings.getByText('Just now')).toBeVisible();
    await settings.getByText('Refresh now', { exact: true }).click();
    // The refresh reloads the page: a read that lands in the middle of that is simply tried again.
    const importedAt = () => page.evaluate(async () => (await (window as any).relayShell.provider.status()).importedAt).catch((e: Error) => { if (/context was destroyed/i.test(e.message)) return before; throw e; });
    await expect.poll(importedAt, { timeout: 20_000 }).not.toBe(before);
    await page.waitForFunction(() => (window as any).__relayLive?.playlist?.name === 'Refreshed');
    await app.close();
  });
  // Settings ▸ Network ▸ VPN with a stand-in tunnel in the main process (the real one needs admin
  // approval; desktop/vpn.cjs is covered by unit tests and the live run in docs/VPN-LIVE-CHECK.md).
  test('VPN: provider logos, WireGuard file with automatic location, FastestVPN sign-in, location picker', async () => {
    const { app, page } = await launch();
    const errs = collectErrors(page);
    await waitForBoot(page);
    await app.evaluate(({ ipcMain }) => {
      let up = false;
      ipcMain.removeHandler('relay:vpn');
      ipcMain.handle('relay:vpn', async (_e, op) => {
        if (op === 'status') return { backend: true, wireguard: true, openvpn: true, up, interface: 'relay0' };
        if (op === 'connect') { up = true; return { up: true, server: { id: 'us-newyork', host: 'us-ny1.jumptoserver.com' }, ms: 23 }; }
        if (op === 'disconnect') { up = false; return { up: false }; }
        if (op === 'rank') return [{ id: 'us-newyork', ms: 23 }, { id: 'gb-1', ms: 88 }, { id: 'jp', ms: null }];
        return null;
      });
    });
    await page.evaluate(() => (window as any).__relayVpn.refreshBackend());
    const settings = page.locator('[data-screen-label="Settings window"]');
    const conf = path.join(mkdtempSync(path.join(tmpdir(), 'relay-wg-')), 'WG-1.conf');
    writeFileSync(conf, `[Interface]\nPrivateKey = ${'A'.repeat(42)}A=\t\nAddress = 172.16.0.2/32\n\n[Peer]\nPublicKey = ${'B'.repeat(42)}Q=\nAllowedIPs = 0.0.0.0/1, 128.0.0.0/1\nEndpoint = us-at.jumptoserver.com:51820\n`);
    await page.keyboard.press('Meta+,');
    await settings.getByText('Network', { exact: true }).first().click();
    await settings.getByText('Set up VPN…', { exact: true }).click();
    // Every provider row carries its logo in the design's badge slot.
    const logos = await page.evaluate(() => [...document.querySelectorAll('[data-screen-label="Settings window"] div')].filter((d) => /vpn-logos\/[a-z]+\.png/.test((d as HTMLElement).style.background)).length);
    expect(logos).toBeGreaterThanOrEqual(18);
    await settings.getByText('FastestVPN', { exact: true }).click();
    await settings.getByText('Import a WireGuard file (.conf)', { exact: true }).click();
    await page.locator('.rd-root input[type=file]').setInputFiles(conf);
    await expect(page.locator('.rd-root .rd-form-status')).toHaveText(/Atlanta, United States/);
    expect(await page.locator('.rd-root textarea:visible').inputValue(), 'the private key is never shown').toBe('');
    await page.locator('.rd-root .rd-btn-primary').click();
    await expect(page.locator('.rd-root')).toHaveCount(0);
    await expect(settings.getByText('Connected', { exact: true })).toBeVisible();
    await expect(settings.getByText(/Atlanta, United States · WireGuard/)).toBeVisible();
    // Switch to signing in with the account, then pick a location.
    await settings.getByText('Change provider or sign-in…', { exact: true }).click();
    await settings.getByText('FastestVPN', { exact: true }).click();
    await settings.getByText('Sign in with your FastestVPN account', { exact: true }).click();
    await page.locator('.rd-root input[type=text]').first().fill('demo-user');
    await page.locator('.rd-root input[type=password]').fill('demo-pass');
    await page.locator('.rd-root .rd-btn-primary').click();
    await expect(settings.getByText(/New York, United States · OpenVPN UDP/)).toBeVisible();
    expect(await page.evaluate(() => JSON.stringify(localStorage)), 'the login stays out of localStorage').not.toContain('demo-pass');
    await settings.getByText('Location', { exact: true }).click();
    await expect(settings.getByText(/Automatic \(fastest\)/)).toBeVisible();
    await expect(settings.getByText('88 ms')).toBeVisible();
    await settings.getByText(/London 1, United Kingdom/).first().click();
    await expect(settings.getByText(/London 1, United Kingdom · OpenVPN UDP/)).toBeVisible();
    // Automation keeps the kill switch when another switch changes.
    await settings.getByText('Kill switch', { exact: true }).click();
    await settings.getByText('Connect on launch', { exact: true }).click();
    expect(await page.evaluate(() => (window as any).__relayVpn.getPrefs())).toEqual({ autoConnect: true, autoDisconnect: false, killSwitch: true });
    errs.assertClean();
    await app.close();
  });
  for (const flow of [...desktopFlows, ...profileFlows, settingsEntryFlow('desktop'), ...onboardingFlows({ sheet: 'Sheet', importedTitle: 'Playlist Added', doneLabel: /^Done$/, mobile: false })]) {
    test(flow.name, async () => {
      const { app, page } = await launch();
      const errs = collectErrors(page);
      await waitForBoot(page);
      // First-run flows import for real from the Playwright server's provider fixture through the
      // main-process provider (IPC, shared client, safeStorage, reload + catalog boot); live.spec.ts
      // repeats the import against the real provider.
      await flow.run(page);
      errs.assertClean();
      await app.close();
    });
  }
});
