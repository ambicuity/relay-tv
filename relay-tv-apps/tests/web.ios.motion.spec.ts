// Movement of the iPhone front end: pages, sheets, the featured picture and the tab bar's glass.
import { expect, test, type Page } from '@playwright/test';
import { collectErrors } from './helpers';
// @ts-ignore plain JS fixture
import { routeIosLibrary } from './fixtures/ios-library.mjs';

type W = any;
const tab = (page: Page, name: string) => page.getByRole('tab', { name });
const centre = async (page: Page, selector: string) => { const b = (await page.locator(selector).first().boundingBox())!; return b.x + b.width / 2; };
const underGlass = async (page: Page, name: string) => { const b = (await tab(page, name).boundingBox())!; await expect.poll(async () => Math.abs((await centre(page, '.ix-lens')) - b.x - b.width / 2)).toBeLessThan(1.5); };
/** Runs `act` in the page and records, on every frame, where the given elements are. */
const film = (page: Page, act: string, ms = 700) => page.evaluate(async ([code, time]) => {
  const x = (s: string) => { const e = document.querySelector(s); return e ? Math.round(e.getBoundingClientRect().left * 10) / 10 : null; }, y = (s: string) => { const e = document.querySelector(s); return e ? Math.round(e.getBoundingClientRect().top) : null; };
  const scroller = (window as W).__relayPlayer.design().sEl as HTMLElement, frames: W[] = [], start = performance.now();
  new Function(code as string)();
  await new Promise<void>((done) => { const step = () => { frames.push({ t: performance.now() - start, page: Math.round(scroller.getBoundingClientRect().left), ghost: x('.ix-ghost'), lens: x('.ix-lens'), up: !!document.querySelector('.ix-lens[data-up]'), sheet: y('[data-ios-sheet]'), body: x('[data-screen-label="Settings"] .ix-body'), hero: x('.ix-hero-track') }); if (performance.now() - start < (time as number)) requestAnimationFrame(step); else done(); }; requestAnimationFrame(step); });
  return frames;
}, [act, ms] as const);
const click = (selector: string) => `document.querySelector(${JSON.stringify(selector)}).click()`;
const tabClick = (i: number) => click(`[role=tab]:nth-child(${i + 1})`);
async function swipe(page: Page, from: [number, number], to: [number, number], check?: () => Promise<void>) {
  const client = await page.context().newCDPSession(page), at = (x: number, y: number) => [{ x, y }];
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(...from) });
  for (let i = 1; i <= 12; i++) { await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(from[0] + ((to[0] - from[0]) * i) / 12, from[1] + ((to[1] - from[1]) * i) / 12) }); await page.waitForTimeout(16); }
  if (check) await check();
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

test.setTimeout(45_000);
test.use({ actionTimeout: 8_000 });
test.describe('Relay TV iPhone movement', () => {
  let errors: ReturnType<typeof collectErrors>;
  test.beforeEach(async ({ page, context }) => {
    await routeIosLibrary(context);
    errors = collectErrors(page);
    await page.goto('/ios/index.html');
    await page.waitForFunction(() => !!(window as W).__relayOnboarding && !!(window as W).relayShell?.provider && !!(window as W).__relayIosAccounts);
    await page.evaluate(async () => { const w = window as W; w.__relayOnboarding.complete('t'); w.__relayLibrary.saveProvider(await w.relayShell.provider.connect({ name: 'Sansat', url: location.origin + '/ios-provider', user: 'test-user', pass: 'test-pass' })); });
    await page.goto('/ios/index.html');
    await expect(page.locator('.ix-hero')).toBeVisible({ timeout: 20_000 });
    await expect(page.locator('.ix-lens')).toBeVisible();
    await page.waitForTimeout(300);
  });
  test.afterEach(() => errors.assertClean());

  test('tabs slide sideways in their order, both ways, and leave no copy behind', async ({ page }) => {
    const there = await film(page, tabClick(2)), moving = there.filter((f: W) => f.ghost !== null);
    expect(moving.length).toBeGreaterThan(6);
    expect(moving[0].page).toBeGreaterThan(150); expect(moving.at(-1).ghost).toBeLessThan(-300);
    for (const f of moving) expect(Math.abs(f.page - f.ghost - 390)).toBeLessThan(3); // side by side, no gap
    expect(there.at(-1)).toMatchObject({ page: 0, ghost: null });
    await expect(page.locator('.ix-stitle').first()).toHaveText('Recently added');
    const back = (await film(page, tabClick(0))).filter((f: W) => f.ghost !== null);
    expect(back[0].page).toBeLessThan(-150); expect(back.at(-1).ghost).toBeGreaterThan(300);
  });

  test('a category comes in from the right over its tab and goes back the same way', async ({ page }) => {
    await tab(page, 'Movies').click(); await page.waitForTimeout(500);
    const open = (await film(page, click('.ix-cat'))).filter((f: W) => f.ghost !== null);
    expect(open[0].page).toBeGreaterThan(150); expect(open.at(-1).ghost).toBeGreaterThan(-115); // the page below moves less
    await expect(page.locator('[data-screen-label="Category"]')).toHaveCount(1);
    await swipe(page, [6, 500], [190, 505]);
    await expect(page.locator('[data-screen-label="Library"]')).toHaveCount(1);
  });

  test('settings pages push and pop inside their sheet; closing drops the sheet away', async ({ page }) => {
    await page.getByRole('button', { name: 'More', exact: true }).first().click();
    await expect(page.locator('[data-screen-label="Settings"]')).toBeVisible(); await page.waitForTimeout(450);
    const push = await film(page, `[...document.querySelectorAll('[data-screen-label="Settings"] .ix-set')].find((e) => /General/.test(e.textContent)).click()`);
    expect(push.filter((f: W) => f.ghost !== null && f.body > 5).length).toBeGreaterThan(0);
    expect(push.at(-1)).toMatchObject({ body: 0, ghost: null });
    const pop = await film(page, click('[data-screen-label="Settings"] .ix-back'));
    expect(pop.filter((f: W) => f.ghost !== null && f.body < -5).length).toBeGreaterThan(0);
    const close = await film(page, `document.querySelector('[data-screen-label="Settings"]').previousElementSibling.click()`);
    expect(Math.max(...close.map((f: W) => f.sheet ?? 0))).toBeGreaterThan(500);
    await expect(page.locator('[data-screen-label="Settings"]')).toHaveCount(0);
  });

  test('settings pages never show through each other, and the title moves with its page', async ({ page }) => {
    await page.getByRole('button', { name: 'More', exact: true }).first().click();
    await expect(page.locator('[data-screen-label="Settings"]')).toBeVisible(); await page.waitForTimeout(450);
    await page.addStyleTag({ content: '.ix-ghost, .ix-ghost * { pointer-events: auto !important; }' }); // so that elementFromPoint sees what is painted on top
    /** Half-way through: which page is painted on top where both are, and what the header shows. */
    const halfway = (act: string) => page.evaluate(async (code) => {
      new Function(code)(); await new Promise((r) => setTimeout(r, 0)); await new Promise(requestAnimationFrame);
      const sheet = document.querySelector('[data-screen-label="Settings"]')!, moving = sheet.getAnimations({ subtree: true }).filter((a) => a instanceof Animation && !('animationName' in a) && !('transitionProperty' in a));
      moving.forEach((a) => { a.pause(); a.currentTime = 90; });
      const body = sheet.querySelector('.ix-body[data-ix-moving]')!, ghost = sheet.querySelector('.ix-ghost')!, a = body.getBoundingClientRect(), b = ghost.getBoundingClientRect();
      const x = (Math.max(a.left, b.left, 0) + Math.min(a.right, b.right, 390)) / 2, top = document.elementFromPoint(x, 500)!, back = sheet.querySelector('.ix-fhead > .ix-back');
      const r = back && back.getBoundingClientRect(), out = { onTop: ghost.contains(top) ? 'old' : body.contains(top) ? 'new' : top.className, solid: getComputedStyle(body).backgroundColor, titles: [...sheet.querySelectorAll('.ix-ftitle')].map((t) => [t.textContent!.trim(), Number(getComputedStyle(t).opacity) < 1]), back: !r || sheet.querySelector('.ix-fhead')!.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)) };
      moving.forEach((m) => m.play()); return out;
    }, act);
    const push = await halfway(`[...document.querySelectorAll('[data-screen-label="Settings"] .ix-set')].find((e) => /General/.test(e.textContent)).click()`);
    expect(push).toEqual({ onTop: 'new', solid: 'rgb(242, 242, 247)', titles: [['General', true], ['Settings', true]], back: true });
    await expect(page.locator('.ix-ghost')).toHaveCount(0); await expect(page.locator('[data-screen-label="Settings"] .ix-ftitle')).toHaveCount(1);
    const pop = await halfway(click('[data-screen-label="Settings"] .ix-back'));
    expect(pop).toEqual({ onTop: 'old', solid: 'rgb(242, 242, 247)', titles: [['Settings', true], ['General', true]], back: true });
    await expect(page.locator('.ix-ghost')).toHaveCount(0); await expect(page.locator('[data-screen-label="Settings"] .ix-ftitle')).toHaveText('Settings');
  });

  test('the glass lifts, slides with a magnified copy, and rests under the chosen tab', async ({ page }) => {
    await underGlass(page, 'Home');
    const frames = await film(page, tabClick(3), 900), xs = frames.map((f: W) => f.lens);
    expect(new Set(xs).size).toBeGreaterThan(10); expect(frames.some((f: W) => f.up)).toBe(true);
    await underGlass(page, 'Movies'); await expect(page.locator('.ix-lens[data-up]')).toHaveCount(0);
    // the coloured copy sits exactly over the real tab
    const [real, copy] = [await tab(page, 'Movies').boundingBox(), await page.locator('.ix-lens .ix-tab').nth(3).boundingBox()];
    expect(Math.abs(real!.x - copy!.x)).toBeLessThan(1); expect(Math.abs(real!.y - copy!.y)).toBeLessThan(1);
  });

  test('the glass can be dragged; the nearest tab opens where it is let go', async ({ page }) => {
    const from = (await tab(page, 'Home').boundingBox())!, to = (await tab(page, 'Series').boundingBox())!, y = from.y + 25;
    await swipe(page, [from.x + 40, y], [to.x + 50, y], async () => { await page.waitForTimeout(250); expect(Math.abs((await centre(page, '.ix-lens')) - to.x - 50)).toBeLessThan(6); });
    await expect.poll(() => page.evaluate(() => (window as W).__relayPlayer.design().state.tab)).toBe('series');
    await underGlass(page, 'Series');
    await tab(page, 'Home').click(); await underGlass(page, 'Home'); // taps still work afterwards
  });

  test('Featured follows the finger and slides to the next title', async ({ page }) => {
    const name = () => page.evaluate(() => (window as W).__relayPlayer.design().state.hero || 0);
    await swipe(page, [330, 400], [90, 405], async () => { expect(await centre(page, '.ix-hero-track')).toBeLessThan(195 - 200); });
    await expect.poll(name).toBe(1);
    await expect.poll(() => centre(page, '.ix-hero-track')).toBe(195);
    await swipe(page, [60, 400], [90, 402]); await page.waitForTimeout(400);
    expect(await name()).toBe(1); expect(await centre(page, '.ix-hero-track')).toBe(195);
  });

  test('changing tabs quickly ends on the last one with everything in place', async ({ page }) => {
    for (const i of [1, 3, 0, 2]) { await page.evaluate(tabClick(i)); await page.waitForTimeout(70); }
    await page.waitForTimeout(800);
    await underGlass(page, 'Series');
    expect(await page.locator('.ix-ghost').count()).toBe(0);
    expect(await page.evaluate(() => Math.round((window as W).__relayPlayer.design().sEl.getBoundingClientRect().left))).toBe(0);
  });

  test('with Reduce Motion everything switches at once', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const frames = await film(page, tabClick(2), 300);
    expect(frames.every((f: W) => f.ghost === null && f.page === 0)).toBe(true);
    await underGlass(page, 'Series');
  });
});
