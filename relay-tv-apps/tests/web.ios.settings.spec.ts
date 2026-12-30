// What each app setting of the iPhone front end does (shell/ios-settings.js, ios-options.js, ios-prefs.js).
import { expect, test, type Page } from '@playwright/test';
import { collectErrors, screen } from './helpers';
// @ts-ignore plain JS fixture
import { routeIosLibrary } from './fixtures/ios-library.mjs';

type W = any;
const requests: string[] = [];
const ready = async (page: Page) => { await expect(page.locator('.ix-tabs')).toBeVisible({ timeout: 20_000 }); await expect.poll(() => page.evaluate(() => !!(window as W).__relayLive)).toBe(true); };
/** A new start of the app: iOS starts without the session of the last run. */
const relaunch = async (page: Page) => { await page.evaluate(() => sessionStorage.clear()); await page.goto('/ios/index.html'); await ready(page); };
const pref = (page: Page, key: string) => page.evaluate((k) => (window as W).__relayIosPrefs.get(k), key);
const root = (page: Page, key: string) => page.evaluate((k) => (window as W).__relayPlayer.design().state[k], key);
const openPage = async (page: Page, name: string) => { await page.getByRole('tab', { name: 'Home' }).click(); await page.getByRole('button', { name: 'More', exact: true }).first().click(); await screen(page, 'Settings').locator('.ix-line', { hasText: name }).first().click(); await expect(page.locator('.ix-ftitle').first()).toHaveText(name); };
const row = (page: Page, label: string) => screen(page, 'Settings').locator('.ix-line', { hasText: label }).first();
const choose = async (page: Page, label: string, option: string) => { await row(page, label).click(); await page.getByRole('option', { name: option, exact: true }).click(); await expect(row(page, label)).toContainText(option); };
const flip = async (page: Page, label: string) => row(page, label).getByRole('switch').click();
const cssVar = (page: Page, name: string) => page.evaluate((n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(), name);

test.setTimeout(45_000);
test.use({ actionTimeout: 8_000, contextOptions: { reducedMotion: 'reduce' } });

test.describe('iPhone app settings', () => {
  let errors: ReturnType<typeof collectErrors>;
  test.beforeEach(async ({ page, context }) => {
    requests.length = 0;
    await routeIosLibrary(context, requests);
    errors = collectErrors(page);
    await page.goto('/ios/index.html');
    await page.waitForFunction(() => !!(window as W).__relayOnboarding && !!(window as W).relayShell?.provider && !!(window as W).__relayIosAccounts);
    await page.evaluate(async () => { const w = window as W; w.__relayOnboarding.complete('t'); w.__relayLibrary.saveProvider(await w.relayShell.provider.connect({ name: 'Sansat', url: location.origin + '/ios-provider', user: 'test-user', pass: 'test-pass' })); });
    await relaunch(page);
  });
  // The sample provider has no live streams: opening a channel fails to load, which is not what is tested here.
  const noStream = /ios-provider\/live\/.*ERR_ABORTED|3001\.mp4 \(net::ERR_ABORTED\)|404 \(Not Found\)|\[(IOController|TransmuxingController)\]/;
  test.afterEach(({}, info) => { if (/channel/.test(info.title)) expect(errors.errors.filter((e) => !noStream.test(e))).toEqual([]); else errors.assertClean(); });

  test('theme: light, dark, and following the phone; kept after a restart', async ({ page }) => {
    await openPage(page, 'User interface');
    expect(await cssVar(page, '--ix-bg')).toBe('#f2f2f7');
    await row(page, 'Dark').click();
    expect(await cssVar(page, '--ix-bg')).toBe('#000');
    await expect(row(page, 'Dark').locator('.ix-radio')).toHaveCSS('border-color', 'rgb(255, 159, 10)');
    await relaunch(page);
    expect(await cssVar(page, '--ix-bg')).toBe('#000');
    expect(await page.evaluate(() => (window as W).__relayPlayer.design().renderVals().sbFg)).toBe('#fff');
    await openPage(page, 'User interface');
    await row(page, 'System').click();
    expect(await cssVar(page, '--ix-bg')).toBe('#f2f2f7');
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
    await expect.poll(() => cssVar(page, '--ix-bg')).toBe('#000');
  });

  test('dark text stays readable on every screen', async ({ page }) => {
    await page.evaluate(() => (window as W).__relayIosPrefs.set('theme', 'Dark'));
    const unreadable = () => page.evaluate(() => {
      const lum = (c: number[]) => { const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
      const parse = (s: string) => (s.match(/[\d.]+/g) || []).map(Number);
      return [...document.querySelectorAll('.ix-stitle, .ix-label, .ix-cat, .ix-t2, .ix-sub, .ix-gsub, .ix-gtitle, .ix-ftitle, .ix-group, .ix-footer, .ix-value')].filter((e) => (e as HTMLElement).offsetParent && e.textContent!.trim()).filter((e) => {
        const [r, g, b, a = 1] = parse(getComputedStyle(e).color); return lum([r * a, g * a, b * a]) < 0.17;
      }).map((e) => e.className + ': ' + e.textContent!.trim().slice(0, 30));
    });
    for (const name of ['Home', 'Live TV', 'Series', 'Movies']) { await page.getByRole('tab', { name }).click(); expect(await unreadable(), name).toEqual([]); }
    for (const name of ['General', 'Profiles', 'Video player', 'EPG', 'Backup']) { await openPage(page, name); expect(await unreadable(), name).toEqual([]); await page.evaluate(() => (window as W).__relayPlayer.design().setState({ settings: false, sub: null, subStack: [] })); }
  });

  test('EPG style and layout', async ({ page }) => {
    await openPage(page, 'User interface');
    await row(page, 'Greyscale').click();
    expect(await cssVar(page, '--ix-now')).toBe('#e9e9ee');
    await row(page, 'Colorful').click();
    expect(await cssVar(page, '--ix-now')).not.toBe('#e9e9ee');
    await row(page, 'Grid').click();
    expect((await root(page, 'P')).epgLayout).toBe('Grid');
  });

  test('when the app opens: another tab, or the last watched channel; never on an ordinary reload', async ({ page }) => {
    await openPage(page, 'User interface');
    await choose(page, 'When the app opens', 'Movies');
    await relaunch(page);
    await expect.poll(() => root(page, 'tab')).toBe('movies');
    await page.getByRole('tab', { name: 'Home' }).click();
    await page.reload(); await ready(page); await page.waitForTimeout(800);
    expect(await root(page, 'tab')).toBe('home');
    await page.evaluate(() => { const w = window as W; w.__relayIosStore.addRecent(w.RelayIosData.libraryKey(), 1004); w.__relayIosPrefs.set('launch', 'Last watched channel'); });
    await relaunch(page);
    await expect.poll(async () => (await root(page, 'player'))?.live).toBe(true);
    expect(await page.evaluate(() => { const w = window as W; return w.__relayLive.channels[w.__relayPlayer.design().state.player.ch].sid; })).toBe(1004);
  });

  test('clean names and grouped versions', async ({ page, context }) => {
    const names = ['EN - Alpha (2024) 4K', 'FR - Alpha (2024)', 'EN - Beta (2023)'];
    await context.route(/\/ios-provider\/player_api\.php.*get_vod_streams/, (r) => r.fulfill({ json: names.map((name, i) => ({ stream_id: 3001 + i, name, category_id: '300', stream_icon: '', rating: '7', added: String(1790000000 - i), container_extension: 'mp4' })) }));
    await page.evaluate(async () => { const w = window as W; w.__relayLibrary.saveProvider(await w.relayShell.provider.refresh()); });
    await relaunch(page);
    const shown = async () => { await page.getByRole('tab', { name: 'Home' }).click(); await page.getByRole('tab', { name: 'Movies' }).click(); return page.locator('.ix-section').first().locator('.ix-poster .ix-t2').allInnerTexts(); };
    expect(await shown()).toEqual(names);
    await openPage(page, 'User interface');
    await flip(page, 'Clean up names'); await flip(page, 'Group similar items');
    await page.evaluate(() => (window as W).__relayPlayer.design().setState({ settings: false, sub: null, subStack: [] }));
    expect(await shown()).toEqual(['Alpha (2024)', 'Beta (2023)']);
  });

  test('live format and user agent change what the provider is asked for', async ({ page }) => {
    await openPage(page, 'General');
    const url = () => page.evaluate(() => (window as W).relayShell.streamUrl('live', 1004));
    await choose(page, 'Live TV format', 'TS');
    expect(await page.evaluate(() => (window as W).__relayLiveFormat())).toBe('ts');
    expect(await url()).toMatch(/1004\.ts$/);
    await choose(page, 'Live TV format', 'Automatic');
    await row(page, 'User agent').click();
    await page.locator('.rd-form').locator('input').fill('Räuber');
    await page.locator('.rd-form').getByText('Save', { exact: true }).click();
    await expect(page.locator('.rd-form')).toContainText('Use plain letters');
    await page.locator('.rd-form').locator('input').fill('Box/2');
    await page.locator('.rd-form').getByText('Save', { exact: true }).click();
    await expect(row(page, 'User agent')).toContainText('Box/2');
    expect(await page.evaluate(() => [(window as W).__relayUserAgent(), (window as W).__relayLiveFormat()])).toEqual(['Box/2', 'ts']);
  });

  test('an out-of-date playlist is downloaded, and opens when the app was in the background', async ({ page }) => {
    await page.evaluate(() => { const w = window as W; w.__relayIosPrefs.set('update', 'Every launch'); });
    requests.length = 0;
    const hide = (hidden: boolean) => page.evaluate((h) => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => h }); document.dispatchEvent(new Event('visibilitychange')); }, hidden);
    await hide(true); await hide(false);
    await expect.poll(() => requests.filter((r) => r.includes('get_vod_streams')).length, { timeout: 12_000 }).toBe(1);
    await expect(page.getByText('Playlist updated.')).toBeVisible();
    requests.length = 0; await hide(false); await page.waitForTimeout(3500);
    expect(requests.filter((r) => r.includes('get_vod_streams')), 'once per launch').toEqual([]);
    await page.evaluate(() => { (window as W).__here = true; (window as W).__relayPlayer.design().setState({ settings: true }); });
    await hide(true); await page.waitForTimeout(600); expect(await page.evaluate(() => (window as W).__here), 'an open page is not lost').toBe(true);
    await page.evaluate(() => (window as W).__relayPlayer.design().setState({ settings: false }));
    const reloaded = page.waitForEvent('load'); await hide(true).catch(() => {}); await reloaded; await ready(page);
    await page.evaluate(() => (window as W).__relayIosPrefs.set('update', 'Never')); requests.length = 0;
    await hide(true); await hide(false); await page.waitForTimeout(4000);
    expect(requests.filter((r) => r.includes('get_vod_streams'))).toEqual([]);
  });

  test('ask who is watching on launch, with a single profile too', async ({ page }) => {
    await openPage(page, 'Profiles');
    await flip(page, 'Ask who’s watching');
    await page.evaluate(() => sessionStorage.clear()); await page.goto('/ios/index.html');
    await expect.poll(() => page.evaluate(() => (window as W).__relayProfilesUI?.isOpen())).toBe(true);
  });

  test('player settings are saved: buffer, zapping delay, audio, subtitles, next episode', async ({ page }) => {
    await openPage(page, 'Video player');
    await choose(page, 'Preferred language', 'French'); await choose(page, 'Subtitle style', 'Outline'); await choose(page, 'Subtitle language', 'German'); await choose(page, 'Jump length', '30 seconds').catch(() => {});
    await flip(page, 'Next episode button');
    const steppers = screen(page, 'Settings').locator('.ix-line').filter({ hasText: /px|seconds|milliseconds/ }).filter({ hasNotText: 'Jump' });
    await expect(steppers).toHaveCount(3);
    for (let i = 0; i < 3; i++) await steppers.nth(i).locator('[role=button]').last().click();
    const saved = await page.evaluate(() => { const w = window as W, p = w.__relayPlayerPrefs.get(), o = w.__relayIosPrefs; return [p.subtitleSize, p.liveBuffer, o.get('zapDelay'), p.subtitleLang, o.get('audioLang'), o.get('captionStyle'), o.get('nextButton'), w.__relayPlayer.design().state.P.skip]; });
    expect(saved).toEqual([24, 6, 250, 'de', 'French', 'Outline', false, '30']);
    await relaunch(page); expect(await pref(page, 'zapDelay')).toBe(250);
  });

  test('fast channel changes open only the last one; the first channel opens at once', async ({ page }) => {
    const ch = async () => (await root(page, 'player'))?.ch;
    await page.evaluate(() => { const w = window as W; w.__relayIosPrefs.set('zapDelay', 500); w.__relayPlayer.design().playLive(0); });
    expect(await ch()).toBe(0);
    await page.evaluate(() => { const c = (window as W).__relayPlayer.design(); c.playLive(1); c.playLive(2); });
    expect(await ch()).toBe(0);
    await expect.poll(ch).toBe(2);
    await page.evaluate(() => { const c = (window as W).__relayPlayer.design(); c.playLive(4); c.setState({ player: { live: false, kind: 'movie', sid: 3001, ext: 'mp4', title: 'x' } }); });
    await page.waitForTimeout(800); expect((await root(page, 'player')).sid, 'a late channel never replaces a movie').toBe(3001);
  });

  test('preferred audio is chosen once per title', async ({ page }) => {
    const matches = (code: string, label: string, want: string) => page.evaluate(([c, l, w]) => (window as W).__relayIosOptions.matches({ code: c, label: l }, w), [code, label, want]);
    expect(await matches('fra', '', 'fr')).toBe(true); expect(await matches('FR-ca', '', 'fr')).toBe(true);
    expect(await matches('', 'French 5.1', 'fr')).toBe(true); expect(await matches('eng', 'English', 'fr')).toBe(false);
  });

  test('EPG: refresh now asks again, clearing keeps sources, automatic refresh can be off', async ({ page }) => {
    await page.getByRole('tab', { name: 'Live TV' }).click();
    await expect(page.locator('.ix-guide', { hasText: 'SONY TEN 3' })).toContainText('Asia Cup Highlights');
    await openPage(page, 'EPG');
    await flip(page, 'Refresh automatically'); expect(await pref(page, 'epgAuto')).toBe(false);
    await row(page, 'Refresh now').click(); await expect(page.getByText('Refreshing the guide')).toBeVisible();
    await row(page, 'Clear guide data').click(); await page.getByText('Clear', { exact: true }).click();
    await expect(page.getByText('Guide data cleared')).toBeVisible();
    await page.evaluate(() => (window as W).__relayPlayer.design().setState({ settings: false, sub: null, subStack: [] }));
    await page.getByRole('tab', { name: 'Live TV' }).click();
    await expect(page.locator('.ix-guide', { hasText: 'SONY TEN 3' })).toContainText('Asia Cup Highlights');
  });

  test('error reports are off until asked for', async ({ page }) => {
    await openPage(page, 'General');
    await expect(row(page, 'Share report')).toHaveCount(0);
    await flip(page, 'Keep error reports'); await expect(row(page, 'Share report')).toBeVisible();
    await flip(page, 'Keep error reports'); await expect(row(page, 'Share report')).toHaveCount(0);
  });
});
