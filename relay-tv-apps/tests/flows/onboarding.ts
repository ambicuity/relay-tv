// First-run experience flows. Shared by both designs; `sheet` names the design's
// own Add Playlist screen and `doneLabel` its final button.
import { expect, type Page } from '@playwright/test';
import { type Flow, screen, fillAndBlur, settleViewport } from '../helpers';

const ob = (page: Page) => page.locator('#relay-onboarding');
const primary = (page: Page) => ob(page).locator('.ob-primary');
const api = (page: Page, call: string) => page.evaluate((c) => (window as any).__relayOnboarding[c](), call);

export async function resetOnboarding(page: Page) {
  await page.evaluate(async () => { await (window as any).relayShell?.provider?.forget(); localStorage.removeItem('relay.onboarding.v1'); localStorage.removeItem('relay.library.v1'); });
  await page.reload();
  await expect(primary(page)).toBeVisible({ timeout: 20_000 });
  await settleViewport(page);
}

export function onboardingFlows(opts: { sheet: string; importedTitle: string; doneLabel: RegExp; mobile: boolean }): Flow[] {
  return [
    { name: 'first run: Welcome → Add your first playlist; a playlist is required (no skip), cancelling returns', run: async (page) => {
      await resetOnboarding(page);
      await expect(ob(page)).toHaveAttribute('data-theme', opts.mobile ? 'mobile' : 'desktop');
      await expect(ob(page).getByText('Welcome to Relay TV')).toBeVisible();
      await expect(ob(page).getByText('Live TV and TV Guide')).toBeVisible();
      await primary(page).click();
      await expect(ob(page).getByText('Add your first playlist')).toBeVisible();
      await expect(ob(page).getByText('Xtream Codes')).toBeVisible();
      await expect(ob(page).getByText('Skip for now')).toHaveCount(0);
      await primary(page).click();
      await expect(ob(page)).toBeHidden();
      await expect(screen(page, opts.sheet)).toBeVisible();
      // Nothing of the demo-filled app may show behind the sheet during first run.
      await expect(page.getByText(opts.mobile ? 'Continue watching' : 'Home Fiber', { exact: true }).first()).toBeHidden();
      await expect(page.getByText(opts.mobile ? 'Neon Runners' : 'Favorite Channels', { exact: true }).first()).toBeHidden();
      if (opts.mobile) await screen(page, opts.sheet).getByText('Cancel', { exact: true }).first().click();
      else await page.keyboard.press('Escape');
      await expect(screen(page, opts.sheet)).toHaveCount(0);
      await expect(ob(page).getByText('Add your first playlist')).toBeVisible();
      expect(await api(page, 'step')).toBe('playlist');
    } },
    { name: 'first run: importing a playlist leaves only that playlist, no demo favourites/downloads/recordings, and persists', run: async (page) => {
      await resetOnboarding(page);
      await primary(page).click();
      await primary(page).click();
      await expect(screen(page, opts.sheet)).toBeVisible();
      await screen(page, opts.sheet).getByText('Continue', { exact: true }).click();
      await fillAndBlur(page, screen(page, opts.sheet).locator('input').first(), 'Onboarding Provider');
      const inputs = screen(page, opts.sheet).locator('input');
      if (await inputs.count() === 4) {
        // The fixture lives on the Playwright web server. Browsers are served from it; Electron
        // (app://) and Android (10.0.2.2) must address it explicitly.
        const native = await page.evaluate(() => (window as any).relayShell?.kind === 'capacitor');
        const served = /^https?:/.test(page.url()) ? new URL('/test-provider', page.url()).href : 'http://127.0.0.1:4173/test-provider';
        const server = native ? (process.env.RELAY_TEST_PROVIDER_URL || 'http://10.0.2.2:4173/test-provider') : served;
        await fillAndBlur(page, inputs.nth(1), server);
        await fillAndBlur(page, inputs.nth(2), 'test-user');
        await fillAndBlur(page, inputs.nth(3), 'test-pass');
      }
      await screen(page, opts.sheet).getByText('Import', { exact: true }).click();
      await expect(screen(page, opts.sheet).getByText(opts.importedTitle)).toBeVisible({ timeout: 15_000 });
      await screen(page, opts.sheet).getByText(opts.doneLabel).last().click();
      await expect(ob(page).getByText('You’re ready to watch')).toBeVisible();
      await primary(page).click();
      await expect(ob(page)).toHaveCount(0);
      // The app reloads itself with the imported library; checking earlier races that reload.
      await page.waitForFunction(() => !!(window as any).__relayLive, undefined, { timeout: 20_000 });
      const assertFresh = async () => {
        if (opts.mobile) await page.getByText('Live TV', { exact: true }).last().click();
        await expect(page.getByText('Onboarding Provider').first()).toBeVisible();
        await expect(page.getByText('TV Guide sync failed')).toHaveCount(0);
        if (opts.mobile) {
          // The mobile design opens the new playlist on the Library tab; the fresh-start rule applies to Home.
          await page.getByText('Home', { exact: true }).last().click();
          await expect(screen(page, 'Home')).toBeVisible();
          await expect(screen(page, 'Home').getByText('Continue watching', { exact: true })).toHaveCount(0);
        } else {
          await expect(page.getByText('Continue Watching', { exact: true })).toHaveCount(0);
        }
        if (!opts.mobile) {
          await expect(page.getByText('Home Fiber', { exact: true })).toHaveCount(0);
          await expect(screen(page, 'Main window').locator('aside').getByText('Motor 1', { exact: true })).toHaveCount(0); // demo favourite gone from the sidebar
          await page.keyboard.press('Meta+2');
          await page.getByText('Downloads', { exact: true }).first().click();
          await expect(screen(page, 'Downloads').getByText('No Downloads', { exact: true })).toBeVisible();
          await page.keyboard.press('Meta+1');
        }
      };
      await assertFresh();
      const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('relay.library.v1') || 'null'));
      expect(saved?.playlists?.[0]?.name).toBe('Onboarding Provider');
      await page.reload();
      await expect(page.locator('[data-screen-label]').first()).toBeVisible({ timeout: 20_000 });
      await page.waitForTimeout(800);
      await expect(ob(page)).toHaveCount(0);
      await assertFresh();
    } },
    { name: 'first run: the design\'s shortcuts stay blocked and Enter advances', run: async (page) => {
      await resetOnboarding(page);
      await page.keyboard.press(opts.mobile ? 'Escape' : 'Meta+2');
      await expect(ob(page).getByText('Welcome to Relay TV')).toBeVisible();
      await page.keyboard.press('Enter');
      await expect(ob(page).getByText('Add your first playlist')).toBeVisible();
      if (opts.mobile) {
        expect(await page.evaluate(() => (window as any).__relayHandleBack())).toBe(true);
        await expect(ob(page).getByText('Welcome to Relay TV')).toBeVisible();
      }
      await api(page, 'complete');
      await expect(ob(page)).toHaveCount(0);
    } },
  ];
}
