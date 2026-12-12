// Phone-as-remote end to end: the emulator runs Relay TV in its TV interface (debug override
// relay.forceTv) with the native RelayRemote service; the phone is the mobile bundle in Chromium,
// reaching the TV through `adb forward`. Pairs with the TV's code, then drives the TV.
// Needs: ANDROID_TESTS=1 and an emulator with the debug APK.
import { test, expect, chromium, _android as android, type AndroidDevice, type Page, type Browser } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { waitForBoot } from './helpers';
import { BASE_URL } from '../playwright.config';

const ENABLED = process.env.ANDROID_TESTS === '1';
const PKG = process.env.RELAY_ANDROID_PKG || 'com.relaytv.mobile';
const ACTIVITY = `${PKG}/com.relaytv.mobile.MainActivity`;
const TV_PORT = 47820, HOST_PORT = 47830;
const tvRoot = `window.__relayDesign.findRoot((l) => typeof l.guideRow === 'function')`;

test.describe('Phone as remote — TV on the emulator, phone in Chromium', () => {
  test.skip(!ENABLED, 'set ANDROID_TESTS=1 with an emulator running the debug APK');
  test.describe.configure({ mode: 'serial' });
  let device: AndroidDevice, tv: Page, browser: Browser, phone: Page;
  const tvEval = <T,>(js: string) => tv.evaluate((src) => new Function('return (' + src + ')')(), js) as Promise<T>;

  test.beforeAll(async () => {
    const devices = await android.devices();
    device = devices.find((d) => /^emulator-\d+$/.test(d.serial()))!;
    expect(device, 'an emulator is attached').toBeTruthy();
    execFileSync('adb', ['-s', device.serial(), 'forward', `tcp:${HOST_PORT}`, `tcp:${TV_PORT}`]);
    await device.shell(`am force-stop ${PKG}`);
    await device.shell(`am start -n ${ACTIVITY} --ez relay.forceTv true`);
    tv = await (await device.webView({ pkg: PKG })).page();
    await waitForBoot(tv);
    await tv.waitForFunction(() => !!(window as any).__relayPinWindow && !!(window as any).__relayRemoteUI);
    browser = await chromium.launch();
    phone = await (await browser.newContext({ viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true })).newPage();
    await phone.goto(`${BASE_URL}/mobile/index.html`);
    await waitForBoot(phone);
  });
  test.afterAll(async () => {
    await tv?.evaluate(() => { const R = (window as any).Capacitor.registerPlugin('RelayRemote'); return R.list().then((r: any) => Promise.all(r.devices.map((d: any) => R.forget({ id: d.id })))); }).catch(() => {});
    await browser?.close();
    try { execFileSync('adb', ['-s', device.serial(), 'forward', '--remove', `tcp:${HOST_PORT}`]); } catch { /* already gone */ }
    await device?.close();
  });

  test('pairing needs the TV’s code; the phone pairs from its TV remote screen', async () => {
    // Without the pairing screen open, nothing pairs.
    const closed = await phone.evaluate((p) => fetch(`http://127.0.0.1:${p}/remote/pair`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ code: '000000', name: 'x' }) }).then((r) => r.status), HOST_PORT).catch(() => 0);
    expect([0, 403]).toContain(closed);
    await tv.evaluate(() => (window as any).__relayRemoteUI.openPairing());
    const code = (await tv.locator('.relay-pair-code').filter({ hasText: /\d{3} \d{3}/ }).innerText({ timeout: 15_000 })).replace(/\s/g, '');
    await expect(tv.locator('.relay-pair-qr svg')).toBeVisible();
    // A wrong code is refused.
    const wrong = await phone.evaluate((p) => fetch(`http://127.0.0.1:${p}/remote/pair`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ code: '999999', name: 'x' }) }).then(async (r) => [r.status, (await r.json()).error]), HOST_PORT);
    expect(wrong[0]).toBe(403);
    // Phone: Settings ▸ TV remote ▸ Control your TV ▸ Pair with a TV (no camera in this browser: address + code).
    await phone.evaluate(() => (window as any).__relayRemoteUI.open());
    await phone.getByText('Pair with a TV', { exact: true }).click();
    await phone.locator('.rd-form input').nth(0).fill(`127.0.0.1:${HOST_PORT}`);
    await phone.locator('.rd-form input').nth(1).fill(code);
    await phone.locator('.rd-form .rd-btn-primary').click();
    await expect(phone.locator('.rr-ok')).toBeVisible({ timeout: 15_000 });
    await expect(tv.locator('.relay-pair')).toHaveCount(0); // the TV closes its pairing screen
    const devices = await tv.evaluate(() => (window as any).Capacitor.registerPlugin('RelayRemote').list());
    expect(devices.devices.length).toBe(1);
    expect(JSON.stringify(await phone.evaluate(() => localStorage.getItem('relay.remote.v1')))).toContain('token');
  });

  test('the phone drives the TV: Home, search text, Back, player play/pause and now playing', async () => {
    await tvEval(`${tvRoot}.nav('guide')`);
    await phone.locator('[aria-label="Home"]').click();
    await expect.poll(() => tvEval<string>(`${tvRoot}.route().v`)).toBe('home');
    // Typing on the phone searches on the TV.
    await phone.locator('.rr-search input').fill('news');
    await phone.locator('.rr-search input').press('Enter');
    await expect.poll(() => tvEval<string>(`${tvRoot}.state.q`), { timeout: 10_000 }).toBe('news');
    // Back closes Settings on the TV (once the search has settled, Settings stays open on its own).
    await tv.waitForTimeout(1500);
    await tvEval(`${tvRoot}.setState({ q: '', settings: true, focus: 'settings', tab: 'general' })`);
    await tv.waitForTimeout(1000);
    expect(await tvEval<boolean>(`${tvRoot}.state.settings`)).toBe(true);
    await phone.locator('[aria-label="Back"]').click();
    await expect.poll(() => tvEval<boolean>(`${tvRoot}.state.settings`)).toBe(false);
    // Arrow keys move the TV's focus.
    const before = await tvEval<string>(`(window.__relayTv.focused() || {}).innerText || ''`);
    await phone.locator('[aria-label="Down"]').click();
    await phone.locator('[aria-label="Down"]').click();
    await expect.poll(() => tvEval<string>(`(window.__relayTv.focused() || {}).innerText || ''`)).not.toBe(before);
    // Play / pause and now playing.
    await tvEval(`${tvRoot}.playVod('Remote Fixture Title', 'Movie')`);
    await expect(phone.locator('.rr-now')).toContainText('Remote Fixture Title', { timeout: 10_000 });
    const paused = await tvEval<boolean>(`!!${tvRoot}.state.paused`);
    await phone.locator('[aria-label="Play or pause"]').click();
    await expect.poll(() => tvEval<boolean>(`!!${tvRoot}.state.paused`)).toBe(!paused);
    await phone.locator('[aria-label="Home"]').click();
    await expect.poll(() => tvEval<boolean>(`!!${tvRoot}.state.player`)).toBe(false);
  });

  test('a phone removed on the TV is told to pair again', async () => {
    await tv.evaluate(() => { const R = (window as any).Capacitor.registerPlugin('RelayRemote'); return R.list().then((r: any) => R.forget({ id: r.devices[0].id })); });
    await phone.locator('[aria-label="Up"]').click();
    await expect(phone.getByText('Pair with a TV', { exact: true })).toBeVisible({ timeout: 10_000 });
    expect(await phone.evaluate(() => localStorage.getItem('relay.remote.v1'))).toBeNull();
  });
});
