// Android system integration of the Relay TV app (shell/native-media.js + RelayMediaPlugin /
// MediaPlaybackService / MainActivity, shell/mobile-downloads.js with shell/network-policy.js and
// shell/download-quota.js): picture-in-picture, background audio, Wi-Fi only downloads, the per-profile
// download limit and voice search, on an emulator with the debug APK.
//
// Playback uses the real offline path: a generated clip is pushed into the app's download folder and
// listed as a finished download of the fixture provider's movie, so the player streams it from the
// app's loopback server (the fixture provider serves no media bytes).
// Needs: ANDROID_TESTS=1, an emulator with the debug APK, ffmpeg on the Mac, and the Playwright web
// server (fixture provider) reachable from the emulator at 10.0.2.2:<RELAY_PW_PORT>.
import { test, expect, _android as android, type AndroidDevice, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { waitForBoot } from './helpers';

const ENABLED = process.env.ANDROID_TESTS === '1';
const PKG = process.env.RELAY_ANDROID_PKG || 'com.relaytv.mobile';
const ACTIVITY = `${PKG}/com.relaytv.mobile.MainActivity`;
const PORT = Number(process.env.RELAY_PW_PORT || 4173);
const PROVIDER = process.env.RELAY_TEST_PROVIDER_URL || `http://10.0.2.2:${PORT}/test-provider`;
const STORAGE_COMMIT_MS = 6_000;
const GB = 1073741824;
const CLIP = path.join(tmpdir(), 'relay-native-clip-v1.mp4');
const DEVICE_DIR = `/storage/emulated/0/Android/data/${PKG}/files/Movies/Relay TV`;
const DEVICE_CLIP = `${DEVICE_DIR}/Native Fixture Clip.mp4`;
const MOVIE_SID = 22; // the fixture provider's "Fixture Movie"
const DOWNLOADS_KEY = 'relay.mobile.downloads.v1';

function makeClip() {
  if (existsSync(CLIP)) return;
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=25', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100',
    '-t', '180', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'veryfast', '-c:a', 'aac', '-movflags', '+faststart', CLIP]);
}
const hasFfmpeg = () => { try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; } };

const mobileRoot = `window.__relayDesign.findRoot((c) => typeof c.settingsGroups === 'function' && typeof c.state.tab === 'string')`;

test.describe('Relay TV Android — system integration (PiP, background audio, network, quota, voice search)', () => {
  test.skip(!ENABLED, 'set ANDROID_TESTS=1 with an emulator running the debug APK');
  test.skip(ENABLED && !hasFfmpeg(), 'ffmpeg is needed to make the playback clip');
  let device: AndroidDevice;
  let page: Page;
  const sh = async (cmd: string) => (await device.shell(cmd)).toString();
  // The emulator's Wi-Fi does not always rejoin its virtual access point by itself after `svc wifi enable`.
  const wifiOn = async () => { await sh('svc wifi enable'); await sh('cmd wifi connect-network AndroidWifi open').catch(() => ''); };
  const pinned = async () => /mWindowingMode=pinned/.test(await sh('dumpsys activity activities'));

  async function launch(extra = '') {
    await sh(`am force-stop ${PKG}`);
    await sh(`am start -n ${ACTIVITY} ${extra}`);
    page = await (await device.webView({ pkg: PKG })).page();
    await waitForBoot(page);
  }
  async function connectFixture() {
    if (await page.evaluate(() => (window as any).__relayLive?.playlist?.name === 'Native Fixture')) return;
    await page.evaluate(async (url) => { await (window as any).relayShell.provider.connect({ name: 'Native Fixture', url, user: 'test-user', pass: 'test-pass' }); }, PROVIDER);
    await page.evaluate(() => location.reload());
    await page.waitForFunction(() => (window as any).__relayLive?.playlist?.name === 'Native Fixture', null, { timeout: 30_000 });
    await waitForBoot(page);
  }
  /** Seeds the downloads list (no network: nothing here starts a download) and reloads. */
  async function seedDownloads(items: object[], extra: Record<string, string> = {}) {
    await page.evaluate(([key, list, more]) => {
      localStorage.setItem(key as string, JSON.stringify({ folder: null, items: list }));
      for (const [k, v] of Object.entries(more as Record<string, string>)) localStorage.setItem(k, v);
      location.reload();
    }, [DOWNLOADS_KEY, items, extra] as const);
    await page.waitForFunction(() => !!(window as any).__relayLive && !!(window as any).__relayMobileDownloads, null, { timeout: 30_000 });
    await waitForBoot(page);
  }
  /** Plays the pushed clip through the real player (offline download path). */
  async function playClip() {
    await device.push(readFileSync(CLIP), DEVICE_CLIP);
    await seedDownloads([{ id: `movie:${MOVIE_SID}`, kind: 'movie', sid: MOVIE_SID, ext: 'mp4', title: 'Fixture Movie', state: 'done', location: `file:${DEVICE_CLIP}`, size: 1, received: 1, profile: 'p1' }]);
    await page.waitForFunction((sid) => !!(window as any).__relayOfflineUrl({ kind: 'movie', sid }), MOVIE_SID, { timeout: 15_000 });
    await page.evaluate(`${mobileRoot}.setState({ player: { live: false, kind: 'movie', sid: ${MOVIE_SID}, ext: 'mp4', title: 'Fixture Movie', sub: 'Downloaded' }, paused: false, vodPct: 0, streamErr: false })`);
    await expect.poll(() => position(), { timeout: 20_000 }).toBeGreaterThan(1);
  }
  const position = () => page.evaluate(() => (document.querySelector('video.relay-video') as HTMLVideoElement | null)?.currentTime ?? -1);
  const videoPaused = () => page.evaluate(() => (document.querySelector('video.relay-video') as HTMLVideoElement | null)?.paused ?? null);

  test.beforeAll(() => makeClip());
  test.beforeEach(async () => {
    const devices = await android.devices();
    const wanted = process.env.ANDROID_SERIAL;
    let chosen = wanted ? devices.find((d) => d.serial() === wanted) : undefined;
    if (!chosen) for (const d of devices.filter((x) => /^emulator-\d+$/.test(x.serial()))) { if ((await d.shell(`pm list packages ${PKG}`)).toString().includes(PKG)) { chosen = d; break; } }
    if (!chosen) throw new Error(`no emulator has ${PKG} installed`);
    device = chosen;
    for (const d of devices) if (d !== device) await d.close().catch(() => {});
    device.setDefaultTimeout(30_000);
    await launch();
    await connectFixture();
  });
  test.afterEach(async () => {
    await sh(`appops set ${PKG} PICTURE_IN_PICTURE allow`).catch(() => {});
    await wifiOn().catch(() => {});
    await sh(`am start -n ${ACTIVITY}`).catch(() => {});
    await page?.evaluate((key) => {
      const r = (window as any).__relayDesign?.findRoot((c: any) => c.state && 'player' in c.state);
      r?.setState({ player: null });
      (window as any).__relayNativeMedia?.setBackgroundAudio(false);
      localStorage.setItem(key, JSON.stringify({ folder: null, items: [] }));
      localStorage.removeItem('relay.mobile.downloads.quota.v1');
      localStorage.removeItem('relay.mobile.network.v1');
    }, DOWNLOADS_KEY).catch(() => {});
    await page?.waitForTimeout(STORAGE_COMMIT_MS).catch(() => {});
    await sh(`rm -f '${DEVICE_CLIP}'`).catch(() => {});
    await device?.close().catch(() => {});
  });

  // Leave the app as the main Android suite expects it: no connected playlist (the design's demo catalog).
  test.afterAll(async () => {
    const devices = await android.devices();
    const d = devices.find((x) => x.serial() === device?.serial());
    if (!d) return;
    await d.shell(`am start -n ${ACTIVITY}`);
    const p = await (await d.webView({ pkg: PKG })).page();
    await p.evaluate(async () => { await (window as any).relayShell?.provider?.forget(); localStorage.removeItem('relay.library.v1'); });
    await p.waitForTimeout(STORAGE_COMMIT_MS);
    await d.close().catch(() => {});
  });

  test('Home while a video plays enters 16:9 picture-in-picture; only the video shows; it keeps playing', async ({}, info) => {
    expect(await page.evaluate(() => (window as any).__relayNativeMedia?.available)).toBe(true);
    await playClip();
    await sh('input keyevent KEYCODE_HOME');
    await expect.poll(pinned, { timeout: 10_000 }).toBe(true);
    await expect.poll(() => page.evaluate(() => document.documentElement.classList.contains('relay-pip'))).toBe(true);
    // The PiP window is 16:9 (the page is resized once the window settles).
    await expect.poll(() => page.evaluate(() => innerWidth / innerHeight), { timeout: 10_000 }).toBeCloseTo(16 / 9, 1);
    const before = await position();
    await expect.poll(() => position(), { timeout: 10_000 }).toBeGreaterThan(before + 1);
    await info.attach('pip.png', { body: await device.screenshot(), contentType: 'image/png' });
    // Back to full screen: the overlay class goes away.
    await sh(`am start -n ${ACTIVITY}`);
    await expect.poll(pinned, { timeout: 10_000 }).toBe(false);
    await expect.poll(() => page.evaluate(() => document.documentElement.classList.contains('relay-pip'))).toBe(false);
  });

  test('the player PiP button (video.requestPictureInPicture) uses system PiP', async () => {
    await playClip();
    expect(await page.evaluate(() => document.pictureInPictureEnabled)).toBe(false);
    await page.evaluate(() => (document.querySelector('video.relay-video') as HTMLVideoElement).requestPictureInPicture());
    await expect.poll(pinned, { timeout: 10_000 }).toBe(true);
  });

  test('without PiP, leaving the app pauses playback by default', async () => {
    await sh(`appops set ${PKG} PICTURE_IN_PICTURE ignore`);
    await playClip();
    await sh('input keyevent KEYCODE_HOME');
    await expect.poll(videoPaused, { timeout: 10_000 }).toBe(true);
    expect(await page.evaluate(`${mobileRoot}.state.paused`)).toBe(true);
    expect(await pinned()).toBe(false);
  });

  test('“Keep playing audio in the background”: plays on with a media notification whose buttons work', async () => {
    await sh(`appops set ${PKG} PICTURE_IN_PICTURE ignore`);
    // The Settings row exists and is off by default.
    const row = await page.evaluate(`${mobileRoot}.settingsGroups().flatMap((g) => g.rows || []).find((r) => r.label === 'Keep playing audio in the background')?.value`);
    expect(row).toBe('Off');
    await page.evaluate(`${mobileRoot}.settingsGroups().flatMap((g) => g.rows || []).find((r) => r.label === 'Keep playing audio in the background').click()`);
    expect(await page.evaluate(() => (window as any).__relayNativeMedia.backgroundAudio())).toBe(true);
    await playClip();
    await sh('input keyevent KEYCODE_HOME');
    await expect.poll(async () => /MediaPlaybackService[\s\S]*?isForeground=true/.test(await sh(`dumpsys activity services ${PKG}`)), { timeout: 10_000 }).toBe(true);
    const before = await position();
    await expect.poll(() => position(), { timeout: 10_000 }).toBeGreaterThan(before + 2);
    await expect.poll(async () => /package=com\.relaytv\.mobile[\s\S]*?state=PlaybackState \{state=PLAYING/.test(await sh('dumpsys media_session')), { timeout: 10_000 }).toBe(true);
    // The notification's / headset's pause and play reach the player.
    await sh('cmd media_session dispatch pause');
    await expect.poll(videoPaused, { timeout: 10_000 }).toBe(true);
    await sh('cmd media_session dispatch play');
    await expect.poll(videoPaused, { timeout: 10_000 }).toBe(false);
    // Back in the app: the service and its notification go away.
    await sh(`am start -n ${ACTIVITY}`);
    await expect.poll(async () => /MediaPlaybackService/.test(await sh(`dumpsys activity services ${PKG}`)), { timeout: 10_000 }).toBe(false);
  });

  test('Wi-Fi only (default): on mobile data a queued download waits for Wi-Fi and resumes on Wi-Fi', async () => {
    await seedDownloads([{ id: 'movie:900', kind: 'movie', sid: 900, ext: 'mp4', title: 'Queued Film', state: 'paused', received: 0, size: 0, profile: 'p1' }]);
    await sh('svc data enable');
    await sh('svc wifi disable');
    await expect.poll(() => page.evaluate(() => (window as any).__relayMobileDownloads.network().status?.connectionType), { timeout: 20_000 }).toBe('cellular');
    expect(await page.evaluate(() => (window as any).__relayMobileDownloads.network().blocked?.label)).toBe('Waiting for Wi-Fi');
    // Resume the paused item: it is held, with the reason on the Downloads screen.
    await page.evaluate(`${mobileRoot}.renderVals().dlRows[0].primary()`);
    expect(await page.evaluate(`${mobileRoot}.renderVals().dlRows[0].meta`)).toBe('Waiting for Wi-Fi');
    expect(await page.evaluate((k) => JSON.parse(localStorage.getItem(k)!).items[0].state, DOWNLOADS_KEY)).toBe('queued');
    const rows = await page.evaluate(`${mobileRoot}.settingsGroups().flatMap((g) => g.rows || []).filter((r) => /Wi-Fi only|Data saver/.test(r.label)).map((r) => r.label + '=' + (r.isOn ? 'On' : 'Off'))`);
    expect(rows).toEqual(['Download over Wi-Fi only=On', 'Data saver=Off']);
    await wifiOn();
    await expect.poll(() => page.evaluate(() => (window as any).__relayMobileDownloads.network().blocked), { timeout: 30_000 }).toBeNull();
    // Released: the queue starts it (the fixture serves no bytes, so it then retries or fails).
    await expect.poll(() => page.evaluate(`${mobileRoot}.renderVals().dlRows[0].meta`), { timeout: 10_000 }).not.toBe('Waiting for Wi-Fi');
  });

  test('a profile at its download limit cannot start another download and is told why', async () => {
    await seedDownloads(
      [{ id: 'movie:901', kind: 'movie', sid: 901, ext: 'mp4', title: 'Big Film', state: 'paused', received: 3 * GB, size: 4 * GB, profile: 'p1' }],
      { 'relay.mobile.downloads.quota.v1': JSON.stringify({ p1: 2 * GB }) },
    );
    const limit = await page.evaluate(`${mobileRoot}.settingsGroups().flatMap((g) => g.rows || []).find((r) => /^Download limit/.test(r.label))?.value`);
    expect(limit).toBe('3 GB of 2 GB');
    await page.evaluate((sid) => {
      const r = (window as any).__relayDesign.findRoot((c: any) => typeof c.settingsGroups === 'function' && typeof c.state.tab === 'string');
      const movie = (window as any).__relayLive.movies.find((m: any) => m.sid === sid);
      r.setState({ detail: { ...movie, kind: 'MOVIE' } }, () => r.download());
    }, MOVIE_SID);
    await expect(page.getByText('Download limit reached')).toBeVisible();
    await expect(page.getByText(/downloads use 3 GB of the 2 GB limit/)).toBeVisible();
    expect(await page.evaluate(() => (window as any).__relayMobileDownloads.list().items.length)).toBe(1);
  });

  test('voice search intent opens the phone search with the query', async () => {
    await sh(`am start -a android.intent.action.SEARCH --es query news -n ${ACTIVITY}`);
    await expect.poll(() => page.evaluate(`${mobileRoot}.state.q`)).toBe('news');
  });

  test('TV interface (debug override): a cold-start SEARCH intent opens the TV search with the query', async () => {
    await sh(`am force-stop ${PKG}`);
    await sh(`am start -a android.intent.action.SEARCH --es query Fixture --ez relay.forceTv true -n ${ACTIVITY}`);
    page = await (await device.webView({ pkg: PKG })).page();
    await page.waitForURL(/\/tv\/index\.html/, { timeout: 30_000 });
    await expect.poll(() => page.evaluate(() => (window as any).__relayDesign?.findRoot((c: any) => typeof c.focusSearch === 'function')?.state.q), { timeout: 30_000 }).toBe('Fixture');
    // A search while running (the remote's mic / Assistant) replaces the query.
    await sh(`am start -a com.google.android.gms.actions.SEARCH_ACTION --es query Movie -n ${ACTIVITY}`);
    await expect.poll(() => page.evaluate(() => (window as any).__relayDesign.findRoot((c: any) => typeof c.focusSearch === 'function').state.q)).toBe('Movie');
  });
});

// Keep the size check honest: a missing clip would make every playback test time out instead.
test('playback clip is generated once', () => {
  test.skip(!ENABLED || !hasFfmpeg());
  makeClip();
  expect(statSync(CLIP).size).toBeGreaterThan(100_000);
});
