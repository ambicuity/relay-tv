// Drives the Relay TV Android app's WebView through Playwright's Android
// support (talks to the local adb server, no port forwarding needed).
// Prerequisites (see README): an emulator/device with the debug APK installed.
// Set ANDROID_TESTS=1 to enable.
import { test, expect, _android as android, type AndroidDevice, type Page } from '@playwright/test';
import { collectErrors, waitForBoot, screen } from './helpers';
import { mobileFlows, openHeroDetail } from './flows/mobile';
import { onboardingFlows } from './flows/onboarding';
import { profileFlows, settingsEntryFlow } from './flows/profiles';

const ENABLED = process.env.ANDROID_TESTS === '1';
// RELAY_ANDROID_PKG=com.relaytv.mobile.e2e targets the separate test copy (see app/build.gradle).
const PKG = process.env.RELAY_ANDROID_PKG || 'com.relaytv.mobile';
const ACTIVITY = `${PKG}/com.relaytv.mobile.MainActivity`;
// How `dumpsys` names the focused activity: shortened only when the class is in the app's own package.
const FOCUSED = PKG === 'com.relaytv.mobile' ? `${PKG}/.MainActivity` : ACTIVITY;
// Longer than Chromium's localStorage commit delay (5 s), measured on the emulator: a write followed
// by an immediate force-stop is lost, the same write followed by a 5 s wait survives.
const STORAGE_COMMIT_MS = 6_000;

test.describe('Relay TV mobile — Android app (Capacitor WebView)', () => {
  test.skip(!ENABLED, 'set ANDROID_TESTS=1 with an emulator/device running the debug APK');
  let device: AndroidDevice;
  let page: Page;

  // A fresh adb connection and app launch per test: Playwright restarts its worker after a
  // failure (re-running beforeAll), and a lingering WebView devtools client would block it.
  test.beforeEach(async () => {
    const devices = await android.devices();
    if (!devices.length) throw new Error('no Android devices visible to adb');
    // Several devices may be attached (an emulator plus a personal phone on wireless debugging).
    // These tests import playlists and change app data, so a physical device is used only when
    // named explicitly with ANDROID_SERIAL; otherwise the first emulator with the app installed.
    const wanted = process.env.ANDROID_SERIAL;
    let chosen = wanted ? devices.find((d) => d.serial() === wanted) : undefined;
    if (wanted && !chosen) throw new Error(`ANDROID_SERIAL=${wanted} is not attached (serials: ${devices.map((d) => d.serial()).join(', ')})`);
    if (!chosen) for (const d of devices.filter((x) => /^emulator-\d+$/.test(x.serial()))) { if ((await d.shell(`pm list packages ${PKG}`)).toString().includes(PKG)) { chosen = d; break; } }
    if (!chosen) throw new Error(`no emulator has ${PKG} installed (serials: ${devices.map((d) => d.serial()).join(', ')}); set ANDROID_SERIAL to test on a physical device`);
    device = chosen;
    for (const d of devices) if (d !== device) await d.close().catch(() => {});
    device.setDefaultTimeout(30_000);
    await device.shell(`am force-stop ${PKG}`);
    await device.shell(`am start -n ${ACTIVITY}`);
    const webview = await device.webView({ pkg: PKG });
    page = await webview.page();
    await waitForBoot(page);
  });
  // Chromium writes localStorage to disk only ~5 s after a change, and the next test starts with
  // `am force-stop`, which would throw away a test's own cleanup (e.g. the extra profiles it removed)
  // and leave the following tests behind a "Who's watching?" picker. Give the WebView time to save.
  test.afterEach(async () => {
    await page?.waitForTimeout(STORAGE_COMMIT_MS).catch(() => {});
    await device?.close().catch(() => {});
  });

  test('runs inside Capacitor on Android, full-bleed with the bezel removed', async () => {
    expect(await page.evaluate(() => (window as any).Capacitor?.getPlatform?.())).toBe('android');
    const frame = await screen(page, 'iPhone').evaluate((el) => { const p = el.parentElement!; const r = p.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), vw: innerWidth, vh: innerHeight, radius: getComputedStyle(p).borderRadius, transform: getComputedStyle(p).transform }; });
    expect(frame.w).toBe(frame.vw);
    expect(frame.h).toBe(frame.vh);
    expect(frame.radius).toBe('0px');
    expect(frame.transform).toBe('none');
    const size = await device.shell('wm size');
    const [, sw, sh] = /(\d+)x(\d+)/.exec(size.toString()) ?? [];
    const dpr = await page.evaluate(() => devicePixelRatio);
    // The WebView must cover the whole display (no system-bar margins).
    expect(Math.abs(frame.vw * dpr - Number(sw))).toBeLessThanOrEqual(3);
    expect(Math.abs(frame.vh * dpr - Number(sh))).toBeLessThanOrEqual(3);
    const focus = (await device.shell('dumpsys activity activities')).toString();
    expect(focus).toContain(FOCUSED);
  });

  for (const flow of [...mobileFlows, ...profileFlows, settingsEntryFlow('mobile'), ...onboardingFlows({ sheet: 'Add playlist', importedTitle: 'All Set', doneLabel: /^Open Playlist$/, mobile: true })]) {
    test(flow.name, async () => {
      const errs = collectErrors(page);
      await flow.run(page);
      errs.assertClean();
    });
  }

  test('hardware Back button closes the detail screen instead of leaving the app', async () => {
    await openHeroDetail(page);
    await device.shell('input keyevent KEYCODE_BACK');
    await expect(screen(page, 'Detail')).toHaveCount(0);
    await expect(screen(page, 'Home')).toBeVisible();
    const focus = (await device.shell('dumpsys activity activities')).toString();
    expect(focus).toContain(FOCUSED);
  });
});
