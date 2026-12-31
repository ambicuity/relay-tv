// The iPhone front end (www/ios) at the size of a 390×844 iPhone: positions measured on the approved
// screens, and every control wired to real behaviour.
import { expect, test, type Locator, type Page } from '@playwright/test';
import { collectErrors, screen } from './helpers';
// @ts-ignore plain JS fixture
import { routeIosLibrary } from './fixtures/ios-library.mjs';

type W = any;
const HOME_ORDER = ['Featured', 'Continue watching', 'Discover', 'TV Guide', 'Favorite channels', 'Favorite series', 'Favorite movies', 'Trending series', 'Trending movies'];
const tab = (page: Page, name: string) => page.getByRole('tab', { name }).click();
const more = (page: Page) => page.getByRole('button', { name: 'More', exact: true }).first();
const titles = (page: Page) => page.locator('.ix-stitle').allInnerTexts();
const open = async (page: Page) => { await page.goto('/ios/index.html'); await expect(page.locator('.ix-tabs')).toBeVisible({ timeout: 20_000 }); };
const connect = async (page: Page, name: string, path: string) => {
  await page.evaluate(async ([n, p]) => {
    const w = window as W;
    w.__relayOnboarding.complete('test');
    w.__relayLibrary.saveProvider(await w.relayShell.provider.connect({ name: n, url: location.origin + p, user: 'test-user', pass: 'test-pass' }));
  }, [name, path]);
  await open(page);
  await expect.poll(() => page.evaluate(() => (window as W).__relayIosAccounts.active()?.name)).toBe(name);
};
async function touch(page: Page, target: Locator, moves: [number, number][], holdMs = 0) {
  const box = (await target.boundingBox())!, client = await page.context().newCDPSession(page);
  const x = box.x + box.width / 2, y = box.y + Math.min(box.height / 2, 20);
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  if (holdMs) await page.waitForTimeout(holdMs);
  for (const [dx, dy] of moves) { await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + dx, y: y + dy }] }); await page.waitForTimeout(30); }
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}
const drag = (dy: number, steps = 12): [number, number][] => Array.from({ length: steps }, (_, i) => [0, (dy * (i + 1)) / steps]);
const near = async (target: Locator, want: { x?: number; y?: number; width?: number; height?: number }, tolerance = 2) => {
  const box = (await target.first().boundingBox())! as Record<string, number>;
  for (const [k, v] of Object.entries(want)) expect(Math.abs(box[k] - v), `${k} of ${target}: ${box[k]}, expected ${v}`).toBeLessThanOrEqual(tolerance);
};

test.setTimeout(45_000);
test.use({ actionTimeout: 8_000, contextOptions: { reducedMotion: 'reduce' } }); // movement has its own tests (web.ios.motion.spec.ts)

test.describe('Relay TV iPhone front end (390×844)', () => {
  let errors: ReturnType<typeof collectErrors>;
  const requests: string[] = [];
  test.beforeEach(async ({ page, context }) => {
    requests.length = 0;
    await routeIosLibrary(context, requests);
    errors = collectErrors(page);
    await page.goto('/ios/index.html');
    await page.waitForFunction(() => !!(window as any).__relayOnboarding && !!(window as any).relayShell?.provider && !!(window as any).__relayIosAccounts);
    await connect(page, 'Sansat', '/ios-provider');
  });
  test.afterEach(() => errors.assertClean());

  test('screens sit where the approved design has them', async ({ page }) => {
    await page.evaluate(() => { const w = window as W; w.__relayIosStore.addRecent(w.RelayIosData.libraryKey(), 1004); });
    await near(page.locator('.ix-title'), { x: 16, y: 47, height: 44 });
    await near(more(page), { x: 330, y: 47, width: 44, height: 44 });
    await near(page.locator('.ix-search'), { x: 16, y: 102, width: 358, height: 38 });
    await near(page.locator('.ix-tabs'), { x: 21, y: 761, width: 348, height: 62 });
    await near(page.locator('.ix-more'), { x: 85, y: 507, width: 220, height: 51 }, 6);
    await near(page.locator('.ix-cart'), { x: 16, y: 651, width: 288, height: 161 });
    await near(page.locator('[data-screen-label=Home] .ix-poster .ix-art'), { width: 162, height: 244 });
    await near(page.locator('.ix-ranked .ix-art'), { width: 120, height: 180 });
    await tab(page, 'Live TV');
    await near(page.locator('.ix-cart'), { x: 16, y: 200, width: 288, height: 161 });
    await near(page.locator('.ix-guide'), { x: 16, width: 358, height: 56 });
    await near(page.locator('.ix-cat'), { x: 16, width: 175, height: 68 });
    await tab(page, 'Home');
    await more(page).click();
    await page.waitForTimeout(500);
    await near(screen(page, 'Settings'), { x: 0, y: 47, width: 390 });
    await near(screen(page, 'Settings').locator('.ix-group'), { x: 16, y: 165, width: 358 });
    await near(screen(page, 'Settings').locator('.ix-line'), { height: 53.3 }, 1);
  });

  test('Home shows featured, trending and discover from the playlist, matched with TMDB', async ({ page }) => {
    await expect(page.locator('.ix-hero').getByRole('img', { name: 'Lazarus' })).toBeVisible();
    await expect(page.locator('.ix-chip')).toHaveText('Trending');
    await expect(page.locator('.ix-facts')).toContainText('Sci-Fi & Fantasy, Action & Adventure');
    expect(await titles(page)).toEqual(['Discover', 'TV Guide', 'Trending series', 'Trending movies']);
    await expect(page.locator('.ix-ranked').first()).toHaveAttribute('aria-label', 'Lazarus');
    await touch(page, page.locator('.ix-hero-bg').first(), [[-40, 0], [-90, 0], [-140, 0]]);
    await expect(page.locator('.ix-hero-title')).toBeVisible();
    await page.locator('.ix-more').click();
    await expect(screen(page, 'Detail')).toBeVisible();
  });

  test('Home sections: remove, add back, choose a source, drag to reorder; kept after a relaunch', async ({ page }) => {
    const rows = () => screen(page, 'Customize').locator('.ix-plabel').evaluateAll((all) => all.map((x) => (x as HTMLElement).innerText.split('\n')[0]));
    await page.locator('.ix-customize').evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await page.locator('.ix-customize').click();
    expect(await rows()).toEqual(HOME_ORDER);
    await page.getByRole('button', { name: 'Remove Discover' }).click();
    await touch(page, page.getByRole('button', { name: 'Move Trending movies', exact: true }), drag(-130));
    await expect.poll(rows).toEqual(['Featured', 'Continue watching', 'TV Guide', 'Favorite channels', 'Favorite series', 'Trending movies', 'Favorite movies', 'Trending series']);
    await page.getByRole('button', { name: 'Add section' }).click();
    await page.getByRole('option', { name: 'Discover' }).click();
    await page.getByRole('button', { name: 'Options for Discover' }).click();
    await page.getByRole('option', { name: 'Movies' }).click();
    await expect(screen(page, 'Customize')).toContainText('Movies • Discover');
    await open(page);
    expect(await titles(page)).toEqual(['TV Guide', 'Trending movies', 'Trending series', 'Discover']);
  });

  test('a sheet closes when pulled down, and stays for a small pull', async ({ page }) => {
    await more(page).click();
    await touch(page, screen(page, 'Settings').locator('.ix-ftitle'), drag(50, 5));
    await expect(screen(page, 'Settings')).toBeVisible();
    await touch(page, screen(page, 'Settings').locator('.ix-ftitle'), drag(220));
    await expect(screen(page, 'Settings')).toHaveCount(0);
  });

  test('Live TV: categories, programme on now, guide, and a favourite by press and hold', async ({ page }) => {
    await tab(page, 'Live TV');
    await expect(page.locator('.ix-guide', { hasText: 'SONY TEN 3' })).toContainText('Asia Cup Highlights');
    await touch(page, page.locator('.ix-guide', { hasText: 'SONY TEN 3' }), [], 600);
    await page.getByRole('option', { name: 'Add to favorites' }).click();
    await expect(screen(page, 'Player')).toHaveCount(0);
    await page.locator('.ix-cat', { hasText: 'USA CBS' }).click();
    await expect(screen(page, 'Category').locator('.ix-guide')).toHaveCount(6);
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await page.locator('.ix-all').click();
    await expect(screen(page, 'TV Guide').locator('.ix-guide').first()).toBeInViewport();
    await expect(screen(page, 'Library')).toHaveCount(0);
    await tab(page, 'Home');
    expect(await titles(page)).toContain('Favorite channels');
    await open(page);
    expect(await titles(page)).toContain('Favorite channels');
  });

  test('a watched channel appears under Continue watching', async ({ page }) => {
    await page.route(/\/ios-provider\/live\//, (r) => r.fulfill({ status: 200, body: '' }));
    await tab(page, 'Live TV');
    await page.locator('.ix-guide', { hasText: 'SONY TEN 3' }).click();
    await expect(screen(page, 'Player')).toBeVisible();
    await expect.poll(() => page.evaluate(() => { const w = window as W; return w.__relayIosStore.recents(w.RelayIosData.libraryKey())[0]?.sid; })).toBe('1004');
    errors.errors.length = 0; // the sample channel has no video to decode
    await open(page);
    await expect(page.locator('.ix-card').first()).toContainText('SONY TEN 3');
    errors.errors.length = 0;
  });

  test('Series and Movies: newest first, category rows, a category grid, a favourite title', async ({ page }) => {
    await tab(page, 'Series');
    expect((await titles(page)).slice(0, 2)).toEqual(['Recently added', 'Ramadan Morocco 2026']);
    await expect(page.locator('.ix-poster').first()).toContainText('Lazarus');
    await page.locator('.ix-all').first().click();
    await expect(screen(page, 'Category').locator('.ix-poster')).toHaveCount(60);
    const [a, b] = await Promise.all([0, 1].map((i) => screen(page, 'Category').locator('.ix-poster').nth(i).boundingBox()));
    expect(a!.y).toBe(b!.y);
    await screen(page, 'Category').locator('.ix-poster').first().click();
    await screen(page, 'Detail').getByText('♡').click();
    await expect(screen(page, 'Detail').getByText('♥')).toBeVisible();
    await open(page);
    expect(await titles(page)).toContain('Favorite series');
  });

  test('playlists: add a second one, switch without a new download, edit, delete', async ({ page }) => {
    await tab(page, 'Movies');
    await page.locator('.ix-title').click();
    await screen(page, 'My playlists').getByText('Add playlist').click();
    const add = screen(page, 'Add playlist');
    await add.getByText('Save', { exact: true }).click();
    await expect(add.getByText('Select the type of playlist')).toBeVisible();
    await add.getByText('Xtream').click();
    await add.getByText('Save', { exact: true }).click();
    const values = ['MegaOTT', new URL('/ios-provider-two', page.url()).href, 'test-user', 'test-pass'];
    for (const [i, v] of values.entries()) await add.locator('input').nth(i).fill(v);
    await add.getByText('Save', { exact: true }).click();
    await add.getByText('Open Playlist').click({ timeout: 20_000 });
    await expect.poll(() => page.evaluate(() => (window as W).__relayIosAccounts?.list().map((a: W) => [a.name, a.active])).catch(() => 'reloading')).toEqual([['Sansat', false], ['MegaOTT', true]]);
    await open(page);
    await tab(page, 'Movies');
    await expect(page.locator('.ix-title')).toContainText('MegaOTT');
    requests.length = 0;
    await page.locator('.ix-title').click();
    await Promise.all([page.waitForEvent('load'), screen(page, 'My playlists').getByText('Sansat').click()]);
    await tab(page, 'Movies');
    await expect(page.locator('.ix-title')).toContainText('Sansat');
    expect(requests.filter((r) => /get_(vod|live)_streams|get_series$/.test(r)), 'the saved library is reused').toEqual([]);

    await more(page).click();
    await screen(page, 'Playlist').getByText('Edit details').click();
    await page.getByRole('dialog').getByRole('textbox').first().fill('Living Room');
    await Promise.all([page.waitForEvent('load'), page.getByRole('dialog').getByText('Save', { exact: true }).click()]);
    await tab(page, 'Movies');
    await expect(page.locator('.ix-title')).toContainText('Living Room');

    await more(page).click();
    await screen(page, 'Playlist').getByText('Delete').click();
    await Promise.all([page.waitForEvent('load'), page.getByText('Delete', { exact: true }).last().click()]);
    await tab(page, 'Movies');
    await expect(page.locator('.ix-title')).toContainText('MegaOTT');
    expect(await page.evaluate(() => (window as W).__relayIosAccounts.list().length)).toBe(1);
  });

  test('playlist sheet: server information, and hidden categories disappear', async ({ page }) => {
    await tab(page, 'Series');
    await more(page).click();
    await expect(page.locator('.ix-server')).toHaveText(/Status:\s*ACTIVE\s*Connections:\s*0\/1\s*Expiration date:\s*Sep \d+, 2027/);
    await screen(page, 'Playlist').getByText('Manage content').click();
    await screen(page, 'Settings').getByText('Series categories').click();
    await screen(page, 'Settings').locator('.ix-line', { hasText: 'Ramadan Morocco 2026' }).click();
    await page.getByRole('button', { name: 'Close' }).click({ position: { x: 190, y: 20 } });
    await expect(page.locator('.ix-cat').first()).toHaveText('RAMADAN EGYPT 2026');
    expect(await titles(page)).not.toContain('Ramadan Morocco 2026');
    await expect(page.locator('.ix-poster').first(), 'Recently added skips it too').toContainText('Sen Anlat Karadeniz');
    await page.evaluate(() => { const w = window as W; w.__relayIosStore.toggleHidden(w.RelayIosData.libraryKey(), 'live', 'BEIN SPORTS HD'); });
    await tab(page, 'Live TV');
    await expect(page.locator('.ix-guide').first()).not.toContainText('TEN 1');
    await page.locator('.ix-all').click();
    await expect(screen(page, 'TV Guide')).toContainText('STAR SPORTS 1');
    await expect(screen(page, 'TV Guide').getByText('BEIN SPORTS HD', { exact: true })).toHaveCount(0);
    await expect(screen(page, 'TV Guide').getByText('CHANNEL 9', { exact: false })).toHaveCount(0);
  });

  test('an M3U playlist without films explains the empty tabs', async ({ page }) => {
    await page.evaluate(async () => { const w = window as W; w.__relayLibrary.saveProvider(await w.relayShell.provider.connect({ type: 'm3u', url: new URL('/test-m3u/list.m3u', location.href).href, name: 'Links' })); });
    await open(page);
    await tab(page, 'Movies');
    await expect(page.locator('.ix-empty')).toContainText('No movies');
    await expect(page.locator('.ix-empty')).toContainText('under Live TV');
    await tab(page, 'Series');
    await expect(page.locator('.ix-empty')).toContainText('No series');
    await tab(page, 'Live TV');
    await expect(page.locator('.ix-guide').first()).toBeVisible();
    await expect(page.locator('.ix-empty')).toHaveCount(0);
    await page.evaluate(() => { const w = window as W; for (const c of w.__relayLive.liveCats) if (c.label !== 'All') w.__relayIosStore.toggleHidden(w.RelayIosData.libraryKey(), 'live', c.label || c.name || c); });
    await tab(page, 'Movies'); await tab(page, 'Live TV');
    await expect(page.locator('.ix-empty')).toContainText('All categories are hidden');
  });

  test('every Settings row opens something, and nothing unsupported is offered', async ({ page }) => {
    await more(page).click();
    const settings = screen(page, 'Settings');
    const labels = await settings.locator('.ix-label').evaluateAll((all) => all.map((x) => (x as HTMLElement).innerText.trim()));
    expect(labels).toEqual(['Sansat', 'Add playlist', 'Themes and icons', 'General', 'Profiles', 'User interface', 'Video player', 'Backup', 'EPG', 'Trakt', 'Subtitles and metadata', 'Help', 'Changelog', 'Rate the app', 'Acknowledgements', 'Terms and Conditions']);
    await expect(settings).not.toContainText(/VPN|DVR|Simkl|MDBList|UHF/);
    for (const label of labels.filter((l) => !['Add playlist', 'Themes and icons', 'Rate the app'].includes(l))) {
      await settings.locator('.ix-line', { hasText: label }).first().click();
      await expect(settings.locator('.ix-ftitle'), label).toHaveText(label);
      expect((await settings.locator('.ix-body').innerText()).trim().length, `${label} has content`).toBeGreaterThan(10);
      await settings.getByRole('button', { name: 'Back', exact: true }).click();
      await expect(settings.locator('.ix-ftitle')).toHaveText('Settings');
    }
  });

  test('a backup goes to the share sheet and restores the Home layout', async ({ page }) => {
    await page.evaluate(() => {
      const w = window as W;
      Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => true });
      Object.defineProperty(navigator, 'share', { configurable: true, value: async (d: W) => { w.__shared = { name: d.files[0].name, text: await d.files[0].text() }; } });
      w.__relayIosStore.remove('disc');
      w.__relayIosStore.toggleFavorite(w.RelayIosData.libraryKey(), 'series', 2001);
    });
    await more(page).click();
    await screen(page, 'Settings').getByText('Backup').click();
    await screen(page, 'Settings').getByText('Create backup').click();
    const fields = page.getByRole('dialog').locator('input');
    await fields.nth(0).fill('long passphrase'); await fields.nth(1).fill('long passphrase');
    await page.getByRole('dialog').getByText('Create', { exact: true }).click();
    await expect.poll(() => page.evaluate(() => (window as W).__shared?.name)).toMatch(/^Relay TV backup .*\.relaybackup$/);
    const text = await page.evaluate(() => (window as W).__shared.text);
    expect(text).not.toContain('test-pass');
    // Another phone: the same playlist under a new library id, nothing else saved.
    await page.evaluate(async () => { const w = window as W; await w.relayShell.provider.forget(); await w.__relaySecrets.setJson('playlist-accounts', null); localStorage.clear(); });
    await page.reload();
    await page.waitForFunction(() => !!(window as W).__relayIosAccounts && !!(window as W).__relayOnboarding);
    await connect(page, 'Sansat', '/ios-provider');
    expect(await titles(page)).not.toContain('Favorite series');
    await more(page).click();
    await screen(page, 'Settings').getByText('Backup', { exact: true }).click();
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), screen(page, 'Settings').getByText('Restore backup').click()]);
    await chooser.setFiles({ name: 'x.relaybackup', mimeType: 'application/json', buffer: Buffer.from(text) });
    await page.getByRole('dialog').locator('input').last().fill('long passphrase');
    await Promise.all([page.waitForEvent('load'), page.getByRole('dialog').getByText('Restore', { exact: true }).click()]);
    await open(page);
    expect(await titles(page)).not.toContain('Discover');
    expect(await titles(page), 'favourites follow the playlist to another phone').toContain('Favorite series');
  });

  test('search finds titles and channels', async ({ page }) => {
    await page.getByRole('textbox', { name: 'Search' }).fill('willow');
    await expect(page.getByText(/BAB WILLOW CRICKET/).first()).toBeVisible();
    await page.getByRole('button', { name: 'Clear search' }).click();
    await expect(page.locator('.ix-hero')).toBeVisible();
  });
});

test('first launch on iPhone: a playlist is required, then Home opens with it', async ({ page, context }) => {
  await routeIosLibrary(context);
  const errors = collectErrors(page);
  await page.goto('/ios/index.html');
  const intro = page.locator('#relay-onboarding'), add = screen(page, 'Add playlist');
  await expect(intro.getByText('Welcome to Relay TV')).toBeVisible({ timeout: 20_000 });
  await intro.locator('.ob-primary').click();
  await intro.locator('.ob-primary').click();
  await add.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(intro.getByText('Add your first playlist')).toBeVisible();
  await intro.locator('.ob-primary').click();
  await add.getByText('Xtream').click();
  await add.getByText('Save', { exact: true }).click();
  for (const [i, v] of ['Sansat', new URL('/ios-provider', page.url()).href, 'test-user', 'test-pass'].entries()) await add.locator('input').nth(i).fill(v);
  await add.getByText('Save', { exact: true }).click();
  await add.getByText('Open Playlist').click({ timeout: 20_000 });
  await intro.getByText('Start Watching').click({ timeout: 20_000 });
  await expect(page.locator('.ix-hero')).toBeVisible({ timeout: 20_000 });
  await expect(intro).toBeHidden();
  errors.assertClean();
});
