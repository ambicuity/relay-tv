// The second video engine (Media3) in the real Android app: the picture itself is checked on screenshots.
// ANDROID_TESTS=1, an emulator with the debug app, and `adb reverse tcp:<port> tcp:<port>` for the sample provider.
import { test, expect, _android as android, type AndroidDevice, type Page } from '@playwright/test';
import { waitForBoot } from './helpers';

type W = any;
const PKG = process.env.RELAY_ANDROID_PKG || 'com.relaytv.mobile', TV = process.env.RELAY_FORCE_TV === '1';
const EPISODE = { live: false, title: 'Fixture Series', kind: 'episode', sid: 44, seriesId: 33, ext: 'mp4', sub: 'S4, E7' };
let device: AndroidDevice, page: Page;
const at = () => page.evaluate(() => (window as W).__relayPlayer.position() as number);
const engine = () => page.evaluate(() => { const v = (window as W).__relayPlayer.video(); return v ? (v.isRelayNative ? 'native' : 'system') : ''; });
const play = () => page.evaluate((p) => { const w = window as W; w.__relayPlayerPrefs.set({ autoSubtitles: false }); w.__relayPlayer.design().setState({ player: p, paused: false, vodPct: 0, streamErr: false }); }, EPISODE);
const close = () => page.evaluate(() => (window as W).__relayPlayer.design().setState({ player: null, land: false }));
const prefs = (p: object) => page.evaluate((v) => (window as W).__relayPlayerPrefs.set(v), p);
/** Average colour differences inside the picture: a real test picture is colourful, a black hole is not. */
async function colours(name: string) {
  const png = await device.screenshot({ path: test.info().outputPath(name + '.png') });
  return page.evaluate(async (b64) => {
    const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode();
    const box = (window as W).__relayPlayer.video().getBoundingClientRect(), k = img.width / innerWidth, c = document.createElement('canvas'); c.width = 24; c.height = 24;
    const g = c.getContext('2d')!; g.drawImage(img, box.x * k, box.y * k, box.width * k, box.height * k, 0, 0, 24, 24);
    const d = g.getImageData(0, 0, 24, 24).data, seen = new Set<string>(); for (let i = 0; i < d.length; i += 4) if (Math.max(d[i], d[i + 1], d[i + 2]) - Math.min(d[i], d[i + 1], d[i + 2]) > 80) seen.add([d[i] >> 6, d[i + 1] >> 6, d[i + 2] >> 6].join()); return seen.size;
  }, png.toString('base64'));
}

test.describe('Android video engine', () => {
  test.skip(process.env.ANDROID_TESTS !== '1', 'set ANDROID_TESTS=1 with an emulator running the debug APK');
  test.beforeAll(async ({}, info) => {
    const port = new URL(info.project.use.baseURL!).port;
    device = (await android.devices()).find((d) => (process.env.ANDROID_SERIAL ? d.serial() === process.env.ANDROID_SERIAL : /^emulator-/.test(d.serial())))!;
    await device.shell(`am force-stop ${PKG}`); await device.shell(`pm clear ${PKG}`); await device.shell(`am start -n ${PKG}/com.relaytv.mobile.MainActivity --ez relay.forceTv ${TV}`);
    page = await (await device.webView({ pkg: PKG })).page();
    if (TV) await page.waitForURL(/\/tv\//, { timeout: 30_000 });
    await waitForBoot(page).catch(() => {});
    await page.waitForFunction(() => !!(window as W).__relayOnboarding && !!(window as W).relayShell?.provider);
    await page.evaluate(async (base) => { const w = window as W; w.__relayOnboarding.complete('t'); w.__relayLibrary.saveProvider(await w.relayShell.provider.connect({ name: 'X', url: base + '/test-provider', user: 'test-user', pass: 'test-pass' })); }, `http://127.0.0.1:${port}`);
    await page.reload(); await page.waitForFunction(() => !!(window as W).__relayLive && !!(window as W).__relayPlayer?.design());
  });
  test.afterEach(async () => { await close(); await page.waitForTimeout(600); });
  test.afterAll(async () => { await device?.close(); });

  test('Media3 shows the picture, seeks, pauses, changes speed and resumes', async () => {
    await prefs({ engine: 'native' }); await play();
    await expect.poll(at, { timeout: 25_000 }).toBeGreaterThan(1);
    expect(await engine()).toBe('native');
    expect(await colours('upright')).toBeGreaterThan(4);
    await page.evaluate(() => (window as W).__relayPlayer.skip(1)); await page.evaluate(() => (window as W).__relayPlayer.skip(1));
    await expect.poll(at, { timeout: 15_000 }).toBeGreaterThan(20);
    await page.evaluate(() => (window as W).__relayPlayer.togglePlay()); await page.waitForTimeout(700);
    const still = await at(); await page.waitForTimeout(1200); expect(Math.abs((await at()) - still)).toBeLessThan(0.3);
    await page.evaluate(() => (window as W).__relayPlayer.togglePlay()); await page.evaluate(() => (window as W).__relayPlayer.setRate(2));
    await expect(async () => { const from = await at(); await page.waitForTimeout(5000); const moved = (await at()) - from; expect(moved).toBeGreaterThan(6.5); expect(moved).toBeLessThan(13); }).toPass({ timeout: 25_000 }); // the emulator's sound stalls at times, in the system player too
    await page.evaluate(() => (window as W).__relayPlayer.setRate(1));
    await page.evaluate(() => { (window as W).__relayPlayer.video().currentTime = 60; }); await expect.poll(at, { timeout: 15_000 }).toBeGreaterThan(61); // the app resumes from 30 s on
    const left = await at(); await close(); await page.waitForTimeout(800); expect(await page.evaluate(() => document.querySelectorAll('[data-relay-hole], [data-relay-under]').length)).toBe(0);
    await play(); await expect.poll(engine).toBe('native'); await expect.poll(at, { timeout: 15_000 }).toBeGreaterThan(left - 3);
  });

  test('downloaded subtitles are drawn over the native picture and brightness dims it', async () => {
    await prefs({ engine: 'native' }); await play(); await expect.poll(at, { timeout: 25_000 }).toBeGreaterThan(1);
    await page.evaluate(() => (window as W).__relayPlayer.addSubtitle({ label: 'x', vtt: 'WEBVTT\n\n00:00.000 --> 01:59.000\nHello from <i>Media3</i>' }));
    await expect(page.locator('.relay-native-cues')).toHaveText('Hello from Media3');
    await page.evaluate(() => (window as W).__relayPlayer.selectSubtitle(-1)); await expect(page.locator('.relay-native-cues')).toHaveText('');
    await prefs({ brightness: 0.5 }); await page.evaluate(() => (window as W).__relayPlayer.setBrightness(0.5));
    await expect.poll(() => page.evaluate(() => (window as W).__relayPlayer.video().firstChild.style.opacity)).toBe('0.5');
    await page.evaluate(() => (window as W).__relayPlayer.setBrightness(1));
  });

  test('full screen: the picture turns and fills the screen with the page', async () => {
    test.skip(TV, 'the TV is always full screen');
    await prefs({ engine: 'native' }); await play(); await expect.poll(at, { timeout: 25_000 }).toBeGreaterThan(1);
    await page.evaluate(() => (window as W).__relayPlayer.design().setState({ land: true })); await page.waitForTimeout(1200);
    expect(await engine()).toBe('native'); const before = await at(); await page.waitForTimeout(900); expect(await at()).toBeGreaterThan(before);
    expect(await colours('full')).toBeGreaterThan(4);
  });

  test('Automatic: a far jump the system player cannot make continues in Media3 from there', async () => {
    // The sample account allows one connection, so Chromium's second request is refused, as real panels do.
    await prefs({ engine: 'auto' }); await page.evaluate(() => { const w = window as W; w.__relayPlayer.forget?.(); });
    await play(); await expect.poll(at, { timeout: 25_000 }).toBeGreaterThan(1); expect(await engine()).toBe('system');
    await page.evaluate(() => { const v = (window as W).__relayPlayer.video(); v.currentTime = 90; });
    await expect.poll(engine, { timeout: 15_000 }).toBe('native'); await expect.poll(at, { timeout: 20_000 }).toBeGreaterThan(91);
    expect(await at()).toBeLessThan(110); expect(await page.evaluate(() => (window as W).__relayPlayer.design().state.streamErr)).toBeFalsy();
    expect(await colours('handed-over')).toBeGreaterThan(4);
  });

  test('the frame rate is measured and the screen modes are read', async () => {
    const modes = await page.evaluate(() => (window as W).Capacitor.registerPlugin('RelayVideo').displayModes());
    expect(modes.current.rate).toBeGreaterThan(20); expect(modes.modes.length).toBeGreaterThan(0);
    for (const e of ['native', 'system']) {
      await prefs({ engine: e, matchRate: true }); await play();
      await expect.poll(() => page.evaluate(() => (window as W).__relayFrameRate.state().fps), { timeout: 25_000 }).toBe(25);
      await close(); await page.waitForTimeout(900);
    }
    await prefs({ matchRate: false });
  });

  test('the small window shows the picture upright, also from the turned full screen', async () => {
    test.skip(TV, 'phones only');
    await prefs({ engine: 'native' }); await play(); await expect.poll(at, { timeout: 20_000 }).toBeGreaterThan(1);
    await page.evaluate(() => (window as W).__relayPlayer.design().setState({ land: true })); await page.waitForTimeout(1500);
    await device.shell('input keyevent KEYCODE_HOME');
    await expect.poll(() => page.evaluate(() => document.documentElement.classList.contains('relay-pip')), { timeout: 8000 }).toBe(true); await page.waitForTimeout(2000);
    await device.screenshot({ path: test.info().outputPath('pip.png') });
    const seen = await page.evaluate(() => { const v = (window as W).__relayPlayer.video(), r = v.getBoundingClientRect(), solid: string[] = []; let turned = false; for (let n = v; n; n = n.parentElement) { const c = getComputedStyle(n); if (!/^rgba\(.*, 0\)$/.test(c.backgroundColor)) solid.push(n.className); if (n !== v && c.transform !== 'none') turned = true; } return { solid, turned, fills: Math.abs(r.width - innerWidth) < 2 && Math.abs(r.height - innerHeight) < 2 }; });
    expect(seen).toEqual({ solid: [], turned: false, fills: true });
    const before = await at(); await page.waitForTimeout(1500); expect(await at()).toBeGreaterThan(before + 0.8);
    await device.shell(`am start -n ${PKG}/com.relaytv.mobile.MainActivity`); await expect.poll(() => page.evaluate(() => document.documentElement.classList.contains('relay-pip')), { timeout: 8000 }).toBe(false); await close();
  });

  test('a live channel plays in Media3', async ({}, info) => {
    const seen = await page.evaluate(async (base) => {
      const w = window as W, v = w.__relayNativeVideo.create(), log: string[] = []; v.isLive = true; ['playing', 'waiting', 'error', 'ended'].forEach((t) => v.addEventListener(t, () => log.push(t)));
      v.className = 'relay-video'; v.style.cssText = 'position:fixed;left:0;top:100px;width:320px;height:180px'; document.body.appendChild(v);
      v.src = base + '/test-m3u/stream/1.ts'; v.play();
      const until = async (fn: () => boolean, ms: number) => { const t = Date.now(); while (Date.now() - t < ms) { if (fn()) return true; await new Promise((r) => setTimeout(r, 100)); } return false; };
      const started = await until(() => v.currentTime > 2, 20_000), size = v.videoWidth; v.remove(); return { started, size, log };
    }, `http://127.0.0.1:${new URL(info.project.use.baseURL!).port}`);
    expect(seen.started).toBe(true); expect(seen.size).toBe(640); expect(seen.log).not.toContain('error');
  });
});
