// Opens the iPhone app with a stand-in for the native side of the ads and the purchase (shell/ios-ads.js; the
// real one is RelayAdsPlugin.swift and RelayPurchasePlugin.swift). `__calls` lists what the app asked for.
import { expect, type Page } from '@playwright/test';
import { screen } from './helpers';

export type W = any;
export const calls = (page: Page) => page.evaluate(() => (window as W).__calls as string[]);
export const room = (page: Page) => page.evaluate(() => Math.round(innerHeight - document.querySelector('[data-screen-label="iPhone"]')!.getBoundingClientRect().bottom));
export const state = (page: Page, s: object) => page.evaluate((v) => (window as W).__relayPlayer.design().setState(v), s);
export const row = (page: Page, label: string) => screen(page, 'Settings').locator('.ix-line', { hasText: label }).first();
export const openSettings = async (page: Page) => { await page.getByRole('button', { name: 'More', exact: true }).first().click(); await expect(screen(page, 'Settings')).toBeVisible(); };
/** Plays for `ms` by the page's clock, then closes the video. */
export const watchVideo = async (page: Page, ms: number) => {
  await state(page, { player: { live: false, title: 'Sample', kind: 'movie', sid: 3001, ext: 'mp4' } }); await expect(page.locator('.ixp')).toBeVisible(); // the app has noticed the start
  await page.evaluate((n) => { const real = Date.now.bind(Date), w = window as W; w.__shift = (w.__shift || 0) + n; if (!w.__now) { w.__now = real; Date.now = () => w.__now() + w.__shift; } }, ms);
  await state(page, { player: null }); await expect(page.locator('.ixp')).toHaveCount(0); await page.waitForTimeout(700);
};
export const saved = (over: object) => ({ launches: 5, firstAt: Date.now() - 10 * 864e5, fullAt: 0, freeUntil: 0, goodVideos: 0, ratedAt: 0, ratedVersion: '', ...over });

/** On the page that sells Relay Pro (shell/pro-page.js). */
export const paywall = (page: Page) => page.getByRole('dialog', { name: 'Relay Pro' });
export const buyButton = (page: Page) => paywall(page).getByRole('button', { name: 'Get Relay Pro for $0.99' });
export const open = async (page: Page, ads: object = saved({}), options: object = {}) => {
  await page.addInitScript(([record, opts]: W) => {
    const w = window as W, listeners: W = {}, calls: string[] = (w.__calls = []), log = (name: string, value: unknown = {}) => (arg?: W) => { calls.push(arg && arg.kind ? name + ':' + arg.kind : name); return Promise.resolve(value); };
    if (!localStorage.getItem('relay.ads.v1') && record) localStorage.setItem('relay.ads.v1', JSON.stringify(record));
    const on = (plugin: string) => (event: string, fn: W) => { listeners[plugin + '.' + event] = fn; };
    w.__fire = (event: string, value: W) => listeners[event](value);
    w.RelayTestPlugins = {
      RelayAds: { addListener: on('ads'), start: () => { calls.push('start'); return Promise.resolve({ canRequest: opts.consent !== false && !(opts.offline && !w.__online), hasChoices: true }); }, showBanner: (a: W) => { calls.push('banner' + (a.isDark ? ':dark' : '')); setTimeout(() => listeners['ads.banner']({ height: 84 }), 0); return Promise.resolve(); }, hideBanner: log('hide'), showFull: (a: W) => { calls.push('full:' + a.kind); if (opts.slow) return new Promise(() => {}); listeners['ads.shown']({}); return opts.leaves ? new Promise(() => {}) : Promise.resolve({ shown: true }); }, cancelFull: log('cancel'), showRewarded: log('rewarded', { earned: true }), showChoices: log('choices') },
      RelayPurchase: { addListener: on('shop'), status: () => { calls.push('status'); return w.__late ? new Promise((r) => { w.__answer = () => r({ owned: false }); }) : Promise.resolve({ owned: !!opts.owned }); }, price: () => { calls.push('price'); if (opts.latePrice) return new Promise((yes) => { w.__price = () => yes({ price: '$0.99' }); }); return Promise.resolve({ price: opts.noPrice && !w.__online ? '' : '$0.99' }); }, buy: () => { calls.push('buy'); if (opts.slowBuy) return new Promise((yes) => { w.__finish = yes; }); return opts.refuse ? Promise.reject(new Error('The App Store said no.')) : Promise.resolve({ owned: !opts.pending, isPending: !!opts.pending }); }, restore: log('restore', { owned: !!opts.restores }), askRating: log('rating'), setIcon: (a: W) => { calls.push('icon:' + a.name); return opts.refuseIcon ? Promise.reject(new Error('No icon today.')) : Promise.resolve(); } },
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
