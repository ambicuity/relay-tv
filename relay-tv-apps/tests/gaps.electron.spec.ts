// Remaining-gap features on the real Electron app (macOS): plain M3U import (link and file),
// switching between saved playlists, guide reminders with tune-in, Record without a DVR engine,
// the "Because you watched" Home row, Settings pages (playlist health, diagnostics log, encrypted
// backup, channel overrides). Runs against the fixture server (RELAY_TEST_PROVIDER=1).
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { createRequire } from 'node:module';
import path from 'node:path';
import { mkdtempSync, writeFileSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { waitForBoot } from './helpers';
import { BASE_URL } from '../playwright.config';

const DESKTOP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'desktop');
const electronBinary: string = createRequire(path.join(DESKTOP_DIR, 'package.json'))('electron');
const XTREAM = { name: 'Fixture Xtream', url: `${BASE_URL}/test-provider`, user: 'test-user', pass: 'test-pass' };
const DOWNLOADS = mkdtempSync(path.join(tmpdir(), 'relay-dl-'));
const M3U_URL = `${BASE_URL}/test-m3u/list.m3u`;

async function launch(): Promise<{ app: ElectronApplication; page: Page }> {
  const userData = mkdtempSync(path.join(tmpdir(), 'relay-gaps-'));
  const app = await electron.launch({ executablePath: electronBinary, args: [DESKTOP_DIR], cwd: DESKTOP_DIR, env: { ...process.env, RELAY_USER_DATA: userData, RELAY_TEST_DOWNLOAD_DIR: DOWNLOADS } });
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1440, height: 900 });
  await waitForBoot(page);
  return { app, page };
}
async function connected(page: Page, cfg: Record<string, unknown>, name: string) {
  await page.evaluate((c) => (window as any).relayShell.provider.connect(c), cfg);
  await page.reload();
  await page.waitForFunction((n) => (window as any).__relayLive?.playlist?.name === n, name, { timeout: 30_000 });
  await waitForBoot(page);
}
const root = (page: Page, fn: string, arg?: unknown) => page.evaluate(([f, a]) => {
  const c = (window as any).__relayDesign.findRoot((l: any) => typeof l.guideRow === 'function');
  return new Function('c', 'a', f)(c, a);
}, [fn, arg] as const);
async function openSettings(page: Page, tab: string) {
  await page.keyboard.press('Meta+,');
  const settings = page.locator('[data-screen-label="Settings window"]');
  await settings.getByText(tab, { exact: true }).first().click();
  return settings;
}

test.describe('Remaining gaps — Electron app', () => {
  test('a plain M3U link imports its channels and plays a channel through the stream proxy', async () => {
    const { app, page } = await launch();
    await connected(page, { type: 'm3u', url: M3U_URL, name: 'Link M3U' }, 'Link M3U');
    const lib = await page.evaluate(() => { const L = (window as any).__relayLive; return { live: L.counts.live, cats: L.liveCats.length, names: L.channels.map((c: any) => c.name), epg: L.guideChannels().map((c: any) => c.epg) }; });
    expect(lib.live).toBe('3');
    expect(lib.cats).toBe(2);
    expect(lib.names).toEqual(expect.arrayContaining(['M3U One', 'M3U Two', 'M3U Three']));
    expect(lib.epg).toEqual(['fixture.one', 'fixture.two', '']);
    const before = (await (await fetch(`${BASE_URL}/test-m3u/stats`)).json()).streams;
    await root(page, 'c.playChannel(c.state && (window.__relayLive.channels[0].i))');
    await expect.poll(async () => page.evaluate(() => { const v = document.querySelector('video'); return v ? v.currentTime : 0; }), { timeout: 30_000 }).toBeGreaterThan(1);
    expect((await (await fetch(`${BASE_URL}/test-m3u/stats`)).json()).streams).toBeGreaterThan(before);
    const account = await page.evaluate(() => (window as any).relayShell.provider.account());
    expect(account.message).toMatch(/M3U playlist · 3 channels/);
    await app.close();
  });

  test('Add Playlist ▸ Playlist File opens a file picker and imports the chosen .m3u file', async () => {
    const { app, page } = await launch();
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'relay-m3u-')), 'Living Room.m3u');
    writeFileSync(file, (await (await fetch(M3U_URL)).text()));
    await root(page, 'c.openAdd()');
    const sheet = page.getByText('Playlist File', { exact: true });
    await sheet.click();
    await page.getByText('Continue', { exact: true }).or(page.getByText('Next', { exact: true })).first().click();
    const chooser = page.waitForEvent('filechooser');
    await page.locator('input[placeholder="Choose…"]').click();
    await (await chooser).setFiles(file);
    await expect(page.locator('input[placeholder="Choose…"]')).toHaveValue('Living Room.m3u');
    await page.getByText('Continue', { exact: true }).or(page.getByText('Add Playlist', { exact: true })).or(page.getByText('Import', { exact: true })).last().click();
    await expect.poll(() => root(page, 'return c.state.add && c.state.add.prog'), { timeout: 30_000 }).toBe(100);
    await root(page, 'c.renderVals().addNext()');
    await page.waitForFunction(() => (window as any).__relayLive?.playlist?.name === 'Living Room', null, { timeout: 30_000 });
    expect(await page.evaluate(() => (window as any).__relayLive.counts.live)).toBe('3');
    const refresh = await page.evaluate(() => (window as any).relayShell.provider.refresh().then(() => 'ok', (e: Error) => e.message));
    expect(refresh).toMatch(/imported from a file/);
    await app.close();
  });

  test('switching to another saved playlist re-imports it and reloads its catalog', async () => {
    const { app, page } = await launch();
    await connected(page, XTREAM, 'Fixture Xtream');
    await connected(page, { type: 'm3u', url: M3U_URL, name: 'Link M3U' }, 'Link M3U');
    await page.waitForFunction(() => (window as any).__relayDesign.findRoot((l: any) => Array.isArray(l.state.playlists))?.state.playlists.length === 2);
    const names = await root(page, 'return c.state.playlists.map(p => p.name).join(",") + "|" + c.state.pl');
    expect(names).toBe('Link M3U,Fixture Xtream|0');
    // The sidebar pill's context menu lists both under "Switch to".
    await root(page, 'c.setState({ pl: 1 })');
    await page.waitForFunction(() => (window as any).__relayLive?.playlist?.name === 'Fixture Xtream', null, { timeout: 30_000 });
    await waitForBoot(page);
    expect(await page.evaluate(() => (window as any).__relayLive.counts.movies)).toBe('1');
    const saved = await page.evaluate(() => (window as any).relayShell.provider.saved());
    expect(saved.find((a: any) => a.active).name).toBe('Fixture Xtream');
    expect(JSON.stringify(saved)).not.toContain('test-pass');
    await app.close();
  });

  test('guide: Remind Me sets a reminder, the tune-in alert plays the channel; Record explains without a DVR engine', async () => {
    const { app, page } = await launch();
    await connected(page, XTREAM, 'Fixture Xtream');
    // A future programme on the fixture channel (the fixture provider has no guide data).
    await page.evaluate(() => {
      const ch = (window as any).__relayLive.channels[0], d = new Date(), m = d.getHours() * 60 + d.getMinutes();
      ch.ps = [{ title: 'Now Show', st: m - 10, en: m + 1 }, { title: 'Fixture Finale', st: m + 1, en: Math.min(1439, m + 60) }];
    });
    await root(page, 'c.setState({ gSel: { ch: window.__relayLive.channels[0].i, pi: 1 } })');
    const labels = () => root(page, 'return c.renderVals().gSel.actions.map(a => a.label).join("|")');
    expect(await labels()).toBe('● Record|Remind Me');
    await root(page, 'c.renderVals().gSel.actions.find(a => a.label === "Remind Me").run()');
    expect(await labels()).toBe('● Record|✓ Reminder Set');
    expect(await page.evaluate(() => (window as any).__relayReminders.list().map((r: any) => r.title))).toEqual(['Fixture Finale']);
    // Due (2 min notice): the design's alert offers Watch Now.
    await expect.poll(() => root(page, 'return c.state.alert && c.state.alert.label'), { timeout: 20_000 }).toBe('Watch Now');
    await root(page, 'c.state.alert.fn(); c.setState({ alert: null })');
    await expect.poll(() => root(page, 'return !!(c.state.player && c.state.player.live)')).toBe(true);
    await root(page, 'c.setState({ player: null })');
    // Record: without relayShell.dvr the action explains instead of pretending.
    const hasDvr = await page.evaluate(() => !!(window as any).relayShell.dvr);
    await root(page, 'c.renderVals().gSel.actions.find(a => /Record/.test(a.label)).run()');
    if (!hasDvr) expect(await root(page, 'return c.state.alert && c.state.alert.title')).toBe('Recording unavailable');
    else expect(await page.evaluate(() => (window as any).__relayDvrTimers.list().map((t: any) => t.title))).toEqual(['Fixture Finale']);
    await app.close();
  });

  test('Home shows a "Because You Watched" row from the watchlist', async () => {
    const { app, page } = await launch();
    await connected(page, XTREAM, 'Fixture Xtream');
    await page.evaluate(() => {
      const L = (window as any).__relayLive;
      L.series.push({ title: 'Second Drama', genre: 'Drama', rating: '8.1', sid: 991, kind: 'series', category: 'Fixture Series Category', art: '', slotOp: 1, slotFg: '' });
    });
    await root(page, 'c.setState({ watch: { "Fixture Series": true } }); c.nav("home")');
    await expect(page.getByText('Because You Watched Fixture Series', { exact: true })).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText('Second Drama', { exact: true }).first()).toBeVisible();
    await app.close();
  });

  test('Settings: playlist health, opt-in error log, channel overrides and an encrypted backup round trip', async () => {
    const { app, page } = await launch();
    await connected(page, XTREAM, 'Fixture Xtream');
    let settings = await openSettings(page, 'Playlists');
    await settings.getByText('Playlist health', { exact: true }).click();
    await expect(settings.getByText('Healthy', { exact: true })).toBeVisible();
    await expect(settings.getByText(/Guide coverage/)).toBeVisible();
    // Diagnostics: off by default, nothing stored; on → errors are kept, scrubbed.
    await settings.getByText('General', { exact: true }).first().click();
    await expect(settings.getByText('Keep error reports', { exact: true })).toBeVisible();
    expect(await page.evaluate(() => { const E = (window as any).__relayErrorReports; E.record('crash', 'should not store'); return E.list().length; })).toBe(0);
    await settings.getByText('Keep error reports', { exact: true }).click();
    await page.evaluate(() => { setTimeout(() => { throw new Error('boom at http://h/live/test-user/test-pass/11.ts'); }); });
    await expect.poll(() => page.evaluate(() => (window as any).__relayErrorReports.list().length)).toBe(1);
    expect(JSON.stringify(await page.evaluate(() => (window as any).__relayErrorReports.list()))).not.toContain('test-pass');
    await settings.getByText('View error log', { exact: true }).click();
    await expect(settings.getByText(/boom at/)).toBeVisible();
    // Channel override: a custom logo and XMLTV id.
    await page.evaluate((u) => { const ch = (window as any).__relayLive.channels[0]; (window as any).__relayChannelOverrides.set(ch.sid, { logo: u + '/test-art/custom.svg', epg: 'custom.id' }); }, BASE_URL);
    expect(await page.evaluate(() => ({ icon: (window as any).__relayLive.channels[0].icon, epg: (window as any).__relayLive.guideChannels()[0].epg }))).toEqual({ icon: `${BASE_URL}/test-art/custom.svg`, epg: 'custom.id' });
    await settings.getByText('TV Guide', { exact: true }).first().click();
    await settings.getByText('Logos and guide ids', { exact: true }).click();
    await expect(settings.getByText(/Guide id custom\.id/)).toBeVisible();
    // Backup: export through the dialog, change the library, restore from the file.
    await page.evaluate(() => localStorage.setItem('relay.reminders.v1', '{"x":[]}'));
    await settings.getByText('Backup', { exact: true }).first().click();
    await settings.getByText('Export backup…', { exact: true }).click();
    await page.locator('.rd-dialog input').nth(0).fill('a long passphrase');
    await page.locator('.rd-dialog input').nth(1).fill('a long passphrase');
    await page.locator('.rd-dialog .rd-btn-primary').click();
    let file = '';
    await expect.poll(() => { file = (readdirSync(DOWNLOADS).find((f) => f.endsWith('.relaybackup')) || ''); return file; }, { timeout: 15_000 }).not.toBe('');
    file = path.join(DOWNLOADS, file);
    expect(readFileSync(file, 'utf8')).not.toContain('test-pass');
    await page.evaluate(() => localStorage.setItem('relay.reminders.v1', '{"changed":true}'));
    const chooser = page.waitForEvent('filechooser');
    await settings.getByText('Restore from backup…', { exact: true }).click();
    await (await chooser).setFiles(file);
    await page.locator('.rd-dialog input').first().fill('a long passphrase');
    await Promise.all([page.waitForEvent('load', { timeout: 15_000 }), page.locator('.rd-dialog .rd-btn-primary').click()]);
    expect(await page.evaluate(() => localStorage.getItem('relay.reminders.v1'))).toBe('{"x":[]}');
    await app.close();
  });
});
