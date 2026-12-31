// Plex, Jellyfin and Emby in the desktop, Android phone and Android TV designs.
import { expect, test, type Page } from '@playwright/test';
import { screen, waitForBoot } from './helpers';
import { checkLibrary, LABEL, openAdd, openFilm, playFilm, usePlexFixture, type Kind } from './server-flow';

const isPhone = (page: Page) => page.viewportSize()!.width < 900;
async function start(page: Page, project: string) {
  await page.goto(`/${project.replace('web-', '')}/index.html`);
  await waitForBoot(page);
  await openAdd(page);
  return screen(page, isPhone(page) ? 'Add playlist' : 'Sheet');
}
async function finish(page: Page) {
  const sheet = screen(page, isPhone(page) ? 'Add playlist' : 'Sheet');
  await expect(sheet.getByText(isPhone(page) ? 'All Set' : 'Playlist Added', { exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(sheet.getByText('451 movies · 1 series')).toBeVisible();
  await sheet.getByText(isPhone(page) ? 'Open Playlist' : 'Done', { exact: true }).last().click();
}

for (const kind of ['jellyfin', 'emby'] as Kind[]) {
  test(`${LABEL[kind]}: added from the sheet, browsed and played`, async ({ page }, info) => {
    const sheet = await start(page, info.project.name);
    await sheet.getByText(LABEL[kind], { exact: true }).click();
    await sheet.getByText('Continue', { exact: true }).click();
    const fields = sheet.locator('input');
    await expect(fields).toHaveCount(4);
    for (const [i, v] of ['Home', new URL(`/test-${kind}`, page.url()).href, 'test-user', 'test-pass'].entries()) await fields.nth(i).fill(v);
    await sheet.getByText('Import', { exact: true }).click();
    await finish(page);
    await checkLibrary(page, kind);
    await page.reload();
    await checkLibrary(page, kind); // kept after a restart
    await playFilm(page);
  });
}

test('Jellyfin: a wrong password says so', async ({ page }, info) => {
  const sheet = await start(page, info.project.name);
  await sheet.getByText('Jellyfin', { exact: true }).click();
  await sheet.getByText('Continue', { exact: true }).click();
  for (const [i, v] of ['Home', new URL('/test-jellyfin', page.url()).href, 'test-user', 'nope'].entries()) await sheet.locator('input').nth(i).fill(v);
  await sheet.getByText('Import', { exact: true }).click();
  await expect(page.getByText('The username or password is not right.', { exact: true })).toBeVisible();
});

test('Plex: code, one of two servers, library and film', async ({ page }, info) => {
  await usePlexFixture(page, true);
  const sheet = await start(page, info.project.name);
  await sheet.getByText('Plex', { exact: true }).click();
  await sheet.getByText('Continue', { exact: true }).click();
  await expect(page.locator('.rd-form-code')).toHaveText('AB12');
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-${info.project.name}.png` });
  await page.locator('.rd-item', { hasText: 'Living Room Plex' }).click();
  await finish(page);
  await checkLibrary(page, 'plex');
  await page.reload();
  await checkLibrary(page, 'plex');
  await playFilm(page);
});

test('Plex: a film refused away from home explains why', async ({ page }, info) => {
  await usePlexFixture(page);
  const sheet = await start(page, info.project.name);
  await sheet.getByText('Plex', { exact: true }).click();
  await sheet.getByText('Continue', { exact: true }).click();
  await finish(page);
  await checkLibrary(page, 'plex');
  await openFilm(page, 'Film 001');
  await expect(page.getByText(/Plex Pass/).first()).toBeVisible({ timeout: 20_000 });
});
