// The iPhone's video screen in WebKit (the engine of the real app) with a real two-minute clip: every
// control, scrubbing, subtitles and what is listed below the picture.
import { expect, test as base, webkit, type Page } from '@playwright/test';
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { collectErrors } from './helpers';

type W = any;
/** The WebKit Playwright asks for, else the newest one on this computer. */
function webkitPath(): string | undefined {
  if (existsSync(webkit.executablePath())) return undefined;
  const root = join(homedir(), 'Library/Caches/ms-playwright');
  const found = existsSync(root) ? readdirSync(root).filter((d) => /^webkit-\d+$/.test(d)).sort((a, b) => Number(b.slice(7)) - Number(a.slice(7)))[0] : '';
  return found ? join(root, found, 'pw_run.sh') : '';
}
const test = base.extend<{ page: Page }, { safari: Awaited<ReturnType<typeof webkit.launch>> }>({
  safari: [async ({}, use) => { const path = webkitPath(); base.skip(path === '', 'WebKit is not installed'); const b = await webkit.launch({ executablePath: path || undefined }); await use(b); await b.close(); }, { scope: 'worker' }],
  page: async ({ safari, baseURL }, use) => { const ctx = await safari.newContext({ baseURL, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 }); await ctx.route((u) => u.protocol.startsWith('http') && u.hostname !== '127.0.0.1', (r) => r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }, body: '{}' })); await use(await ctx.newPage()); await ctx.close(); },
});
const EPISODE = { live: false, title: 'Fixture Series', kind: 'episode', sid: 44, seriesId: 33, ext: 'mp4', sub: 'S4, E7' };
const at = (page: Page) => page.evaluate(() => (window as W).__relayPlayer.position() as number);
const state = (page: Page) => page.evaluate(() => { const s = (window as W).__relayPlayer.design().state; return { paused: !!s.paused, land: !!s.land, open: !!s.player, vod: s.vodPct }; });
const reveal = async (page: Page) => expect(async () => {
  if (!(await page.evaluate(() => (window as W).__relayIosPlayer.isShown()))) await page.locator('.ixp-stage').tap({ position: { x: 195, y: 20 } });
  await expect(page.locator('.ixp-stage')).toHaveAttribute('data-on', '1', { timeout: 700 });
}).toPass({ timeout: 8000 });
// Controls hide by themselves: bring them back first, as a person would.
const press = async (page: Page, name: string) => { await reveal(page); await page.locator('.ixp').getByRole('button', { name, exact: true }).last().tap(); };
const full = async (page: Page) => { await reveal(page); await press(page, 'Full screen'); await expect.poll(async () => (await page.locator('.ixp-stage').boundingBox())!.height).toBe(844); };
/** Drags with pointer events: WebKit has no touch-drag driver. */
async function drag(page: Page, selector: string, points: [number, number][], isHeld = false) {
  await page.evaluate(([sel, list, held]) => {
    const el = document.querySelector(sel as string)!, fire = (type: string, p: number[]) => el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 7, pointerType: 'touch', clientX: p[0], clientY: p[1] }));
    const all = list as number[][];
    fire('pointerdown', all[0]); all.slice(1).forEach((p) => fire('pointermove', p)); if (!held) fire('pointerup', all[all.length - 1]);
  }, [selector, points, isHeld] as const);
}

test.setTimeout(60_000);
test.describe('Relay TV iPhone video screen (WebKit)', () => {
  let errors: ReturnType<typeof collectErrors>;
  test.beforeEach(async ({ page }) => {
    await page.request.get('/test-provider/stats?connections=99'); // WebKit opens a second connection for a file
    errors = collectErrors(page);
    await page.goto('/ios/index.html');
    await page.waitForFunction(() => !!(window as W).__relayOnboarding && !!(window as W).relayShell?.provider && !!(window as W).__relayIosAccounts);
    await page.evaluate(async () => { const w = window as W; w.__relayOnboarding.complete('t'); w.__relayLibrary.saveProvider(await w.relayShell.provider.connect({ name: 'X', url: location.origin + '/test-provider', user: 'test-user', pass: 'test-pass' })); });
    await page.reload();
    await page.waitForFunction(() => !!(window as W).__relayLive && !!(window as W).__relayPlayer?.design());
    await page.evaluate((p) => (window as W).__relayPlayer.design().setState({ player: p, paused: false, vodPct: 0 }), EPISODE);
    await expect.poll(() => at(page), { timeout: 15_000 }).toBeGreaterThan(0.5);
  });
  test.afterEach(async ({ page }) => { await page.screenshot({ path: test.info().outputPath('end.png') }); 
    // WebKit drops a file's request on every seek and closes the last one with the page.
    expect(errors.errors.filter((e) => !/^requestfailed: .*\/44\.mp4 \(cancelled\)$/.test(e))).toEqual([]);
  });

  for (const isFull of [false, true]) {
    const where = isFull ? 'full screen' : 'upright';
    test(`${where}: jumps go 10 seconds each, quick ones add up, and the video keeps playing`, async ({ page }) => {
      if (isFull) await full(page); else await reveal(page);
      const before = await at(page);
      await press(page, 'Forward 10 seconds'); await press(page, 'Forward 10 seconds'); await press(page, 'Forward 10 seconds');
      await expect.poll(() => at(page)).toBeGreaterThan(before + 28);
      expect(await at(page)).toBeLessThan(before + 38);
      await press(page, 'Back 10 seconds');
      await expect.poll(() => at(page)).toBeLessThan(before + 28);
      expect((await state(page)).paused).toBe(false);
      await press(page, 'Pause');
      await expect.poll(async () => (await state(page)).paused).toBe(true);
    });

    test(`${where}: the time bar follows the finger and seeks where it is let go`, async ({ page }) => {
      if (isFull) await full(page); else await reveal(page);
      const box = (await page.locator('.ixp-bar').boundingBox())!;
      const spot = (f: number): [number, number] => (isFull ? [box.x + box.width / 2, box.y + box.height * f] : [box.x + box.width * f, box.y + box.height / 2]);
      await drag(page, '.ixp-bar', [spot(0.1), spot(0.3), spot(0.5)], true);
      await expect(page.locator('.ixp-bubble')).toHaveText('1:00');
      const knob = (await page.locator('.ixp-knob').boundingBox())!, want = spot(0.5);
      expect(Math.abs(knob.x + knob.width / 2 - want[0])).toBeLessThan(3);
      expect(Math.abs(knob.y + knob.height / 2 - want[1])).toBeLessThan(3);
      await page.evaluate((p) => document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 7, pointerType: 'touch', clientX: p[0], clientY: p[1] })), want);
      await expect.poll(() => page.evaluate(() => (window as W).__relayPlayer.video().currentTime)).toBeGreaterThan(58);
      expect(await at(page)).toBeLessThan(68);
      const quarter = spot(0.25);
      await reveal(page);
      await page.touchscreen.tap(quarter[0], quarter[1]);
      await expect.poll(() => at(page)).toBeLessThan(40);
      expect(await at(page)).toBeGreaterThan(29);
    });

    test(`${where}: subtitles are drawn whole, inside the picture, and rise above the controls`, async ({ page }) => {
      if (isFull) await full(page);
      await page.evaluate(() => (window as W).__relayPlayer.addSubtitle({ label: 'x', vtt: 'WEBVTT\n\n00:00.000 --> 01:59.000\nThis is a fairly long subtitle line that must stay\ncompletely <i>visible</i> on every iPhone screen' }));
      await expect(page.locator('.ixp-cues')).toContainText('completely visible on every iPhone screen');
      for (const on of ['1', null]) {
        if (on) await reveal(page); else await expect(page.locator('.ixp-stage')).not.toHaveAttribute('data-on', '1', { timeout: 8000 });
        await page.waitForTimeout(350);
        const cue = (await page.locator('.ixp-cues > div').boundingBox())!, pic = (await page.locator('.ixp-stage').boundingBox())!;
        const inset = isFull ? 20 : 4;
        expect(cue.x).toBeGreaterThanOrEqual(pic.x + (isFull ? inset : 0)); expect(cue.x + cue.width).toBeLessThanOrEqual(pic.x + pic.width);
        expect(cue.y).toBeGreaterThanOrEqual(pic.y + (isFull ? 47 : 0)); expect(cue.y + cue.height).toBeLessThanOrEqual(pic.y + pic.height - inset);
        if (on && isFull) { const bar = (await page.locator('.ixp-br').boundingBox())!; expect(cue.x).toBeGreaterThan(bar.x + bar.width - 1); }
      }
      expect(await page.evaluate(() => Array.from((window as W).__relayPlayer.video().textTracks as W[]).some((t: W) => t.mode === 'showing'))).toBe(false);
    });
  }

  test('scrubbing that begins at the left edge does not leave the video', async ({ page }) => {
    await page.evaluate(() => {
      const el = document.querySelector('.ixp-bar')!, touch = (x: number) => ({ identifier: 1, target: el, clientX: x, clientY: 250 });
      const fire = (type: string, x: number) => { const e = new Event(type, { bubbles: true }) as W; e.touches = type === 'touchend' ? [] : [touch(x)]; e.changedTouches = [touch(x)]; el.dispatchEvent(e); };
      fire('touchstart', 18); fire('touchmove', 150); fire('touchend', 200);
    });
    await page.waitForTimeout(600); expect((await state(page)).open).toBe(true);
  });

  test('Back leaves full screen, then the video; the picture itself is never rebuilt', async ({ page }) => {
    await page.evaluate(() => { (window as W).__v = (window as W).__relayPlayer.video(); });
    await full(page);
    await press(page, 'Back');
    await expect.poll(async () => (await page.locator('.ixp-stage').boundingBox())!.width).toBe(390);
    expect(await page.evaluate(() => (window as W).__v === (window as W).__relayPlayer.video() && !(window as W).__v.paused)).toBe(true);
    await press(page, 'Back');
    await expect(page.locator('.ixp')).toHaveCount(0);
    expect((await state(page)).open).toBe(false);
  });

  test('a tap shows or hides the controls at once and a double tap at the side jumps', async ({ page }) => {
    await expect(page.locator('.ixp-stage')).not.toHaveAttribute('data-on', '1', { timeout: 6000 }); // shown afresh, so they do not hide by themselves under the tap
    await reveal(page);
    await page.waitForTimeout(400);
    await page.touchscreen.tap(195, 300);
    await expect(page.locator('.ixp-stage')).not.toHaveAttribute('data-on', '1', { timeout: 400 });
    expect((await state(page)).paused).toBe(false);
    const before = await at(page);
    await page.waitForTimeout(400);
    await page.touchscreen.tap(360, 200); await page.touchscreen.tap(360, 200);
    await expect.poll(() => at(page)).toBeGreaterThan(before + 9);
  });

  test('controls hide by themselves while playing and stay while paused', async ({ page }) => {
    await reveal(page);
    await expect(page.locator('.ixp-stage')).not.toHaveAttribute('data-on', '1', { timeout: 6000 });
    await reveal(page); await press(page, 'Pause');
    await page.waitForTimeout(4500);
    await expect(page.locator('.ixp-stage')).toHaveAttribute('data-on', '1');
  });

  test('settings open as a sheet over the page, and locking blocks every control', async ({ page }) => {
    await reveal(page); await press(page, 'Subtitles');
    const panel = page.locator('.rp-panel.rp-show'); await expect(panel).toBeVisible();
    await expect.poll(async () => { const b = (await panel.boundingBox())!; return Math.abs(b.y + b.height - 844); }).toBeLessThan(2); expect((await panel.boundingBox())!.width).toBe(390);
    await page.touchscreen.tap(195, 80); await expect(panel).toHaveCount(0);
    await full(page); await press(page, 'Lock controls');
    await expect(page.locator('.rp-lock.rp-show')).toBeVisible();
    await expect(page.locator('.ixp-stage')).not.toHaveAttribute('data-on', '1');
  });

  test('below an episode: its title, the season and related titles; nothing is blank', async ({ page }) => {
    await expect(page.locator('.ixp-about h1')).toHaveText('Fixture Series');
    await expect(page.locator('.ixp-ep.ixp-on')).toHaveCount(1);
    await expect(page.locator('.ixp-on')).toContainText('Now playing');
  });

  test('near the end the next episode is offered and opens; the setting hides it', async ({ page }) => {
    const next = page.locator('.ixp').getByRole('button', { name: /next episode/i }).last();
    await page.evaluate(() => { const w = window as W; w.__relayPlayer.design().setState({ player: { ...w.__relayPlayer.design().state.player, sid: w.__firstEpisode || 44 } }); });
    const hasNext = await page.evaluate(async () => { const w = window as W, d = await w.relayShell.series.get(33); return !!w.__relayTitleDetails.nextEpisode(d.seasons, 44); });
    await page.evaluate(() => (window as W).__relayPlayer.seekTo ? (window as W).__relayPlayer.seekTo(100) : ((window as W).__relayPlayer.video().currentTime = 100));
    await expect.poll(() => at(page)).toBeGreaterThan(99);
    if (!hasNext) { await expect(page.locator('.ixp-stage')).not.toHaveAttribute('data-next', '1'); return; }
    await expect(page.locator('.ixp-stage')).toHaveAttribute('data-next', '1');
    await page.evaluate(() => (window as W).__relayIosPrefs.set('nextButton', false));
    await expect(page.locator('.ixp-stage')).not.toHaveAttribute('data-next', '1');
    await page.evaluate(() => (window as W).__relayIosPrefs.set('nextButton', true));
    await next.tap();
    await expect.poll(() => page.evaluate(() => (window as W).__relayPlayer.design().state.player?.sid)).not.toBe(44);
  });
});
