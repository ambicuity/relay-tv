// The page that sells Relay Pro on the iPhone (shell/pro-page.js): what it says, every answer the App
// Store can give, every iPhone size, and its movement.
import { expect, test } from '@playwright/test';
import { collectErrors } from './helpers';
import { type W, buyButton, calls, open, openSettings, paywall, room, row, saved, watchVideo } from './ios-ads-app';
// @ts-ignore plain JS fixture
import { routeIosLibrary } from './fixtures/ios-library.mjs';

const SIZES = { 'iPhone SE (1st)': [320, 568], 'iPhone SE': [375, 667], 'iPhone mini': [375, 812], iPhone: [393, 852], 'iPhone Pro Max': [440, 956], sideways: [844, 390] } as const;
const GONE = 'Congratulations, you’re Pro';

test.setTimeout(45_000);
test.use({ actionTimeout: 8_000 });
test.describe('iPhone Relay Pro page', () => {
  let errors: ReturnType<typeof collectErrors>;
  const show = async (page: any, options: object = {}) => { await open(page, saved({}), options); await openSettings(page); await row(page, 'Get Relay Pro').click(); await expect(paywall(page)).toBeVisible(); };
  test.beforeEach(async ({ page, context }) => { await routeIosLibrary(context); errors = collectErrors(page); });
  test.afterEach(() => expect(errors.errors.filter((e) => !/3001|404 \(Not Found\)|\((net::ERR_ABORTED|cancelled)\)$/.test(e))).toEqual([]));

  test.describe('answers', () => {
    test.use({ contextOptions: { reducedMotion: 'reduce' } });

    test('says what you get and the App Store’s price, and buys nothing by itself', async ({ page }) => {
      await show(page);
      for (const text of ['Pay once', 'No ads', 'Every theme', 'Every app icon', 'no subscription', 'iPhone and Mac']) await expect(paywall(page).getByText(text).first()).toBeVisible();
      await expect(buyButton(page)).toBeEnabled(); expect(await calls(page)).not.toContain('buy');
      await expect.poll(() => room(page), 'no real ad on this page').toBe(0);
      await paywall(page).getByRole('button', { name: 'Close' }).click(); await expect(paywall(page)).toHaveCount(0);
      await expect(row(page, 'Get Relay Pro')).toBeVisible(); await expect.poll(() => room(page)).toBe(84);
    });

    test('waits for the App Store, buys once, then thanks', async ({ page }) => {
      await show(page, { slowBuy: true }); await buyButton(page).click();
      const wait = paywall(page).getByRole('button', { name: 'Waiting for the App Store' }); await expect(wait).toBeDisabled(); await wait.click({ force: true });
      expect((await calls(page)).filter((x) => x === 'buy')).toHaveLength(1);
      await page.evaluate(() => (window as W).__finish({ owned: true }));
      await expect(paywall(page).getByText(GONE)).toBeVisible(); await expect(paywall(page).getByRole('button', { name: 'Restore purchase' })).toHaveCount(0);
      await paywall(page).getByRole('button', { name: 'Done' }).click(); await expect(paywall(page)).toHaveCount(0);
      await row(page, 'Relay Pro').click(); await expect(paywall(page).getByText(GONE)).toBeVisible(); // to look at again
    });

    test('a purchase Apple reports as cancelled goes back to the offer and says what to try', async ({ page }) => {
      await show(page, { slowBuy: true }); await buyButton(page).click(); await page.evaluate(() => (window as W).__finish({}));
      await expect(buyButton(page)).toBeEnabled(); await expect(paywall(page).getByRole('status')).toContainText('didn’t finish');
      await buyButton(page).click(); await expect(paywall(page).getByRole('status')).toHaveText(''); // a new try starts clean
      await page.evaluate(() => (window as W).__fire('shop.owned', { owned: true })); await expect(paywall(page).getByText(GONE)).toBeVisible(); // paid after all
    });

    test('a purchase the App Store never answers says what to do', async ({ page }) => {
      await show(page, { slowBuy: true }); await page.clock.install(); await buyButton(page).click(); await page.clock.fastForward(10_000); await expect(paywall(page).getByRole('status')).toHaveText('');
      await page.clock.fastForward(25_000); await expect(paywall(page).getByRole('status')).toContainText('close Relay TV completely');
      await paywall(page).getByRole('button', { name: 'Close' }).click(); await page.clock.runFor(1000); await row(page, 'Get Relay Pro').click(); await expect(paywall(page).getByRole('status')).toContainText('close Relay TV completely'); // still there when opened again
      await page.evaluate(() => (window as W).__finish({ owned: true })); await expect(paywall(page).getByText(GONE)).toBeVisible(); await expect(paywall(page).getByRole('status')).toHaveText('');
    });

    test('a refused purchase says why on the page and can be tried again', async ({ page }) => {
      await show(page, { refuse: true }); await buyButton(page).click();
      await expect(paywall(page).getByRole('status')).toHaveText('The App Store said no.'); await expect(buyButton(page)).toBeEnabled();
    });

    test('a purchase that needs approval waits, and finishes when it is approved', async ({ page }) => {
      await show(page, { pending: true }); await buyButton(page).click();
      await expect(paywall(page).getByRole('status')).toContainText('approv');
      await page.evaluate(() => (window as W).__fire('shop.owned', { owned: true })); await expect(paywall(page).getByText(GONE)).toBeVisible();
      await page.evaluate(() => (window as W).__fire('shop.owned', { owned: false })); await expect(buyButton(page)).toBeVisible(); // refunded
    });

    test('a purchase that finishes after the page was closed is still reported', async ({ page }) => {
      await show(page, { slowBuy: true }); await buyButton(page).click(); await paywall(page).getByRole('button', { name: 'Close' }).click();
      await page.evaluate(() => (window as W).__finish({ owned: true })); await expect(page.getByText('Relay Pro is active. Thank you!')).toBeVisible();
    });

    test('without a price nothing can be bought until the App Store answers', async ({ page }) => {
      await show(page, { noPrice: true }); await expect(paywall(page).getByRole('status')).toContainText('App Store');
      await page.evaluate(() => { (window as W).__online = true; }); await paywall(page).getByRole('button', { name: 'Try again' }).click();
      await expect(buyButton(page)).toBeEnabled(); expect(await calls(page)).not.toContain('buy');
    });

    test('a price that comes very late is shown before anything can be bought', async ({ page }) => {
      await page.addInitScript(() => { const real = window.setTimeout; window.setTimeout = ((f: any, ms: number, ...a: any[]) => real(f, ms === 12_000 ? 200 : ms, ...a)) as any; });
      await show(page, { latePrice: true }); await expect(paywall(page).getByRole('button', { name: 'Try again' })).toBeEnabled();
      await page.evaluate(() => (window as W).__price()); await expect(buyButton(page)).toBeEnabled(); await expect(paywall(page).getByRole('status')).toHaveText('');
    });

    test('a page opened again during a purchase still waits for it and says how it ended', async ({ page }) => {
      await show(page, { slowBuy: true }); await buyButton(page).click(); await paywall(page).getByRole('button', { name: 'Close' }).click(); await expect(paywall(page)).toHaveCount(0);
      await row(page, 'Get Relay Pro').click(); await expect(paywall(page).getByRole('button', { name: 'Waiting for the App Store' })).toBeDisabled();
      await page.evaluate(() => (window as W).__finish({ isPending: true })); await expect(paywall(page).getByRole('status')).toContainText('approv'); await expect(buyButton(page)).toBeEnabled();
    });

    test('a refund for someone who already owned it at the start brings the offer back with its price', async ({ page }) => {
      await open(page, saved({}), { owned: true }); await openSettings(page); await row(page, 'Relay Pro').click(); await expect(paywall(page).getByText(GONE)).toBeVisible();
      await page.evaluate(() => (window as W).__fire('shop.owned', { owned: false })); await expect(buyButton(page)).toBeEnabled();
    });

    test('an old answer does not undo an approval', async ({ page }) => {
      await show(page); await page.evaluate(() => { const w = window as W; w.__late = true; w.__fire('app.appStateChange', { isActive: false }); w.__fire('app.appStateChange', { isActive: true }); w.__fire('shop.owned', { owned: true }); w.__answer(); });
      await page.waitForTimeout(300); await expect(paywall(page).getByText(GONE)).toBeVisible();
    });

    test('no full-screen ad while a payment is under way', async ({ page }) => {
      await show(page, { slowBuy: true }); await buyButton(page).click(); await paywall(page).getByRole('button', { name: 'Close' }).click(); await expect(paywall(page)).toHaveCount(0);
      await page.evaluate(() => { const w = window as W, s = w.__relayPlayer.design(); s.setState({ settings: false }); }); await watchVideo(page, 600e3); expect(await calls(page)).not.toContain('full:break');
    });

    test('restoring says when there is nothing, and finishes when there is', async ({ page }) => {
      await show(page); await paywall(page).getByRole('button', { name: 'Restore purchase' }).click(); await expect(paywall(page).getByRole('status')).toContainText('No earlier purchase');
    });
    test('restoring an earlier purchase removes the ads', async ({ page }) => {
      await show(page, { restores: true }); await paywall(page).getByRole('button', { name: 'Restore purchase' }).click(); await expect(paywall(page).getByText(GONE)).toBeVisible();
    });

    test('fits every iPhone, light and dark', async ({ page }) => {
      await show(page);
      for (const [name, [width, height]] of Object.entries(SIZES)) {
        await page.setViewportSize({ width, height });
        for (const night of [false, true]) {
          await page.evaluate((on) => document.documentElement.classList.toggle('ix-night', on), night);
          for (const label of ['Get Relay Pro for $0.99', 'Restore purchase', 'Close']) {
            const box = (await paywall(page).getByRole('button', { name: label }).boundingBox())!;
            expect(box.y, `${name}: ${label}`).toBeGreaterThanOrEqual(0); expect(box.y + box.height, `${name}: ${label}`).toBeLessThanOrEqual(height); expect(box.height, `${name}: ${label}`).toBeGreaterThanOrEqual(40);
          }
          expect(await paywall(page).evaluate((el) => [...el.querySelectorAll('.ixb-body, .ixb-foot')].every((x) => x.scrollWidth <= x.clientWidth)), name).toBe(true);
          expect(await page.evaluate(() => { const p = document.querySelector('.ixb-phone')!.getBoundingClientRect(), b = document.querySelector('.ixb-body')!, r = b.getBoundingClientRect(); return getComputedStyle(b).maskImage === 'none' || (p.left >= r.left && p.right <= r.right); }), `${name}: the little phone is not cut off`).toBe(true);
          await page.screenshot({ path: test.info().outputPath(`${name}-${night ? 'dark' : 'light'}.png`) });
        }
        if (width < height) { await paywall(page).locator('li').last().scrollIntoViewIfNeeded(); await expect(paywall(page).locator('li').last()).toBeInViewport({ ratio: 1 }); }
      }
    });

    test('with Reduce Motion everything changes at once', async ({ page }) => {
      await show(page); await buyButton(page).click(); await expect(paywall(page).getByText(GONE)).toBeVisible();
      expect(await paywall(page).evaluate((el) => el.getAnimations({ subtree: true }).filter((a) => a.playState === 'running').length)).toBe(0);
    });
  });

  test('the ad drops off the little phone, the screen settles into its place and the tick is drawn', async ({ page }) => {
    await show(page); await page.waitForTimeout(1200);
    const at = (cls: string) => page.evaluate((c) => { const r = document.querySelector(c)!.getBoundingClientRect(), s = document.querySelector('.ixb-screen')!.getBoundingClientRect(); return { top: r.top - s.bottom, bottom: r.bottom - s.bottom }; }, cls);
    const before = await at('.ixb-app'); expect((await at('.ixb-ad')).top).toBeLessThan(-20); // the ad is there
    await buyButton(page).click(); await expect(paywall(page)).toHaveAttribute('data-phase', 'done');
    const names = await paywall(page).evaluate((el) => el.getAnimations({ subtree: true }).map((a: any) => a.animationName).filter(Boolean)); for (const n of ['ixbDrop', 'ixbSettle', 'ixbTick']) expect(names).toContain(n);
    for (const ms of [250, 350, 500]) { await page.waitForTimeout(ms); await page.screenshot({ path: test.info().outputPath(`buy-${ms}.png`) }); }
    await page.waitForTimeout(900); expect((await at('.ixb-app')).bottom).toBeGreaterThan(before.bottom + 20); expect((await at('.ixb-ad')).top).toBeGreaterThanOrEqual(0);
    await expect(paywall(page).getByRole('heading', { name: GONE })).toBeFocused(); await page.screenshot({ path: test.info().outputPath('done.png') });
    await paywall(page).getByRole('button', { name: 'Done' }).click(); await expect(paywall(page)).toHaveCount(0);
  });

  test('sideways the old words fade in their own half', async ({ page }) => {
    await show(page); await page.setViewportSize({ width: 844, height: 390 });
    const left = await page.evaluate(async () => { (document.querySelector('.ixb-buy') as HTMLElement).click(); for (let i = 0; i < 20; i++) { const old = document.querySelector('.ixb-old'); if (old) return old.getBoundingClientRect().left; await new Promise((r) => requestAnimationFrame(r)); } return -1; });
    expect(left).toBeGreaterThanOrEqual(422);
  });

  test('pulling the page down closes it', async ({ page }) => {
    await show(page); await page.waitForTimeout(600);
    await page.evaluate(() => { const el = document.querySelector('.ixb-phone')!, t = (y: number) => [new Touch({ identifier: 1, target: el, clientX: 200, clientY: y })], fire = (n: string, y: number) => el.dispatchEvent(new TouchEvent(n, { bubbles: true, cancelable: true, touches: n === 'touchend' ? [] : t(y), changedTouches: t(y) })); fire('touchstart', 120); fire('touchmove', 300); fire('touchend', 300); });
    await expect(paywall(page)).toHaveCount(0);
  });
});
