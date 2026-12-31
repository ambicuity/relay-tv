// The Mac App Store version run from the source: what it leaves out, and that the rest still works.
import { test, expect, _electron as electron } from '@playwright/test';
import { createRequire } from 'node:module';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectErrors, waitForBoot } from './helpers';

const DESKTOP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'desktop');
const binary: string = createRequire(path.join(DESKTOP_DIR, 'package.json'))('electron');

for (const isStore of [true, false]) test(`${isStore ? 'App Store' : 'GitHub'} version: VPN and refresh rate are ${isStore ? 'left out' : 'there'}`, async () => {
  const app = await electron.launch({ executablePath: binary, args: [DESKTOP_DIR], cwd: DESKTOP_DIR, env: { ...process.env, RELAY_USER_DATA: mkdtempSync(path.join(tmpdir(), 'relay-store-')), RELAY_STORE_BUILD: isStore ? '1' : '' } });
  const page = await app.firstWindow(); await page.setViewportSize({ width: 1440, height: 900 });
  const errs = collectErrors(page); await waitForBoot(page);
  const has = await page.evaluate(() => { const s = (window as any).relayShell; return { store: s.isStoreBuild, vpn: !!s.vpn, display: !!s.display, provider: !!s.provider, downloads: !!s.downloads, dvr: !!s.dvr }; });
  expect(has).toEqual({ store: isStore, vpn: !isStore, display: !isStore, provider: true, downloads: true, dvr: true });
  await page.keyboard.press('Meta+,'); const settings = page.locator('[data-screen-label="Settings window"]');
  await settings.getByText('Network', { exact: true }).first().click(); await expect(settings.getByText('Integrations', { exact: true }).first()).toBeVisible();
  await expect(settings.getByText('Set up VPN…')).toHaveCount(isStore ? 0 : 1);
  await settings.getByText('Playback', { exact: true }).first().click(); await expect(settings.getByText('Match refresh rate')).toHaveCount(isStore ? 0 : 1);
  // Every Support page reads as a finished app, and the privacy policy opens from inside it.
  await settings.getByText('Support', { exact: true }).first().click();
  for (const name of ['Help', 'What’s New', 'Terms and Conditions']) {
    await settings.getByText(name, { exact: true }).first().click();
    await expect(settings.getByText(name === 'Help' ? 'Watch offline' : name === 'What’s New' ? 'In this version' : 'Privacy policy', { exact: true }).first()).toBeVisible();
    await expect(settings.getByText(/in this build|not implemented|unavailable/i)).toHaveCount(0);
    if (name === 'Help') await expect(settings.getByText('VPN', { exact: true })).toHaveCount(isStore ? 0 : 1);
    if (name === 'Terms and Conditions') {
      await app.evaluate(({ shell }) => { (globalThis as any).__opened = []; shell.openExternal = async (url: string) => { (globalThis as any).__opened.push(url); }; });
      await settings.getByText('Privacy policy', { exact: true }).click();
      await expect.poll(() => app.evaluate(() => (globalThis as any).__opened)).toEqual(['https://ambicuity.github.io/relay-tv/privacy/']);
    }
    await page.evaluate(() => (window as any).__relayDesign.findRoot((l: any) => typeof l.ssub === 'function').setState({ ssub: null }));
  }
  errs.assertClean(); await app.close();
});

test('a closed window opens again from the Window menu, which also has Minimize and Close', async () => {
  test.skip(process.platform !== 'darwin', 'Mac menus');
  const app = await electron.launch({ executablePath: binary, args: [DESKTOP_DIR], cwd: DESKTOP_DIR, env: { ...process.env, RELAY_USER_DATA: mkdtempSync(path.join(tmpdir(), 'relay-store-')), RELAY_STORE_BUILD: '1' } });
  await waitForBoot(await app.firstWindow());
  const choose = (label: string) => app.evaluate(({ Menu, BrowserWindow }, name) => { const item = Menu.getApplicationMenu()!.items.find((i) => i.label === 'Window')!.submenu!.items.find((i) => i.label === name)!; (item.click as any)(item, BrowserWindow.getAllWindows()[0]); }, label);
  const windows = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => (w.isMinimized() ? 'minimized' : 'open')));
  await choose('Minimize'); await expect.poll(windows).toEqual(['minimized']);
  await choose('Relay TV'); await expect.poll(windows).toEqual(['open']);
  await choose('Close'); await expect.poll(windows).toEqual([]);
  await choose('Relay TV'); await expect.poll(windows).toEqual(['open']);
  await app.close();
});
