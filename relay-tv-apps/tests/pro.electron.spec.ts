// Relay Pro in the Mac App Store version, with a stand-in for the App Store: locked, bought, used, kept.
import { test, expect, _electron as electron, type Page } from '@playwright/test';
import { createRequire } from 'node:module';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectErrors, waitForBoot } from './helpers';

const HERE = path.dirname(fileURLToPath(import.meta.url)), DESKTOP_DIR = path.resolve(HERE, '..', 'desktop');
const binary: string = createRequire(path.join(DESKTOP_DIR, 'package.json'))('electron');
const SHOTS = process.env.PRO_SHOTS || '';
const launch = async (dir: string, buy = 'purchased') => {
  const app = await electron.launch({ executablePath: binary, args: [DESKTOP_DIR], cwd: DESKTOP_DIR, env: { ...process.env, RELAY_USER_DATA: dir, RELAY_STORE_BUILD: '1', RELAY_TEST_STORE: path.join(HERE, 'fixtures', 'app-store.cjs'), RELAY_TEST_BUY: buy } });
  const page = await app.firstWindow(); await page.setViewportSize({ width: 1440, height: 900 }); const errors = collectErrors(page); await waitForBoot(page); return { app, page, errors };
};
const settings = (page: Page) => page.locator('[data-screen-label="Settings window"]');
// Settings opens on General, whose name is then also the window's title.
const openTab = async (page: Page, tab: string) => {
  const isOpen = await settings(page).isVisible(); if (!isOpen) { await page.keyboard.press('Meta+,'); await expect(settings(page)).toBeVisible(); }
  if (isOpen || tab !== 'General') await settings(page).getByText(tab, { exact: true }).first().click();
};
const sale = (page: Page) => page.getByRole('dialog', { name: 'Relay Pro' }), picker = (page: Page) => page.getByRole('dialog', { name: 'Themes and icons' });
const prefs = (page: Page) => page.evaluate(() => { const p = (window as any).__relayDesign.findRoot((c: any) => typeof c.setPref === 'function').state.prefs; return [p.theme, p.accent || '#ff9f0a']; });
const shot = async (page: Page, name: string) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` }); };
const dir = () => mkdtempSync(path.join(tmpdir(), 'relay-pro-'));

test.skip(process.platform !== 'darwin', 'sold by the Mac App Store only');
test('locked looks open the sale; buying unlocks them, thanks, and is kept after a restart', async () => {
  const home = dir(), first = await launch(home), { page } = first;
  await openTab(page, 'Interface'); const before = await prefs(page);
  await settings(page).locator('[title="Blue"]').click(); await expect(sale(page)).toBeVisible(); await expect(sale(page).getByRole('button', { name: 'Get Relay Pro for $0.99' })).toBeEnabled(); await page.waitForTimeout(500); await shot(page, 'mac-sale');
  await page.keyboard.press('Escape'); await expect(sale(page)).toHaveCount(0); await expect(settings(page)).toBeVisible();
  await settings(page).getByText('Light', { exact: true }).click(); await expect(sale(page)).toBeVisible(); expect(await prefs(page)).toEqual(before); await page.keyboard.press('Escape'); await expect(sale(page)).toHaveCount(0);
  await settings(page).getByText('Themes and icons', { exact: true }).click(); await expect(picker(page).getByRole('radio', { name: 'needs Relay Pro' })).toHaveCount(14); await page.waitForTimeout(500); await shot(page, 'mac-picker-locked');
  await picker(page).getByRole('button', { name: 'Unlock all with Relay Pro' }).click(); await sale(page).getByRole('button', { name: 'Get Relay Pro for $0.99' }).click();
  await expect(sale(page).getByText('Congratulations, you’re Pro')).toBeVisible(); await page.waitForTimeout(1250); await shot(page, 'mac-congrats'); await expect(sale(page).locator('.ixb-party i')).toHaveCount(0, { timeout: 6_000 }); await shot(page, 'mac-congrats-end');
  await sale(page).getByRole('button', { name: 'Choose your theme' }).click(); await expect(picker(page).getByRole('radio', { name: 'needs' })).toHaveCount(0);
  for (let i = 0; i < 20; i += 1) await page.keyboard.press('Tab'); expect(await page.evaluate(() => !!document.activeElement!.closest('.ixk'))).toBe(true);
  await picker(page).getByRole('radiogroup', { name: 'Theme' }).getByRole('radio', { name: 'Purple' }).click(); await picker(page).getByRole('radiogroup', { name: 'App icon' }).getByRole('radio', { name: 'Sunset' }).click();
  await expect(picker(page).getByRole('radio', { name: 'Sunset' })).toBeChecked(); await expect.poll(async () => (await prefs(page))[1]).toBe('#bf5af2'); await shot(page, 'mac-picker'); await picker(page).getByRole('button', { name: 'Close' }).click();
  await settings(page).getByText('Light', { exact: true }).click(); await expect.poll(async () => (await prefs(page))[0]).toBe('Light'); await openTab(page, 'General'); await expect(settings(page).getByText('Active', { exact: true })).toBeVisible(); await page.waitForTimeout(700); await shot(page, 'mac-settings');
  first.errors.assertClean(); await first.app.close();
  const again = await launch(home); await expect.poll(() => prefs(again.page)).toEqual(['Light', '#bf5af2']); await openTab(again.page, 'General'); await expect(settings(again.page).getByText('Active', { exact: true })).toBeVisible(); await again.app.close();
});
test('a look chosen before the first playlist is still there once one is added', async () => {
  const { app, page } = await launch(dir(), 'purchased'); await page.evaluate(() => (window as any).relayShell.pro.buy()); await page.evaluate(() => (window as any).__relayPro.check());
  await page.evaluate(() => (window as any).__relayDesign.findRoot((c: any) => typeof c.setPref === 'function').setPref('accent', '#30d158'));
  await page.evaluate(() => (window as any).__relayLibrary.saveProvider({ playlist: { name: 'First', host: 'http://tv.test' }, counts: { live: 1, movies: 1, series: 1 }, libraryId: 'a' }));
  await page.reload(); await waitForBoot(page); await expect.poll(async () => (await prefs(page))[1]).toBe('#30d158'); await app.close();
});
test('cancelled, and waiting for approval: said on the page, nothing unlocked; restore works', async () => {
  for (const [how, says] of [['cancelled', 'didn’t finish'], ['deferred', 'Waiting for approval']]) {
    const { app, page } = await launch(dir(), how); await openTab(page, 'General'); await settings(page).getByText('Get Relay Pro', { exact: true }).click(); await sale(page).getByRole('button', { name: 'Get Relay Pro for $0.99' }).click();
    await expect(sale(page).getByRole('button', { name: 'Get Relay Pro for $0.99' })).toBeEnabled(); await expect(sale(page).getByRole('status')).toContainText(says);
    if (how === 'cancelled') { await sale(page).getByRole('button', { name: 'Restore purchase' }).click(); await expect(sale(page).getByText('Congratulations, you’re Pro')).toBeVisible(); }
    await app.close();
  }
});
test('the GitHub version sells nothing and locks nothing', async () => {
  const app = await electron.launch({ executablePath: binary, args: [DESKTOP_DIR], cwd: DESKTOP_DIR, env: { ...process.env, RELAY_USER_DATA: dir() } }), page = await app.firstWindow(); await page.setViewportSize({ width: 1440, height: 900 }); await waitForBoot(page);
  await openTab(page, 'Interface'); await settings(page).locator('[title="Blue"]').click(); await expect.poll(async () => (await prefs(page))[1]).toBe('#0a84ff'); await expect(sale(page)).toHaveCount(0); await expect(settings(page).getByText('Relay Pro')).toHaveCount(0); await app.close();
});
