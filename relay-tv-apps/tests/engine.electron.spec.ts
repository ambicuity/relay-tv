// Video engines and the refresh rate in the real Electron app (shell/video-settings.js, desktop/display-rate.cjs).
import { test, expect, _electron as electron } from '@playwright/test';
import { createRequire } from 'node:module';
import path from 'node:path';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { waitForBoot } from './helpers';

type W = any;
const DESKTOP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'desktop');
/** RELAY_PACKAGED_APP=<…/Relay TV.app/Contents/MacOS/Relay TV> tests the finished app instead of the sources. */
const PACKAGED = process.env.RELAY_PACKAGED_APP || '';
const electronBinary: string = createRequire(path.join(DESKTOP_DIR, 'package.json'))('electron');

test('Electron: the chosen engine plays each video, and Settings offers it', async ({}, info) => {
  const app = await electron.launch({ executablePath: PACKAGED || electronBinary, args: PACKAGED ? [] : [DESKTOP_DIR], cwd: DESKTOP_DIR, env: { ...process.env, RELAY_USER_DATA: mkdtempSync(path.join(tmpdir(), 'relay-engine-ud-')) } });
  try {
    const page = await app.firstWindow(); await page.setViewportSize({ width: 1440, height: 900 }); await waitForBoot(page);
    await page.evaluate((base) => (window as W).relayShell.provider.connect({ name: 'E', url: base + '/test-provider', user: 'test-user', pass: 'test-pass' }), info.project.use.baseURL || `http://127.0.0.1:${process.env.RELAY_PW_PORT || 4173}`);
    await page.reload(); await page.waitForFunction(() => (window as W).__relayLive?.playlist?.name === 'E' && !!(window as W).__relayPlayer?.design()); await waitForBoot(page);
    const at = () => page.evaluate(() => (window as W).__relayPlayer.position() as number), state = (s: object) => page.evaluate((v) => (window as W).__relayPlayer.design().setState(v), s);
    const src = () => page.evaluate(() => String((window as W).__relayPlayer.video()?.currentSrc)), engine = () => page.evaluate(() => (window as W).__relayPlayer.info().engine);
    const episode = { live: false, title: 'Fixture Series', kind: 'episode', sid: 44, seriesId: 33, ext: 'mp4', sub: 'S4, E7' };
    for (const [id, query, name] of [['direct', /engine=direct/, 'direct'], ['convert', /engine=convert/, 'transcode'], ['auto', /^(?!.*engine=)/, 'direct']] as const) {
      await page.evaluate((e) => (window as W).__relayPlayerPrefs.set({ engine: e, autoSubtitles: false }), id);
      await state({ player: episode, paused: false, vodPct: 0 });
      await expect.poll(at, { timeout: 40_000, message: id }).toBeGreaterThan(2); expect(await src()).toMatch(query); expect(await engine()).toBe(name);
      expect(await page.evaluate(() => (window as W).__relayPlayer.video().videoWidth)).toBe(640);
      await state({ player: null }); await page.waitForTimeout(1200); // the sample account's one connection frees up
    }
    await state({ settings: true, focus: 'settings', tab: 'playback', ssub: null });
    const settings = page.locator('[data-screen-label="Settings window"]');
    await settings.getByText('FFmpeg', { exact: true }).click(); expect(await page.evaluate(() => (window as W).__relayPlayerPrefs.get().engine)).toBe('convert');
    if (process.platform === 'linux') return;
    await settings.getByText('Match refresh rate', { exact: true }).click(); expect(await page.evaluate(() => (window as W).__relayPlayerPrefs.get().matchRate)).toBe(true);
    await page.screenshot({ path: info.outputPath('settings.png') });

    // The screen: nothing outside full screen; in it, the real modes. Holding the current one changes nothing you can see.
    const display = (fn: string, mode?: object) => page.evaluate(([f, m]) => (window as W).relayShell.display[f as string](m), [fn, mode] as const);
    expect(await display('modes')).toEqual({ current: null, modes: [] });
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.isFullScreen = () => true; });
    const found = await display('modes'), same = found.modes.find((m: W) => m.width === found.current.width && m.height === found.current.height && m.rate === found.current.rate);
    expect(found.current.rate).toBeGreaterThan(20); expect(same).toBeTruthy();
    await display('set', same); await display('reset');
    await expect(display('set', { id: -5 })).rejects.toThrow(/Unknown display mode/);
  } finally { await app.close(); }
});
