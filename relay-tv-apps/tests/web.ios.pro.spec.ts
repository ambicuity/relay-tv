// Themes and app icons on the iPhone: locked until Relay Pro is bought, kept after a restart, gone after a refund.
import { expect, test } from '@playwright/test';
import { type W, buyButton, calls, open, openSettings, paywall, row, saved } from './ios-ads-app';
import { screen } from './helpers';
// @ts-ignore plain JS fixture
import { routeIosLibrary } from './fixtures/ios-library.mjs';

const picker = (page: any) => page.getByRole('dialog', { name: 'Themes and icons' });
const accent = (page: any) => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--ix-accent').trim());
const pref = (page: any, key: string) => page.evaluate((k: string) => (window as W).__relayIosPrefs.get(k), key);
test.setTimeout(45_000);
test.beforeEach(async ({ context }) => { await routeIosLibrary(context); });

test('locked: every colour, icon and Light or Dark opens Relay Pro and changes nothing', async ({ page }) => {
  await open(page); await openSettings(page); await row(page, 'Themes and icons').click();
  await expect(picker(page).getByRole('radio')).toHaveCount(16); await expect(picker(page).getByRole('radio', { name: 'needs Relay Pro' })).toHaveCount(14);
  for (const [group, name] of [['Theme', 'Blue'], ['App icon', 'Night']]) {
    await picker(page).getByRole('radiogroup', { name: group }).getByRole('radio', { name: `${name}, needs Relay Pro` }).click(); await expect(paywall(page)).toBeVisible();
    await paywall(page).getByRole('button', { name: 'Close' }).click(); await expect(paywall(page)).toHaveCount(0);
  }
  await picker(page).getByRole('button', { name: 'Close' }).click(); await expect(picker(page)).toHaveCount(0);
  await row(page, 'User interface').click(); await screen(page, 'Settings').locator('.ix-line', { hasText: 'Dark' }).click(); await expect(paywall(page)).toBeVisible();
  expect([await accent(page), await pref(page, 'theme'), (await calls(page)).filter((c) => c.startsWith('icon'))]).toEqual(['#ff9f0a', 'System', []]);
});
test('bought: thanks, then a theme and an icon that stay after a restart, and go after a refund', async ({ page }) => {
  await open(page, saved({})); await openSettings(page); await row(page, 'Get Relay Pro').click(); await buyButton(page).click();
  await expect(paywall(page).getByText('Congratulations')).toBeVisible(); await expect.poll(() => page.locator('.ixb-party i').count()).toBeGreaterThan(20); await expect(page.locator('.ixb-party i')).toHaveCount(0, { timeout: 6_000 });
  await paywall(page).getByRole('button', { name: 'Choose your theme' }).click(); await expect(picker(page)).toBeVisible(); await expect(picker(page).getByRole('radio', { name: 'needs' })).toHaveCount(0);
  await picker(page).getByRole('radiogroup', { name: 'Theme' }).getByRole('radio', { name: 'Purple' }).click(); await expect.poll(() => accent(page)).toBe('#bf5af2');
  await picker(page).getByRole('radiogroup', { name: 'App icon' }).getByRole('radio', { name: 'Night' }).click(); expect(await calls(page)).toContain('icon:Night');
  await expect(picker(page).getByRole('radio', { name: 'Night' })).toBeChecked();
  await page.evaluate(() => (window as W).__fire('shop.owned', { owned: true })); await page.evaluate(() => { (window as W).__fire('shop.owned', { owned: false }); });
  await expect.poll(() => accent(page)).toBe('#ff9f0a'); expect(await calls(page)).toContain('icon:Standard'); await expect.poll(() => pref(page, 'appIcon')).toBe('Standard');
});
test('owned from the start: the chosen colour is there after a restart', async ({ page }) => {
  await page.addInitScript(() => { if (!localStorage.getItem('relay.phone.settings.v1')) localStorage.setItem('relay.phone.settings.v1', JSON.stringify({ accent: 'Green', theme: 'Dark' })); });
  await open(page, saved({}), { owned: true }); await expect.poll(() => accent(page)).toBe('#30d158'); await page.waitForTimeout(600); expect(await pref(page, 'theme')).toBe('Dark'); expect(await accent(page)).toBe('#30d158');
});
test('an icon iOS refuses is reported and not marked', async ({ page }) => {
  await open(page, saved({}), { owned: true, refuseIcon: true }); await openSettings(page); await row(page, 'Themes and icons').click();
  await picker(page).getByRole('radio', { name: 'Sunset' }).click(); await expect(page.getByText('No icon today.')).toBeVisible(); expect(await pref(page, 'appIcon')).toBe('Standard');
});
