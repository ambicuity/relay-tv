import { test, expect } from '@playwright/test';
import { screen, waitForBoot } from './helpers';

for (const outcome of ['success', 'wrong-password'] as const) {
  test(`real browser provider client: ${outcome}`, async ({ page }, info) => {
    const mobile = info.project.name === 'web-mobile';
    const layout = mobile ? 'mobile' : 'desktop';
    const sheetName = mobile ? 'Add playlist' : 'Sheet';
    await page.goto(`/${layout}/index.html`);
    await waitForBoot(page);
    await page.evaluate(() => {
      const root = (window as any).__relayDesign.findRoot((c: any) => typeof c.openAdd === 'function');
      root.openAdd();
    });
    const sheet = screen(page, sheetName);
    await sheet.getByText('Continue', { exact: true }).click();
    const fields = sheet.locator('input');
    await fields.nth(0).fill('Verified Fixture');
    await fields.nth(1).fill(new URL('/test-provider', page.url()).href);
    await fields.nth(2).fill('test-user');
    await fields.nth(3).fill(outcome === 'success' ? 'test-pass' : 'wrong');
    await sheet.getByText('Import', { exact: true }).click();
    if (outcome === 'wrong-password') {
      await expect(page.getByText('Invalid username or password.', { exact: true })).toBeVisible();
      expect(await page.evaluate(async () => (window as any).relayShell.provider.status())).toMatchObject({ connected: false });
      return;
    }
    await expect(sheet.getByText(mobile ? 'All Set' : 'Playlist Added', { exact: true })).toBeVisible();
    await sheet.getByText(mobile ? 'Open Playlist' : 'Done', { exact: true }).last().click();
    await page.waitForFunction(() => (window as any).__relayLive?.playlist?.name === 'Verified Fixture');
    await waitForBoot(page);
    const loaded = await page.evaluate(() => {
      const L = (window as any).__relayLive;
      const root = (window as any).__relayDesign.findRoot((c: any) => typeof c.openAdd === 'function');
      if (typeof root.route === 'function') root.openTitle(L.series[0].title, 'series', L.series[0]);
      else root.openTitle(L.series[0].title, 'SERIES', 0, L.series[0]);
      return { movies: L.movies.length, series: L.series.length, channels: L.channels.length };
    });
    expect(loaded).toEqual({ movies: 1, series: 1, channels: 1 });
    await expect(screen(page, 'Detail').getByText(/Fixture Episode/).first()).toBeVisible();
    await expect(screen(page, 'Detail').getByText('Signal', { exact: true })).toHaveCount(0);
    await expect(screen(page, 'Detail').getByText('Series Actor One').first()).toBeVisible();
    // Episodes not yet aired say when they air and explain instead of failing to play.
    const detail = screen(page, 'Detail');
    await expect(detail.getByText(/Airs Jan 1, 2099/).first()).toBeVisible();
    await detail.getByText(/Future Finale/).first().click();
    await expect(page.getByText('Coming Jan 1, 2099').first()).toBeVisible();
    await page.getByText('OK', { exact: true }).last().click();
    expect(await page.evaluate(() => { const r = (window as any).__relayDesign.findRoot((c: any) => typeof c.openAdd === 'function'); return r.state.player; })).toBeFalsy();
    // Every fact in the Ratings row carries its icon (masked chip).
    const masks = await detail.locator('div[style*="vendor/lucide/icons/"]').evaluateAll((els) => els.map((el) => getComputedStyle(el).webkitMaskImage || getComputedStyle(el).maskImage));
    expect(masks.some((m) => /calendar\.svg/.test(m))).toBe(true);
    expect(masks.some((m) => /star\.svg/.test(m))).toBe(true);
    expect(masks.every((m) => /\.svg/.test(m))).toBe(true);
    // Movie details come from get_vod_info: plot, genres, runtime and cast replace the catalog stub.
    await page.evaluate(() => {
      const L = (window as any).__relayLive;
      const root = (window as any).__relayDesign.findRoot((c: any) => typeof c.openAdd === 'function');
      if (typeof root.route === 'function') root.openTitle(L.movies[0].title, 'movie', L.movies[0]);
      else root.openTitle(L.movies[0].title, 'MOVIE', 0, L.movies[0]);
    });
    const movie = screen(page, 'Detail');
    await expect(movie.getByText('Fixture movie plot from get_vod_info.')).toBeVisible();
    await expect(movie.getByText('Thriller, Crime').first()).toBeVisible();
    await expect(movie.getByText('Movie Actor One').first()).toBeVisible();
    if (!mobile) await expect(movie.getByText('1 hr 26 min').first()).toBeVisible();
    await page.reload();
    await page.waitForFunction(() => (window as any).__relayLive?.playlist?.name === 'Verified Fixture');
    expect(await page.evaluate(async () => (window as any).relayShell.provider.status())).toMatchObject({ connected: true });
  });
}

// Plain M3U link through the shared runtime (the code the phone and Android TV apps run).
test('plain M3U link imports its channels and the stream URL is the channel’s own', async ({ page }, info) => {
  const layout = info.project.name === 'web-mobile' ? 'mobile' : 'desktop';
  await page.goto(`/${layout}/index.html`);
  await waitForBoot(page);
  const m3u = new URL('/test-m3u/list.m3u', page.url()).href;
  const summary = await page.evaluate((url) => (window as any).relayShell.provider.connect({ type: 'm3u', url, name: 'Browser M3U' }), m3u);
  expect(summary.line).toMatch(/3 channels/);
  await page.reload();
  await page.waitForFunction(() => (window as any).__relayLive?.playlist?.name === 'Browser M3U');
  const lib = await page.evaluate(() => { const L = (window as any).__relayLive; return { live: L.counts.live, url: (window as any).relayShell.streamUrl('live', 2, 'ts'), account: null }; });
  expect(lib.live).toBe('3');
  expect(lib.url).toBe(new URL('/test-m3u/stream/2.ts', page.url()).href);
  const account = await page.evaluate(() => (window as any).relayShell.provider.account());
  expect(account.status).toBe('Active');
  const refreshed = await page.evaluate(() => (window as any).relayShell.provider.refresh().then((s: any) => s.line, (e: Error) => e.message));
  expect(refreshed).toMatch(/3 channels/);
  const file = await page.evaluate(() => (window as any).relayShell.provider.connect({ type: 'file', content: '#EXTM3U\n#EXTINF:-1,Only\nhttp://x.example/1.ts\n', fileName: 'One.m3u' }).then((s: any) => s.line, (e: Error) => e.message));
  expect(file).toMatch(/1 channel/);
});

test('deleting the playlist returns to Welcome, never to the sample content', async ({ page }, info) => {
  await page.goto(`/${info.project.name === 'web-mobile' ? 'mobile' : 'desktop'}/index.html`);
  await waitForBoot(page);
  await page.evaluate(() => {
    (window as any).__relayOnboarding.complete('test');
    return (window as any).relayShell.provider.connect({ name: 'Short Lived', url: `${location.origin}/test-provider`, user: 'test-user', pass: 'test-pass' });
  });
  await page.reload();
  await page.waitForFunction(() => (window as any).__relayLive?.playlist?.name === 'Short Lived');
  await waitForBoot(page);
  await expect(page.locator('#relay-onboarding')).toHaveCount(0);
  await page.evaluate(() => { (window as any).__relayCatalogUI.forget((window as any).__relayDesign.findRoot((c: any) => typeof c.openAdd === 'function')); });
  await expect(page.locator('#relay-onboarding').getByText('Welcome to Relay TV')).toBeVisible({ timeout: 20_000 });
  expect(await page.evaluate(async () => (window as any).relayShell.provider.status())).toMatchObject({ connected: false });
});
