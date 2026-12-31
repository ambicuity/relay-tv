// Plex, Jellyfin and Emby in the iPhone front end.
import { expect, test } from '@playwright/test';
import { checkLibrary, LABEL, openAdd, playFilm, SERVER, usePlexFixture, type Kind } from './server-flow';

type W = any;
test.use({ contextOptions: { reducedMotion: 'reduce' } });
test.beforeEach(async ({ page }) => {
  await usePlexFixture(page);
  await page.goto('/ios/index.html');
  await page.waitForFunction(() => !!(window as W).__relayOnboarding && !!(window as W).relayShell?.provider && !!(window as W).__relayIosAccounts);
  await page.evaluate(() => (window as W).__relayOnboarding.complete('test'));
  await page.reload();
  await page.waitForFunction(() => !!(window as W).__relayDesign?.findRoot((c: any) => typeof c.openAdd === 'function'));
  await openAdd(page);
});

test('the sheet lists every type and Save waits for a choice', async ({ page }) => {
  await expect(page.locator('.ix-type .ix-label')).toHaveText(['M3U8', 'Xtream', 'Plex', 'Jellyfin', 'Emby']);
  await expect(page.locator('.ix-save')).not.toHaveClass(/ix-ready/);
  await page.locator('.ix-type', { hasText: 'Emby' }).click();
  await expect(page.locator('.ix-save')).toHaveClass(/ix-ready/);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-types.png` });
});

for (const kind of ['jellyfin', 'emby', 'plex'] as Kind[]) {
  test(`${LABEL[kind]}: added, browsed, played and shown in the playlist sheet`, async ({ page }) => {
    await page.locator('.ix-type', { hasText: LABEL[kind] }).click();
    await page.locator('.ix-save').click();
    if (kind === 'plex') {
      await expect(page.locator('.rd-form-code')).toHaveText('AB12');
      if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-code.png` });
    } else {
      for (const [i, v] of ['Home', new URL(`/test-${kind}`, page.url()).href, 'test-user', 'test-pass'].entries()) await page.locator('.ix-input input').nth(i).fill(v);
      await page.locator('.ix-save').click();
    }
    await expect(page.locator('.ix-save')).toHaveText('Open Playlist', { timeout: 20_000 });
    await page.locator('.ix-save').click();
    await checkLibrary(page, kind);
    await page.reload();
    await checkLibrary(page, kind);
    await expect.poll(() => page.evaluate(() => (window as W).__relayIosAccounts.active()?.name)).toBe(kind === 'plex' ? SERVER.plex : 'Home');
    await page.getByRole('tab', { name: 'Movies' }).click();
    await page.getByRole('button', { name: 'More', exact: true }).first().click();
    await expect(page.locator('.ix-server')).toContainText(SERVER[kind]);
    await expect(page.locator('.ix-server')).toContainText(LABEL[kind]);
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-${kind}-sheet.png` });
    await page.reload();
    await checkLibrary(page, kind);
    await playFilm(page);
  });
}
