// The page's side of the native video engine (shell/native-video.js) on both phone layouts, with a stand-in
// for the native player: what shows, what is hidden, and that the player treats it like a <video>.
import { expect, test, type Page } from '@playwright/test';

type W = any;
const EPISODE = { live: false, title: 'Fixture Series', kind: 'episode', sid: 44, seriesId: 33, ext: 'mp4', sub: 'S4, E7' };
const calls = (page: Page, name: string) => page.evaluate((n) => (window as W).__calls.filter((c: W) => c[0] === n).map((c: W) => c[1]), name);
const at = (page: Page) => page.evaluate(() => (window as W).__relayPlayer.position() as number);

/** Swaps the engine chooser for one whose plugin is a small clock instead of a real player. */
const fakeEngine = (page: Page) => page.evaluate(() => {
  const w = window as W; let emit: W = () => {}, id = 0, pos = 0, on = false; w.__calls = [];
  const plugin: W = new Proxy({ addListener: (_: string, fn: W) => { emit = (type: string, e = {}) => fn({ id, type, ...e }); } } as W, { get: (t, name: string) => t[name] || ((o: W) => { w.__calls.push([name, o]); if (name === 'open' && w.__refuse) return Promise.reject(new Error('no')); acts[name]?.(o); return Promise.resolve(); }) });
  const acts: W = {
    open: (o: W) => { id = o.id; pos = o.position; if (w.__fail) { setTimeout(() => emit('failed', { message: 'X' }), 50); return; } setTimeout(() => { emit('size', { width: 640, height: 360 }); emit('tracks', { audio: [{ id: '1', label: 'English', selected: true }, { id: '2', label: 'Deutsch', selected: false }], text: [{ id: '5', label: 'English', language: 'en' }] }); emit('ready', { position: pos, duration: 120 }); emit('playing'); on = true; }, 60); },
    play: () => { if (id && pos) on = true; }, pause: () => { on = false; }, seek: (o: W) => { pos = o.position; setTimeout(() => emit('seeked', { position: pos }), 120); }, close: () => { on = false; id = 0; },
  };
  setInterval(() => { if (on) { pos += 0.25; emit('time', { position: pos, duration: 120, buffered: pos + 20 }); } }, 250);
  const bind = (n: string) => w[n].bind(w), fake: W = { document, performance, Event, HTMLElement, DOMMatrix, console, innerWidth, RelayNativeCues: w.RelayNativeCues, __relayPlayerPrefs: w.__relayPlayerPrefs, Capacitor: { isNativePlatform: () => true, isPluginAvailable: () => true, getPlatform: () => 'ios', registerPlugin: () => plugin } };
  ['setTimeout', 'clearTimeout', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'fetch'].forEach((n) => { fake[n] = bind(n); });
  w.__relayNativeVideo = w.RelayNativeVideo.install(fake); w.__emit = (t: string, e: W) => emit(t, e);
});

for (const [name, url] of [['iPhone', '/ios/index.html'], ['Android', '/mobile/index.html']]) test.describe(`native engine — ${name} layout`, () => {
  test.beforeEach(async ({ page }) => {
    // Tests share one server, whose account allows a single stream: another page may still hold it (HTTP 406).
    await page.request.get('/test-provider/stats?connections=20');
    await page.goto(url); await page.waitForFunction(() => !!(window as W).__relayOnboarding && !!(window as W).relayShell?.provider && !!(window as W).__relayLibrary);
    await page.evaluate(async () => { const w = window as W; w.__relayOnboarding.complete('t'); w.__relayLibrary.saveProvider(await w.relayShell.provider.connect({ name: 'X', url: location.origin + '/test-provider', user: 'test-user', pass: 'test-pass' })); });
    await page.reload(); await page.waitForFunction(() => !!(window as W).__relayLive && !!(window as W).__relayPlayer?.design()); await fakeEngine(page);
  });
  const play = async (page: Page, engine: string) => { await page.evaluate((e) => (window as W).__relayPlayerPrefs.set({ engine: e, autoSubtitles: false }), engine); await page.evaluate((p) => (window as W).__relayPlayer.design().setState({ player: p, paused: false, vodPct: 0 }), EPISODE); };

  test('the page opens a hole for the picture, keeps the player’s own parts, and closes it again', async ({ page }) => {
    await play(page, 'native'); await expect.poll(() => at(page)).toBeGreaterThan(0.6);
    const seen = () => page.evaluate(() => {
      const w = window as W, v = w.__relayPlayer.video() as HTMLElement, r = v.getBoundingClientRect(), solid: string[] = [];
      for (let n: Element | null = v; n; n = n.parentElement) { const c = getComputedStyle(n).backgroundColor; if (!/^rgba\(.*, 0\)$/.test(c)) solid.push(n.className + c); }
      const player = document.querySelector('[data-screen-label="Player"]')!, own = [...player.querySelectorAll('*')].filter((e) => !e.children.length && (e.textContent || '').trim() === 'Fixture Series').map((e) => getComputedStyle(e).visibility);
      const behind = [...document.querySelectorAll('[data-screen-label="Home"]')].map((e) => getComputedStyle(e).visibility);
      return { solid, own, behind, width: r.width };
    });
    await page.waitForTimeout(500);
    const upright = await seen(); expect(upright.solid).toEqual([]); expect(upright.own).toContain('visible'); expect(upright.behind).not.toContain('visible');
    const placed = (await calls(page, 'place')).at(-1); expect(placed.turn).toBe(0); expect(Math.round(placed.width)).toBe(Math.round(upright.width)); expect(placed.fit).toBe('contain');
    await page.evaluate(() => (window as W).__relayPlayer.design().setState({ land: true }));
    await expect.poll(async () => Math.abs((await calls(page, 'place')).at(-1).turn)).toBe(90); await page.waitForTimeout(400);
    const full = (await calls(page, 'place')).at(-1), size = page.viewportSize()!; expect([Math.round(full.width), Math.round(full.height)]).toEqual([size.height, size.width]); expect([Math.round(full.x), Math.round(full.y)]).toEqual([Math.round(size.width / 2), Math.round(size.height / 2)]);
    expect((await seen()).solid).toEqual([]);
    // Everything solid under the picture must be hidden, or it would show instead of the picture.
    const covering = () => page.evaluate(() => { const v = (window as W).__relayPlayer.video() as HTMLElement, r = v.getBoundingClientRect(); return [...document.body.querySelectorAll('*')].filter((e) => { const c = getComputedStyle(e), b = e.getBoundingClientRect(); return !e.contains(v) && !!(e.compareDocumentPosition(v) & 4) && c.visibility === 'visible' && !/^rgba\(.*, 0\)$/.test(c.backgroundColor) && b.width > r.width * 0.9 && b.height > r.height * 0.9; }).map((e) => (e as HTMLElement).dataset.screenLabel || e.className); });
    await expect.poll(covering).toEqual([]);
    await page.evaluate(() => (window as W).__relayPlayer.design().setState({ player: null, land: false })); await expect(page.locator('[data-relay-hole], [data-relay-under]')).toHaveCount(0); expect((await calls(page, 'close')).length).toBeGreaterThan(0);
  });

  test('pausing, jumping, speed, sound and tracks reach the engine and read back', async ({ page }) => {
    await play(page, 'native'); await expect.poll(() => at(page)).toBeGreaterThan(0.6);
    const P = (fn: string, ...a: unknown[]) => page.evaluate(([f, args]) => (window as W).__relayPlayer[f as string](...(args as unknown[])), [fn, a] as const);
    await page.evaluate(() => { (window as W).__relayPlayer.video().currentTime = 60; }); expect(await at(page)).toBeGreaterThanOrEqual(60); await expect.poll(() => at(page)).toBeGreaterThan(60.5);
    await P('togglePlay'); await expect.poll(async () => (await calls(page, 'pause')).length).toBeGreaterThan(0); const still = await at(page); await page.waitForTimeout(600); expect(await at(page)).toBeCloseTo(still, 1);
    await P('togglePlay'); await P('setRate', 1.5); expect((await calls(page, 'setRate')).at(-1).rate).toBe(1.5);
    await page.evaluate(() => { const w = window as W; w.__relayPlayer.design().setState({ muted: true }); }); await expect.poll(async () => (await calls(page, 'setVolume')).at(-1)?.volume).toBe(0);
    await page.evaluate(() => { const v = (window as W).__relayPlayer.video(); v.audioTracks[1].enabled = true; v.textTracks[0].mode = 'showing'; });
    expect((await calls(page, 'selectAudio')).at(-1).track).toBe('2'); expect((await calls(page, 'selectText')).at(-1).track).toBe('5');
    expect(await page.evaluate(() => (window as W).__relayPlayer.video().audioTracks.map((t: W) => t.enabled))).toEqual([false, true]);
    await page.evaluate(() => { (window as W).__relayPlayer.video().textTracks[0].mode = 'showing'; (window as W).__emit('cue', { text: 'Tom &amp; <i>Ann</i>' }); }); await expect(page.locator('.relay-native-cues, .ixp-cues').filter({ hasText: /^Tom & Ann$/ })).toBeVisible(); // the iPhone screen draws captions itself
    await page.evaluate(() => (window as W).__emit('paused', { position: 70 })); await expect.poll(() => page.evaluate(() => (window as W).__relayPlayer.design().state.paused)).toBe(true);
  });

  test('Automatic changes engine once; when both fail the viewer is told, and Try Again works', async ({ page }) => {
    await play(page, 'auto'); await expect.poll(() => at(page), { timeout: 15_000 }).toBeGreaterThan(0.5); expect(await calls(page, 'open')).toEqual([]);
    const fail = () => page.evaluate(() => (window as W).__relayPlayer.video().dispatchEvent(new Event('error'))), error = () => page.evaluate(() => (window as W).__relayPlayer.design().state.streamErr);
    await page.evaluate(() => { (window as W).__fail = true; }); await fail(); // Try Again starts with the system player, which cannot open this one either
    await expect.poll(error).toBeTruthy(); expect((await calls(page, 'open')).length).toBe(1);
    await page.evaluate(() => { const w = window as W; w.__fail = false; w.__relayPlayer.retry(); }); await expect.poll(error).toBeFalsy(); await expect.poll(() => at(page), { timeout: 15_000 }).toBeGreaterThan(0.2); expect((await calls(page, 'open')).length).toBe(1); await fail(); await expect.poll(async () => (await calls(page, 'open')).length).toBe(2);
  });

  test('sound and speed chosen before are told to a new player; a refused address is an error, not a spinner', async ({ page }) => {
    await page.evaluate(() => (window as W).__relayPlayer.design().setState({ muted: true })); await play(page, 'native');
    await expect.poll(async () => (await calls(page, 'open')).length).toBe(1);
    const order = await page.evaluate(() => (window as W).__calls.map((c: W) => c[0])); expect(order.lastIndexOf('setVolume')).toBeGreaterThan(order.indexOf('open')); expect((await calls(page, 'setVolume')).at(-1).volume).toBe(0);
    await page.evaluate(() => { const w = window as W; w.__relayPlayer.design().setState({ player: null }); }); await page.waitForTimeout(400);
    await page.evaluate(() => { (window as W).__refuse = true; }); await play(page, 'native');
    await expect.poll(() => page.evaluate(() => (window as W).__relayPlayer.design().state.streamErr)).toBeTruthy();
  });

  test('a film cut off in the middle goes on from there; filling up while paused ends the spinner', async ({ page }) => {
    await play(page, 'native'); await expect.poll(() => at(page)).toBeGreaterThan(0.6);
    await page.evaluate(() => { (window as W).__relayPlayer.video().currentTime = 30; }); await expect.poll(() => at(page)).toBeGreaterThan(30.4);
    await page.evaluate(() => (window as W).__emit('ended', {}));
    expect(await page.evaluate(() => { const s = (window as W).__relayPlayer.design().state; return [s.paused, s.streamErr]; })).toEqual([false, false]);
    await expect.poll(async () => (await calls(page, 'open')).at(-1).position, { timeout: 5000 }).toBeGreaterThan(30); await expect.poll(() => at(page)).toBeGreaterThan(31);
    await page.evaluate(() => (window as W).__relayPlayer.togglePlay()); await expect.poll(async () => (await calls(page, 'pause')).length, 'the engine is paused before it runs dry').toBeGreaterThan(0);
    await page.evaluate(() => (window as W).__emit('waiting', {})); expect(await page.evaluate(() => (window as W).__relayPlayer.isBuffering?.() ?? true)).toBe(true);
    const ready = await page.evaluate(() => new Promise((done) => { (window as W).__relayPlayer.video().addEventListener('canplay', () => done(true), { once: true }); (window as W).__emit('canplay', {}); setTimeout(() => done(false), 1000); })); expect(ready).toBe(true);
  });
});
