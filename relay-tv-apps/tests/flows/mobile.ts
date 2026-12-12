// Feature flows for the mobile design ("Relay TV Mobile"). Runs unchanged
// against the web bundle, the Android WebView and (later) the iOS WKWebView.
import { expect } from '@playwright/test';
import { type Flow, screen, clickTextAbove, percentOf, fillAndBlur } from '../helpers';

const HEADER_MAX_Y = 220;
const MENU_MAX_Y = 420;
const back = (page: any) => page.evaluate(() => (window as any).__relayHandleBack());

/** Opens Detail from the Home hero. The carousel auto-advances and the design's "More info" on its
 *  live-channel slide plays that channel instead, so a tap that lands on that slide closes the player
 *  and tries again once the carousel has moved on. */
export async function openHeroDetail(page: any) {
  for (let attempt = 0; attempt < 6; attempt++) {
    await page.getByText('More info', { exact: true }).first().click();
    await expect(screen(page, 'Detail').or(screen(page, 'Player'))).toBeVisible();
    if (await screen(page, 'Detail').count()) return;
    expect(await back(page)).toBe(true);
    await expect(screen(page, 'Player')).toHaveCount(0);
    await page.waitForTimeout(1_500);
  }
  throw new Error('the Home hero never showed a title with details');
}

export const mobileFlows: Flow[] = [
  { name: 'boots: Home with hero, Continue watching, tab bar', run: async (page) => {
    await expect(screen(page, 'iPhone')).toBeVisible();
    await expect(screen(page, 'Home')).toBeVisible();
    await expect(page.getByText('Neon Runners').first()).toBeVisible();
    await expect(page.getByText('Continue watching').first()).toBeVisible();
    await expect(page.getByText('Movies', { exact: true }).last()).toBeVisible();
  } },
  { name: 'tab bar: Live TV, Series, Movies, Home', run: async (page) => {
    await page.getByText('Live TV', { exact: true }).last().click();
    await expect(screen(page, 'Library')).toBeVisible();
    await expect(page.getByText('LIVE | Football').first()).toBeVisible();
    await page.getByText('Series', { exact: true }).last().click();
    await expect(screen(page, 'Library').getByText('Recently added').first()).toBeVisible();
    await page.getByText('Movies', { exact: true }).last().click();
    await expect(screen(page, 'Library').getByText('Recently added').first()).toBeVisible();
    await expect(screen(page, 'Library').getByText('Operation Deepwater').first()).toBeVisible();
    await page.getByText('Home', { exact: true }).last().click();
    await expect(screen(page, 'Home')).toBeVisible();
  } },
  { name: 'home menu: TV Guide, Downloads, Recordings', run: async (page) => {
    await clickTextAbove(page, 'Home', HEADER_MAX_Y);
    await clickTextAbove(page, 'TV Guide', MENU_MAX_Y);
    await expect(screen(page, 'TV Guide')).toBeVisible();
    expect(await back(page)).toBe(true);
    await expect(screen(page, 'TV Guide')).toHaveCount(0);
    await clickTextAbove(page, 'Home', HEADER_MAX_Y);
    await page.getByText('Downloads', { exact: true }).first().click();
    await expect(screen(page, 'Downloads')).toBeVisible();
    await expect(page.getByText('The Quiet Coast').first()).toBeVisible();
    expect(await back(page)).toBe(true);
    await clickTextAbove(page, 'Home', HEADER_MAX_Y);
    await page.getByText('Recordings', { exact: true }).first().click();
    await expect(screen(page, 'Recordings')).toBeVisible();
    // No DVR server is configured in the design's initial state, so Recordings shows its set-up empty state.
    await expect(screen(page, 'Recordings').getByText('Set Up Your Server')).toBeVisible();
  } },
  { name: 'search: typing filters results, clearing restores Home', run: async (page) => {
    const input = page.locator('input[placeholder="Search"]').first();
    await input.click();
    await fillAndBlur(page, input, 'neon');
    await expect(page.getByText(/Neon Runners|No Results/).first()).toBeVisible();
    await fillAndBlur(page, input, 'zzzz');
    await expect(page.getByText('No Results').first()).toBeVisible();
    await fillAndBlur(page, input, '');
    await expect(page.getByText('Continue watching').first()).toBeVisible();
  } },
  { name: 'detail: More info opens Detail with episodes and cast; Back closes', run: async (page) => {
    await openHeroDetail(page);
    await expect(screen(page, 'Detail').getByText('EPISODES')).toBeVisible();
    await expect(screen(page, 'Detail').getByText('CAST')).toBeVisible();
    expect(await back(page)).toBe(true);
    await expect(screen(page, 'Detail')).toHaveCount(0);
  } },
  { name: 'live player: tapping a channel opens the player; Back closes it', run: async (page) => {
    await page.getByText('Live TV', { exact: true }).last().click();
    await page.getByText('Motor 1', { exact: true }).first().click();
    await expect(screen(page, 'Player')).toBeVisible();
    expect(await back(page)).toBe(true);
    await expect(screen(page, 'Player')).toHaveCount(0);
  } },
  { name: 'player overlay: Full Screen shows the landscape cluster, lock blocks Back, settings panel, Back returns', run: async (page) => {
    await page.getByText('Live TV', { exact: true }).last().click();
    await page.getByText('Motor 1', { exact: true }).first().click();
    const player = screen(page, 'Player');
    await expect(player).toBeVisible();
    await expect(player.locator('.rp-root.rp-portrait')).toHaveCount(1);
    await player.getByText('Full Screen', { exact: true }).click();
    const land = screen(page, 'Landscape player');
    await expect(land).toBeVisible();
    await expect(land.locator('.rp-root.rp-landscape')).toHaveCount(1);
    await expect(land.locator('.rp-cluster.rp-extras [title="Lock Controls (L)"]')).toBeVisible();
    // The landscape box is sized from the real viewport (rotated: its width is the screen height).
    const box = await land.evaluate((el) => { const r = el.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), vw: innerWidth, vh: innerHeight }; });
    expect(Math.abs(box.w - box.vw)).toBeLessThanOrEqual(2);
    expect(Math.abs(box.h - box.vh)).toBeLessThanOrEqual(2);
    await land.locator('.rp-cluster.rp-extras [title="Lock Controls (L)"]').click();
    await expect(page.locator('.rp-lock.rp-show')).toHaveCount(1);
    expect(await back(page)).toBe(true);
    await expect(land).toBeVisible();
    await page.locator('.rp-lock .rp-btn').click();
    await expect(page.locator('.rp-lock.rp-show')).toHaveCount(0);
    await page.evaluate(() => { const r = (window as any).__relayDesign.findRoot((c: any) => typeof c.setTab === 'function' || typeof c.state.tab === 'string'); r.setState({ landCtl: true }); });
    await land.locator('.rp-cluster.rp-extras [title="Player Settings"]').click();
    await expect(land.locator('.rp-panel')).toBeVisible();
    expect(await back(page)).toBe(true);
    await expect(land.locator('.rp-panel')).toBeHidden();
    expect(await back(page)).toBe(true);
    await expect(land).toHaveCount(0);
    expect(await back(page)).toBe(true);
    await expect(player).toHaveCount(0);
  } },
  { name: 'settings: gear opens Settings, General subpage, Back pops', run: async (page) => {
    await page.locator('[style*="icons/settings.svg"]').first().click();
    await expect(screen(page, 'Settings')).toBeVisible();
    await screen(page, 'Settings').getByText('General', { exact: true }).first().click();
    await expect(screen(page, 'Settings').getByText('Update playlists').first()).toBeVisible();
    expect(await back(page)).toBe(true);
    await expect(screen(page, 'Settings').getByText('Update playlists')).toHaveCount(0);
    expect(await back(page)).toBe(true);
    await expect(screen(page, 'Settings')).toHaveCount(0);
  } },
  { name: 'add playlist: playlist menu → Add Playlist… opens the sheet; Cancel closes', run: async (page) => {
    await page.getByText('Live TV', { exact: true }).last().click();
    await clickTextAbove(page, 'Home Fiber', HEADER_MAX_Y);
    await page.getByText('Add Playlist…', { exact: true }).click();
    await expect(screen(page, 'Add playlist')).toBeVisible();
    await screen(page, 'Add playlist').getByText('Cancel', { exact: true }).first().click();
    await expect(screen(page, 'Add playlist')).toHaveCount(0);
  } },
  { name: 'sync banner: TV Guide sync failure appears; Retry dismisses it', run: async (page) => {
    await expect(page.getByText('TV Guide sync failed').first()).toBeVisible({ timeout: 8_000 });
    await page.getByText('Retry', { exact: true }).first().click();
    await expect(page.getByText('TV Guide sync failed')).toHaveCount(0);
  } },
  { name: 'downloads: active download keeps progressing', run: async (page) => {
    await clickTextAbove(page, 'Home', HEADER_MAX_Y);
    await page.getByText('Downloads', { exact: true }).first().click();
    const p1 = await percentOf(page, 'Downloads');
    await expect.poll(() => percentOf(page, 'Downloads'), { timeout: 8_000 }).toBeGreaterThan(p1);
  } },
  { name: 'back mapping: Back walks menu → tab → root and reports when nothing is left', run: async (page) => {
    await page.getByText('Series', { exact: true }).last().click();
    await clickTextAbove(page, 'Home Fiber', HEADER_MAX_Y);
    expect(await back(page)).toBe(true);
    await expect(page.getByText('Add Playlist…')).toHaveCount(0);
    expect(await back(page)).toBe(true);
    await expect(screen(page, 'Home')).toBeVisible();
    expect(await back(page)).toBe(false);
  } },
];
