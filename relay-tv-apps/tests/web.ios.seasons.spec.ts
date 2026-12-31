// The season button on the iPhone's series page: a list that opens out of it, or plain text for one season.
import { expect, test, type Page } from '@playwright/test';
import { collectErrors, screen } from './helpers';
// @ts-ignore plain JS fixture
import { answer, routeIosLibrary } from './fixtures/ios-library.mjs';

type W = any;
const menu = (page: Page) => page.getByRole('dialog', { name: 'Seasons' });
const pill = (page: Page, name = 'Season 1') => screen(page, 'Detail').getByRole('button', { name, exact: true });
const episodesOf = (season: number, count: number) => Array.from({ length: count }, (_, i) => ({ id: String(90000 + season * 100 + i), title: `S${season} part ${i + 1}`, episode_num: i + 1, season, container_extension: 'mp4', info: {} }));

async function openSeries(page: Page, context: any, seasons: number[]) {
  await routeIosLibrary(context);
  await context.route(/\/ios-provider\/player_api\.php.*get_series_info/, (route: any) => route.fulfill({ contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ ...answer(new URL(route.request().url())), episodes: Object.fromEntries(seasons.map((n, i) => [i + 1, episodesOf(i + 1, n)])) }) }));
  await page.goto('/ios/index.html');
  await page.waitForFunction(() => !!(window as W).__relayOnboarding && !!(window as W).relayShell?.provider);
  await page.evaluate(async () => { const w = window as W; w.__relayOnboarding.complete('t'); w.__relayLibrary.saveProvider(await w.relayShell.provider.connect({ name: 'X', url: location.origin + '/ios-provider', user: 'test-user', pass: 'test-pass' })); });
  await page.goto('/ios/index.html');
  await expect(page.locator('.ix-tabs')).toBeVisible({ timeout: 20_000 });
  await page.evaluate(() => { const w = window as W; w.__relayCatalogUI.openMobile(w.__relayPlayer.design(), w.RelayIosData.titleById('series', 2001)); });
  await expect(screen(page, 'Detail').getByText('S1 part 1').first()).toBeVisible();
}

test.setTimeout(60_000);
test.describe('iPhone seasons', () => {
  let errors: ReturnType<typeof collectErrors>;
  test.beforeEach(({ page }) => { errors = collectErrors(page); });
  test.afterEach(() => expect(errors.errors.filter((e) => !/404 \(Not Found\)|\((net::ERR_ABORTED|cancelled)\)$/.test(e))).toEqual([]));

  test('one season: its name is plain text, not a button that does nothing', async ({ page, context }) => {
    await openSeries(page, context, [12]);
    await expect(screen(page, 'Detail').getByText('Season 1', { exact: true })).toBeVisible();
    await expect(pill(page)).toHaveCount(0);
  });

  test('several seasons: the button opens a list with episode counts and the pick shows its first episode', async ({ page, context }) => {
    await openSeries(page, context, [12, 3, 1]);
    const first = screen(page, 'Detail').getByText('S1 part 1').first();
    await first.evaluate((n) => { let row = n as HTMLElement; while (row.scrollWidth <= row.clientWidth + 4 || !/auto|scroll/.test(getComputedStyle(row).overflowX)) row = row.parentElement!; row.dataset.row = '1'; row.scrollLeft = 900; });
    await pill(page).tap();
    await expect(menu(page).getByRole('option')).toHaveText([/Season 1.*12 episodes/, /Season 2.*3 episodes/, /Season 3.*1 episode$/]);
    await expect(menu(page).getByRole('option').first()).toHaveAttribute('aria-selected', 'true');
    await menu(page).getByRole('option').nth(1).tap();
    await expect(menu(page)).toHaveCount(0);
    await expect(pill(page, 'Season 2')).toBeVisible();
    await expect(screen(page, 'Detail').getByText('S2 part 1').first()).toBeInViewport();
    expect(await page.locator('[data-row]').evaluate((n) => n.scrollLeft)).toBe(0);
  });

  test('fourteen seasons above an ad: the list stays on screen, scrolls, needs no keyboard and survives lost focus', async ({ page, context }) => {
    await openSeries(page, context, Array(14).fill(4));
    await page.evaluate(() => { document.documentElement.classList.add('ix-ads'); document.documentElement.style.setProperty('--ix-ad', '84px'); });
    await pill(page).tap();
    const view = page.viewportSize()!;
    await expect.poll(async () => { const b = (await menu(page).boundingBox())!; return b.y >= 0 && b.x >= 0 && b.x + b.width <= view.width && b.y + b.height <= view.height - 84; }).toBe(true);
    await expect(menu(page).getByRole('searchbox')).toHaveCount(0);
    const heights = await menu(page).getByRole('option').evaluateAll((all) => all.map((o) => (o as HTMLElement).offsetHeight));
    expect(Math.min(...heights)).toBeGreaterThanOrEqual(44);
    await page.evaluate(() => { window.dispatchEvent(new Event('blur')); window.dispatchEvent(new Event('resize')); });
    await expect(menu(page)).toBeVisible();
    if (process.env.SHOT) { await page.waitForTimeout(400); await page.screenshot({ path: process.env.SHOT }); }
    await menu(page).getByRole('option', { name: /Season 14/ }).tap();
    await expect(pill(page, 'Season 14')).toBeVisible();
  });
});
