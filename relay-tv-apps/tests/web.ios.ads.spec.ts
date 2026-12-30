// Ads, the purchase that removes them, and the rating question on the iPhone, with a stand-in for the native
// side (shell/ios-ads.js; the real one is RelayAdsPlugin.swift and RelayPurchasePlugin.swift).
import { expect, test, type Page } from '@playwright/test';
import { collectErrors, screen } from './helpers';
// @ts-ignore plain JS fixture
import { routeIosLibrary } from './fixtures/ios-library.mjs';

type W = any;
const calls = (page: Page) => page.evaluate(() => (window as W).__calls as string[]);
const room = (page: Page) => page.evaluate(() => Math.round(innerHeight - document.querySelector('[data-screen-label="iPhone"]')!.getBoundingClientRect().bottom));
const state = (page: Page, s: object) => page.evaluate((v) => (window as W).__relayPlayer.design().setState(v), s);
const row = (page: Page, label: string) => screen(page, 'Settings').locator('.ix-line', { hasText: label }).first();
const openSettings = async (page: Page) => { await page.getByRole('button', { name: 'More', exact: true }).first().click(); await expect(screen(page, 'Settings')).toBeVisible(); };
/** Plays for `ms` by the page's clock, then closes the video. */
const watchVideo = async (page: Page, ms: number) => {
  await state(page, { player: { live: false, title: 'Sample', kind: 'movie', sid: 3001, ext: 'mp4' } });
  await page.evaluate((n) => { const real = Date.now.bind(Date), w = window as W; w.__shift = (w.__shift || 0) + n; if (!w.__now) { w.__now = real; Date.now = () => w.__now() + w.__shift; } }, ms);
  await state(page, { player: null }); await page.waitForTimeout(700);
};
const saved = (over: object) => ({ launches: 5, firstAt: Date.now() - 10 * 864e5, fullAt: 0, freeUntil: 0, goodVideos: 0, ratedAt: 0, ratedVersion: '', ...over });

test.setTimeout(45_000);
test.use({ actionTimeout: 8_000, contextOptions: { reducedMotion: 'reduce' } });
test.describe('iPhone ads', () => {
  let errors: ReturnType<typeof collectErrors>;
  const open = async (page: Page, ads: object = saved({}), options: object = {}) => {
    await page.addInitScript(([record, opts]: W) => {
      const w = window as W, listeners: W = {}, calls: string[] = (w.__calls = []), log = (name: string, value: unknown = {}) => (arg?: W) => { calls.push(arg && arg.kind ? name + ':' + arg.kind : name); return Promise.resolve(value); };
      if (!localStorage.getItem('relay.ads.v1') && record) localStorage.setItem('relay.ads.v1', JSON.stringify(record));
      const on = (plugin: string) => (event: string, fn: W) => { listeners[plugin + '.' + event] = fn; };
      w.__fire = (event: string, value: W) => listeners[event](value);
      w.RelayTestPlugins = {
        RelayAds: { addListener: on('ads'), start: () => { calls.push('start'); return Promise.resolve({ canRequest: opts.consent !== false && !(opts.offline && !w.__online), hasChoices: true }); }, showBanner: (a: W) => { calls.push('banner' + (a.isDark ? ':dark' : '')); setTimeout(() => listeners['ads.banner']({ height: 84 }), 0); return Promise.resolve(); }, hideBanner: log('hide'), showFull: (a: W) => { calls.push('full:' + a.kind); if (opts.slow) return new Promise(() => {}); listeners['ads.shown']({}); return opts.leaves ? new Promise(() => {}) : Promise.resolve({ shown: true }); }, cancelFull: log('cancel'), showRewarded: log('rewarded', { earned: true }), showChoices: log('choices') },
        RelayPurchase: { addListener: on('shop'), status: () => { calls.push('status'); return w.__late ? new Promise((r) => { w.__answer = () => r({ owned: false }); }) : Promise.resolve({ owned: !!opts.owned }); }, price: log('price', { price: '$0.99' }), buy: () => { calls.push('buy'); return opts.refuse ? Promise.reject(new Error('The App Store said no.')) : Promise.resolve({ owned: !opts.pending, isPending: !!opts.pending }); }, restore: log('restore', { owned: false }), askRating: log('rating') },
        App: { addListener: on('app') },
      };
    }, [ads, options] as const);
    await page.addInitScript(() => {
      // Only what shell/ios-ads.js asks for, and only while that file runs: everything else stays a browser.
      const fake = { isNativePlatform: () => true, isPluginAvailable: (n: string) => n in (window as W).RelayTestPlugins, registerPlugin: (n: string) => (window as W).RelayTestPlugins[n] };
      let real: W; Object.defineProperty(window, 'Capacitor', { configurable: true, get: () => (/ios-ads\.js/.test((document.currentScript as HTMLScriptElement)?.src || '') ? fake : real), set: (v) => { real = v; } });
    });
    await page.goto('/ios/index.html');
    await page.waitForFunction(() => !!(window as W).__relayOnboarding && !!(window as W).relayShell?.provider && !!(window as W).__relayIosAccounts);
    expect(await calls(page)).not.toContain('start'); // nothing is asked over the first-run screen
    await page.evaluate(async () => { const w = window as W; w.__relayOnboarding.complete('t'); w.__relayLibrary.saveProvider(await w.relayShell.provider.connect({ name: 'Sansat', url: location.origin + '/ios-provider', user: 'test-user', pass: 'test-pass' })); });
    await page.evaluate(() => sessionStorage.removeItem('relay.ads.session')); // iOS starts without it
    await page.goto('/ios/index.html');
    await expect(page.locator('.ix-tabs')).toBeVisible({ timeout: 20_000 }); await expect.poll(() => page.evaluate(() => !!(window as W).__relayLive)).toBe(true);
  };
  test.beforeEach(async ({ page, context }) => { await routeIosLibrary(context); errors = collectErrors(page); });
  test.afterEach(() => expect(errors.errors.filter((e) => !/3001|404 \(Not Found\)/.test(e))).toEqual([]));

  test('the banner has its own place on every screen and covers nothing', async ({ page }) => {
    await open(page);
    await expect.poll(() => room(page)).toBe(84);
    for (const name of ['Live TV', 'Series', 'Movies', 'Home']) {
      await page.getByRole('tab', { name }).click(); expect(await room(page), name).toBe(84);
      const tabs = (await page.locator('.ix-tabs').boundingBox())!; expect(844 - 84 - tabs.y - tabs.height, 'the ad stays clear of the tabs').toBeGreaterThanOrEqual(12);
    }
    await openSettings(page); const sheet = (await screen(page, 'Settings').boundingBox())!; expect(sheet.y + sheet.height).toBeLessThanOrEqual(760.5);
    await row(page, 'General').click(); await row(page, 'Update playlists').click();
    const choice = (await page.getByRole('option').last().boundingBox())!; expect(choice.y + choice.height).toBeLessThanOrEqual(760.5);
    await page.screenshot({ path: test.info().outputPath('banner.png') });
  });

  test('no banner over a video in full screen, while typing, or over the profiles', async ({ page }) => {
    await open(page); await expect.poll(() => room(page)).toBe(84);
    await state(page, { player: { live: false, title: 'Sample', kind: 'movie', sid: 3001, ext: 'mp4' } }); await page.waitForTimeout(300); expect(await room(page)).toBe(84); // upright: below the picture
    await state(page, { land: true }); await expect.poll(() => room(page)).toBe(0);
    await state(page, { land: false, player: null }); await expect.poll(() => room(page)).toBe(84);
    await page.getByLabel('Search', { exact: true }).focus(); await expect.poll(() => room(page)).toBe(0);
    await page.getByLabel('Search', { exact: true }).blur(); await expect.poll(() => room(page)).toBe(84);
    await page.evaluate(() => { const d = document.createElement('div'); d.className = 'rpf-root'; document.body.append(d); }); await expect.poll(() => room(page)).toBe(0);
  });

  test('a full-screen ad follows a watched video, not a short look, and not twice in a row', async ({ page }) => {
    await open(page, saved({ fullAt: Date.now() - 10 * 60e3 })); await expect.poll(() => calls(page)).toContain('start');
    await expect.poll(async () => (await calls(page)).filter((x) => x.startsWith('full'))).toEqual(['full:open']); // a fresh start, from the third on
    const breaks = async () => (await calls(page)).filter((x) => x === 'full:break').length;
    await watchVideo(page, 20e3); expect(await breaks()).toBe(0);
    await watchVideo(page, 300e3); expect(await breaks()).toBe(1);
    await watchVideo(page, 90e3); expect(await breaks()).toBe(1);
  });

  test('coming back after a while may open with an ad; a quick switch does not, nor during a video', async ({ page }) => {
    await open(page, saved({ fullAt: Date.now() })); await expect.poll(() => calls(page)).toContain('start');
    const away = (ms: number) => page.evaluate((n) => { const w = window as W, real = w.__now || Date.now.bind(Date); w.__now = real; w.__fire('app.appStateChange', { isActive: false }); w.__shift = (w.__shift || 0) + n; Date.now = () => real() + w.__shift; w.__fire('app.appStateChange', { isActive: true }); }, ms);
    const opened = async () => (await calls(page)).filter((x) => x === 'full:open').length;
    await away(60e3); expect(await opened()).toBe(0);
    await state(page, { player: { live: false, title: 'Sample', kind: 'movie', sid: 3001, ext: 'mp4' } }); await away(600e3); expect(await opened()).toBe(0);
    await state(page, { player: null }); await page.waitForTimeout(700); await away(600e3); expect(await opened()).toBe(1);
  });

  test('leaving the app during an ad does not bring another one at the next start', async ({ page }) => {
    await open(page, saved({}), { leaves: true }); await expect.poll(() => calls(page)).toContain('full:open');
    await page.evaluate(() => sessionStorage.removeItem('relay.ads.session')); await page.reload(); await expect.poll(() => calls(page)).toContain('start'); await page.waitForTimeout(900);
    expect(await calls(page)).not.toContain('full:open');
  });

  test('an opening ad that loads slowly is dropped once someone taps or plays', async ({ page }) => {
    await open(page, saved({}), { slow: true }); await expect.poll(() => calls(page)).toContain('full:open'); expect(await calls(page)).not.toContain('cancel');
    await page.getByRole('tab', { name: 'Movies' }).click(); await expect.poll(() => calls(page)).toContain('cancel');
  });

  test('a reload within one start counts no new start, shows no opening ad and clears a banner left behind', async ({ page }) => {
    await open(page); await expect.poll(() => calls(page)).toContain('full:open');
    const launches = () => page.evaluate(() => JSON.parse(localStorage.getItem('relay.ads.v1')!).launches), before = await launches();
    await page.evaluate(() => { const s = JSON.parse(localStorage.getItem('relay.ads.v1')!); localStorage.setItem('relay.ads.v1', JSON.stringify({ ...s, fullAt: 0 })); });
    await page.reload(); await expect.poll(() => room(page)).toBe(84); expect(await launches()).toBe(before);
    const after = await calls(page); expect(after).not.toContain('full:open'); expect(after).toContain('hide'); expect(after.indexOf('hide')).toBeLessThan(after.indexOf('banner'));
  });

  test('ads that could not start offline start later, without asking all the time', async ({ page }) => {
    await open(page, saved({}), { offline: true }); await expect.poll(() => calls(page)).toContain('start'); await page.waitForTimeout(1500);
    expect((await calls(page)).filter((x) => x === 'start')).toHaveLength(1);
    await page.evaluate(() => { (window as W).__online = true; const real = Date.now.bind(Date); Date.now = () => real() + 61e3; }); await expect.poll(() => room(page)).toBe(84);
  });

  test('a late answer from before a purchase does not take it back', async ({ page }) => {
    await open(page); await openSettings(page);
    await page.evaluate(() => { const w = window as W; w.__late = true; w.__fire('app.appStateChange', { isActive: false }); w.__fire('app.appStateChange', { isActive: true }); });
    await row(page, 'Remove ads').click(); await expect(row(page, 'Ads removed')).toBeVisible();
    await page.evaluate(() => (window as W).__answer()); await page.waitForTimeout(300); await expect(row(page, 'Ads removed')).toBeVisible();
  });

  test('buying removes every ad at once and stays after a restart', async ({ page }) => {
    await open(page); await expect.poll(() => room(page)).toBe(84);
    await openSettings(page); await expect(row(page, 'Remove ads')).toContainText('$0.99');
    await row(page, 'Remove ads').click();
    await expect.poll(() => room(page)).toBe(0); await expect(row(page, 'Ads removed')).toBeVisible(); await expect(row(page, 'One hour without ads')).toHaveCount(0);
    expect(await page.evaluate(() => localStorage.getItem('relay.adfree.v1'))).toBe('1');
    await watchVideo(page, 600e3); expect((await calls(page)).filter((x) => x === 'full:break')).toEqual([]);
  });

  test('a refused purchase says why; a pending one waits; restoring reports what it found', async ({ page }) => {
    await open(page, saved({}), { refuse: true }); await openSettings(page);
    await row(page, 'Remove ads').click(); await expect(page.getByText('The App Store said no.')).toBeVisible(); await page.getByText('OK', { exact: true }).click();
    await row(page, 'Restore purchase').click(); await expect(page.getByText('No earlier purchase found')).toBeVisible();
    expect(await room(page)).toBe(84);
  });

  test('someone who paid never sees Google’s questions or an ad', async ({ page }) => {
    await open(page, saved({}), { owned: true }); await page.waitForTimeout(1500);
    // The App Store answers on the first start, before anything of Google's is loaded.
    expect((await calls(page)).filter((x) => !/status|hide/.test(x))).toEqual([]); expect(await room(page)).toBe(0);
  });

  test('without consent there are no ads; the choice can be changed in Settings', async ({ page }) => {
    await open(page, saved({}), { consent: false }); await expect.poll(() => calls(page)).toContain('start'); await page.waitForTimeout(900);
    expect(await room(page)).toBe(0); await openSettings(page); await row(page, 'Ad privacy choices').click(); expect(await calls(page)).toContain('choices');
  });

  test('a short video gives one hour without ads', async ({ page }) => {
    await open(page); await expect.poll(() => room(page)).toBe(84); await openSettings(page);
    await row(page, 'One hour without ads').click(); await expect.poll(() => room(page)).toBe(0);
    await expect(screen(page, 'Settings').getByText('No ads for another 60 minutes.')).toBeVisible();
    await page.evaluate(() => { const real = Date.now.bind(Date); Date.now = () => real() + 61 * 60e3; }); await expect.poll(() => room(page)).toBe(84);
  });

  test('a children’s profile has no ads and nothing to buy', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('relay.profiles.v1', JSON.stringify({ profiles: [{ id: 'p1', name: 'Kid', avatar: 0, kids: true, createdAt: 1 }], active: 'p1', ask: false })));
    await open(page); await page.waitForTimeout(1200);
    expect((await calls(page)).filter((x) => /start|banner|full/.test(x))).toEqual([]);
    await openSettings(page); await expect(row(page, 'General')).toBeVisible(); await expect(row(page, 'Remove ads')).toHaveCount(0);
  });

  test('the rating question follows good videos instead of an ad, once; the row opens the review page', async ({ page }) => {
    await open(page, saved({ goodVideos: 2 }));
    await watchVideo(page, 600e3); expect((await calls(page)).filter((x) => /rating|break/.test(x))).toEqual(['rating']);
    await watchVideo(page, 600e3); expect((await calls(page)).filter((x) => x === 'rating').length).toBe(1);
    await page.evaluate(() => { (window as W).__opened = []; window.open = ((u: string) => { (window as W).__opened.push(u); return null; }) as W; });
    await openSettings(page); await row(page, 'Rate the app').click();
    expect(await page.evaluate(() => (window as W).__opened)).toEqual(['https://apps.apple.com/app/id6853765876?action=write-review']);
  });
});
