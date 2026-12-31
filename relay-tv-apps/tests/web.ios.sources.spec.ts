// "Other sources" on the iPhone's title page (shell/ios-sources.js), with two saved playlists.
import { expect, test, type Page } from '@playwright/test';
import { collectErrors, screen } from './helpers';
// @ts-ignore plain JS fixture
import { answer, routeIosLibrary } from './fixtures/ios-library.mjs';

type W = any;
const ONE = [['Digger', 300], ['FR - Digger (2026) 4K', 301], ['DE - Digger', 302], ['Digger Harbour: Making Of', 303], ['Winter Road', 303]] as const;
const TWO = [['IN| DIGGER - 2026 [MULTI-AUDIO]', 300], ['Digger (1993)', 301], ['Harbour Lights', 302]] as const;
const panel = (page: Page) => page.getByRole('dialog', { name: 'Other sources' });
const button = (page: Page) => screen(page, 'Detail').getByText('Other Sources', { exact: true });
const rows = (page: Page) => panel(page).getByRole('button');

test.setTimeout(60_000);
test.use({ actionTimeout: 8_000 });
test.describe('iPhone other sources', () => {
  let errors: ReturnType<typeof collectErrors>;
  const openTitle = (page: Page, sid: number, kind = 'movie') => page.evaluate(([id, k]) => { const w = window as W; w.__relayCatalogUI.openMobile(w.__relayPlayer.design(), w.RelayIosData.titleById(k, id)); }, [sid, kind] as const);
  test.beforeEach(async ({ page, context }) => {
    await routeIosLibrary(context);
    await context.route(/\/ios-provider(-two)?\/player_api\.php.*get_vod_streams/, (route) => {
      const url = new URL(route.request().url()), list = url.pathname.includes('-two') ? TWO : ONE, all = answer(url);
      return route.fulfill({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(list.map(([name, cat], i) => ({ ...all[i], name, category_id: String(cat) }))) });
    });
    errors = collectErrors(page);
    await page.goto('/ios/index.html');
    await page.waitForFunction(() => !!(window as W).__relayOnboarding && !!(window as W).relayShell?.provider && !!(window as W).__relayIosAccounts);
    for (const [i, [name, path]] of [['MegaOTT', '/ios-provider-two'], ['Sansat', '/ios-provider']].entries()) {
      await page.evaluate(async ([n, p]) => { const w = window as W; w.__relayOnboarding.complete('t'); w.__relayLibrary.saveProvider(await w.relayShell.provider.connect({ name: n, url: location.origin + p, user: 'test-user', pass: 'test-pass' })); }, [name, path]);
      await page.goto('/ios/index.html'); await expect(page.locator('.ix-tabs')).toBeVisible({ timeout: 20_000 });
      await expect.poll(() => page.evaluate(async () => { const A = (window as W).__relayIosAccounts, a = A.active(); return a && (await A.library(a.id)) ? A.list().length : 0; })).toBe(i + 1);
    }
  });
  test.afterEach(() => expect(errors.errors.filter((e) => !/404 \(Not Found\)|\((net::ERR_ABORTED|cancelled)\)$/.test(e))).toEqual([]));

  test('lists every version from both playlists, the open one ticked, others apart', async ({ page }) => {
    await openTitle(page, 3001); await page.waitForTimeout(500); await button(page).click();
    await expect(rows(page)).toHaveCount(5);
    await expect(rows(page).first()).toHaveAttribute('aria-current', 'true');
    expect(await rows(page).evaluateAll((all) => all.map((b) => [b.querySelector('b')!.textContent, b.querySelector('.ixs-home')!.textContent, b.querySelector('.ixs-flag')?.getAttribute('aria-label') || '']))).toEqual([
      ['Digger', 'Sansat', 'Hindi'], ['Digger (2026)', 'Sansat', 'French'], ['Digger', 'Sansat', 'German'], [expect.stringContaining('DIGGER'), 'MegaOTT', 'Hindi'], ['Digger (1993)', 'MegaOTT', 'Japanese']]);
    await page.waitForTimeout(400); await page.screenshot({ path: test.info().outputPath('panel.png') });
    const box = (await panel(page).boundingBox())!, at = (await button(page).boundingBox())!; expect(box.x).toBeGreaterThanOrEqual(8); expect(box.y).toBeGreaterThanOrEqual(47); expect(box.y + box.height).toBeLessThanOrEqual(844); expect(box.y < at.y + at.height && box.y + box.height > at.y, 'it grows out of the button').toBe(true);
    await rows(page).first().click(); await expect(panel(page)).toHaveCount(0); await expect(screen(page, 'Detail')).toContainText('Digger');
  });

  test('a version of the open playlist slides in as its own page', async ({ page }) => {
    await openTitle(page, 3001); await page.waitForTimeout(500); await button(page).click(); await rows(page).nth(1).click();
    await expect.poll(() => page.evaluate(() => (window as W).__relayPlayer.design().state.detail.sid)).toBe(3002);
    expect(await page.locator('.ix-page-ghost').count(), 'the old page makes way').toBe(1); await expect(page.locator('.ix-page-ghost')).toHaveCount(0);
    await expect(screen(page, 'Detail')).toContainText('FR - Digger'); await button(page).click(); await expect(rows(page).first()).toContainText('4K');
    await page.mouse.click(380, 60); await expect(panel(page)).toHaveCount(0); await expect(screen(page, 'Detail')).toBeVisible();
  });

  test('a version of another playlist opens that playlist and the title', async ({ page }) => {
    await openTitle(page, 3001); await page.waitForTimeout(500); await button(page).click();
    await Promise.all([page.waitForEvent('load'), rows(page).filter({ hasText: 'MULTI' }).click()]);
    await expect(screen(page, 'Detail')).toContainText('DIGGER', { timeout: 20_000 });
    expect(await page.evaluate(() => [(window as W).__relayLive.playlist.name, (window as W).__relayPlayer.design().state.detail.sid])).toEqual(['MegaOTT', 3001]);
    await page.reload(); await expect(page.locator('.ix-tabs')).toBeVisible({ timeout: 20_000 }); await page.waitForTimeout(500); await expect(screen(page, 'Detail')).toHaveCount(0); // only once
  });

  test('says so when there is no other version, and keeps hidden categories out', async ({ page }) => {
    await openTitle(page, 3005); await page.waitForTimeout(500); await button(page).click(); await expect(panel(page)).toContainText('No other version in your playlists.'); await expect(rows(page)).toHaveCount(1); await page.keyboard.press('Escape'); await expect(panel(page)).toHaveCount(0);
    await page.evaluate(() => { const w = window as W; w.__relayIosStore.toggleHidden(w.RelayIosData.libraryKey(), 'movies', '|VOD| JAPANESE'); });
    await openTitle(page, 3001); await button(page).click(); await expect(rows(page)).toHaveCount(4);
  });

  test('a remake from another year is not another version', async ({ page }) => {
    await page.evaluate(async () => { const w = window as W, real = w.relayShell, all = await real.catalog.get(); const movies = all.movies.map((m: W, i: number) => (i < 3 ? { ...m, name: ['Dune - 1984', 'Dune - 2021', 'EN: Dune (1984) HD'][i] } : m)); w.relayShell = { ...real, catalog: { ...real.catalog, get: async () => ({ ...all, movies }) } }; });
    await page.evaluate(() => { const w = window as W; w.__relayCatalogUI.openMobile(w.__relayPlayer.design(), { ...w.RelayIosData.titleById('movie', 3001), title: 'Dune' }); });
    await page.waitForTimeout(500); await button(page).click(); await expect(rows(page)).toHaveCount(2); await expect(rows(page).nth(1)).toContainText('Dune (1984)');
  });

  test('works for series', async ({ page }) => {
    await openTitle(page, 2001, 'series'); await page.waitForTimeout(500); await button(page).click(); await expect(rows(page)).toHaveCount(2); await expect(rows(page).nth(1)).toContainText('MegaOTT');
  });
});
