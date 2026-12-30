// What is listed under the video on the iPhone (shell/ios-watch.js), with a full sample library. The sample
// provider has no video files, so these tests also cover the message of a stream that does not open.
import { expect, test, type Page } from '@playwright/test';
import { collectErrors, screen } from './helpers';
// @ts-ignore plain JS fixture
import { routeIosLibrary } from './fixtures/ios-library.mjs';

type W = any;
const NO_STREAM = /requestfailed: .*\/(3001|900[12])\.mp4 \(net::ERR_ABORTED\)|404 \(Not Found\)|\[(IOController|TransmuxingController)\]/;
const playing = (page: Page) => page.evaluate(() => (window as W).__relayPlayer.design().state.player);
const watch = (page: Page, player: W) => page.evaluate((p) => { const c = (window as W).__relayPlayer.design(); if (p.live) c.playLive(p.ch); else c.setState({ player: p, paused: false, vodPct: 0 }); }, player);

test.setTimeout(45_000);
test.use({ actionTimeout: 8_000, contextOptions: { reducedMotion: 'reduce' } });

test.describe('below the video on the iPhone', () => {
  let errors: ReturnType<typeof collectErrors>;
  test.beforeEach(async ({ page, context }) => {
    await routeIosLibrary(context);
    errors = collectErrors(page);
    await page.goto('/ios/index.html');
    await page.waitForFunction(() => !!(window as W).__relayOnboarding && !!(window as W).relayShell?.provider && !!(window as W).__relayIosAccounts);
    await page.evaluate(async () => { const w = window as W; w.__relayOnboarding.complete('t'); w.__relayLibrary.saveProvider(await w.relayShell.provider.connect({ name: 'Sansat', url: location.origin + '/ios-provider', user: 'test-user', pass: 'test-pass' })); });
    await page.evaluate(() => (window as W).__relayPlayerPrefs.set({ autoSubtitles: false })); // no request to a real service
    await page.goto('/ios/index.html');
    await expect(page.locator('.ix-tabs')).toBeVisible({ timeout: 20_000 });
  });
  test.afterEach(() => expect(errors.errors.filter((e) => !NO_STREAM.test(e))).toEqual([]));

  test('a movie lists related movies in two columns, the playing one first and dimmed; one opens', async ({ page }) => {
    await watch(page, { live: false, kind: 'movie', sid: 3001, ext: 'mp4', title: 'x' });
    await expect(page.locator('.ixp-body h2')).toHaveText('Related');
    const posters = page.locator('.ixp-body .ix-poster');
    expect(await posters.count()).toBeGreaterThan(5);
    await expect(posters.first()).toHaveClass(/ixp-playing/);
    const [a, b, c] = await Promise.all([0, 1, 2].map((i) => posters.nth(i).boundingBox()));
    expect(a!.y).toBeCloseTo(b!.y, 0); expect(b!.x).toBeGreaterThan(a!.x + a!.width); expect(c!.y).toBeGreaterThan(a!.y + a!.height);
    await expect(page.locator('.ixp-about')).toContainText('Sansat');
    await posters.nth(1).click();
    await expect(screen(page, 'Detail')).toBeInViewport();
    await page.waitForTimeout(500);
    const top = await page.evaluate(() => document.elementFromPoint(195, 420)?.closest('[data-screen-label=Detail],[data-screen-label=Player]')?.getAttribute('data-screen-label'));
    expect(top, 'the opened title is what the viewer sees').toBe('Detail');
  });

  test('an episode lists its season and similar series', async ({ page }) => {
    await watch(page, { live: false, kind: 'episode', sid: 9001, seriesId: 2001, ext: 'mp4', title: 'x', sub: 'S1, E1' });
    await expect(page.locator('.ixp-ep')).toHaveCount(2);
    await expect(page.locator('.ixp-body .ix-poster').first()).toBeVisible();
    await page.locator('.ixp-ep').nth(1).click();
    await expect.poll(async () => String((await playing(page)).sid)).toBe('9002');
  });

  test('episodes that fail to load are asked for again', async ({ page }) => {
    await page.evaluate(() => { const w = window as W, real = w.relayShell; let n = 0; w.relayShell = { ...real, series: { ...real.series, get: (id: number) => (n++ ? real.series.get(id) : Promise.reject(new Error('busy'))) } }; });
    await watch(page, { live: false, kind: 'episode', sid: 9001, seriesId: 2001, ext: 'mp4', title: 'x', sub: 'S1, E1' });
    await expect(page.locator('.ixp-wait')).toBeVisible();
    await expect(page.locator('.ixp-ep')).toHaveCount(2, { timeout: 15_000 });
  });

  test('live TV lists the other channels of the category; one switches', async ({ page }) => {
    await watch(page, { live: true, ch: 3 });
    const rows = page.locator('.ixp-body .ix-guide');
    await expect(rows).toHaveCount(6);
    await expect(page.locator('.ixp-body')).toContainText('Channels');
    await rows.nth(3).click();
    await expect.poll(async () => (await playing(page)).ch).not.toBe(3);
  });

  test('the heart keeps a title as favourite', async ({ page }) => {
    await watch(page, { live: false, kind: 'movie', sid: 3001, ext: 'mp4', title: 'x' });
    const saved = () => page.evaluate(() => { const w = window as W; return w.__relayIosStore.isFavorite(w.RelayIosData.libraryKey(), 'movies', 3001); });
    await page.locator('.ixp').getByRole('button', { name: /add to favorites/i }).last().click(); expect(await saved()).toBe(true);
    await page.locator('.ixp').getByRole('button', { name: /remove from favorites/i }).last().click(); expect(await saved()).toBe(false);
  });

  test('a video that does not open says so and Back still works', async ({ page }) => {
    await watch(page, { live: false, kind: 'movie', sid: 3001, ext: 'mp4', title: 'x' });
    await expect(page.locator('.ixp-err')).toBeVisible({ timeout: 25_000 });
    await page.locator('.ixp').getByRole('button', { name: 'Back', exact: true }).last().click();
    await expect(page.locator('.ixp')).toHaveCount(0);
  });
});
