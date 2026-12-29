// Feature flows for the macOS/Windows design ("Relay TV v2"). Runs unchanged
// against the web bundle, the Electron app and (later) any other desktop host.
import { expect } from '@playwright/test';
import { type Flow, screen, percentOf } from '../helpers';

const tl = (page: any, title: string) => page.locator(`[title="${title}"]`);
// The Electron app replaces demo-only features (plan badge, fake downloads, DVR) with honest
// "unavailable" states (shell/desktop-features.js); the web bundle keeps the design's demo.
const isElectron = (page: any): Promise<boolean> => page.evaluate(() => (window as any).relayShell?.kind === 'electron');

export const desktopFlows: Flow[] = [
  { name: 'boots: main window + Home with hero and sections', run: async (page) => {
    await expect(screen(page, 'Main window')).toBeVisible();
    await expect(screen(page, 'Home')).toBeVisible();
    await expect(page.getByText('Neon Runners').first()).toBeVisible();
    await expect(page.getByText('Continue Watching')).toBeVisible();
    await expect(page.getByText('Favorite Channels')).toBeVisible();
  } },
  { name: 'sidebar navigation: Live TV, TV Guide, Series, Movies, Recordings, Downloads, Home', run: async (page) => {
    const nav = async (label: string, target: string) => { await page.getByText(label, { exact: true }).first().click(); await expect(screen(page, target)).toBeVisible(); };
    await nav('Live TV', 'Live TV');
    await nav('TV Guide', 'TV Guide');
    await nav('Series', 'Browse');
    await expect(page.getByText('Neon Runners').first()).toBeVisible();
    await nav('Movies', 'Browse');
    await expect(page.getByText('Rotten Apples').first()).toBeVisible();
    await nav('Recordings', 'Recordings');
    // Electron records locally (desktop/dvr.cjs): the screen shows its recordings list; the web bundle
    // keeps the design's set-up empty state.
    if (await isElectron(page)) await expect(screen(page, 'Recordings').getByText(/Recording on this computer/)).toBeVisible();
    else await expect(screen(page, 'Recordings').getByText('Recordings unavailable')).toBeVisible();
    await screen(page, 'Recordings').getByText('Scheduled', { exact: true }).click();
    await nav('Downloads', 'Downloads');
    await nav('Home', 'Home');
  } },
  { name: 'keyboard: ⌘1–⌘6 switch sections, ⌘[ / ⌘] go back and forward', run: async (page) => {
    await page.keyboard.press('Meta+2'); await expect(screen(page, 'Live TV')).toBeVisible();
    await page.keyboard.press('Meta+3'); await expect(screen(page, 'TV Guide')).toBeVisible();
    await page.keyboard.press('Meta+4'); await expect(screen(page, 'Browse')).toBeVisible();
    await page.keyboard.press('Meta+6'); await expect(screen(page, 'Recordings')).toBeVisible();
    await page.keyboard.press('Meta+['); await expect(screen(page, 'Browse')).toBeVisible();
    await page.keyboard.press('Meta+]'); await expect(screen(page, 'Recordings')).toBeVisible();
    await page.keyboard.press('Meta+1'); await expect(screen(page, 'Home')).toBeVisible();
  } },
  { name: 'search: ⌘F focuses search, typing opens Search, Esc clears', run: async (page) => {
    await page.keyboard.press('Meta+f');
    await expect(page.locator('input[placeholder="Search"]')).toBeFocused();
    await page.keyboard.type('neon');
    await expect(screen(page, 'Search')).toBeVisible();
    await expect(screen(page, 'Search').getByText('Neon Runners').first()).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(screen(page, 'Search')).toHaveCount(0);
    await expect(screen(page, 'Home')).toBeVisible();
  } },
  { name: 'hero: Play opens the player, Esc closes; Details opens Detail, ⌘[ returns', run: async (page) => {
    await screen(page, 'Home').getByText('Play', { exact: true }).first().click();
    await expect(screen(page, 'Player')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(screen(page, 'Player')).toHaveCount(0);
    await page.getByText('Details', { exact: true }).first().click();
    await expect(screen(page, 'Detail')).toBeVisible();
    await expect(page.getByText('Episodes').first()).toBeVisible();
    await page.keyboard.press('Meta+[');
    await expect(screen(page, 'Detail')).toHaveCount(0);
  } },
  { name: 'live player: favorite channel plays, ↑/↓ zap channels, ⌘L channel list, Esc closes', run: async (page) => {
    await page.getByText('Motor 1', { exact: true }).first().click();
    await expect(screen(page, 'Player')).toBeVisible();
    const before = await screen(page, 'Player').innerText();
    await page.keyboard.press('ArrowDown');
    await expect.poll(async () => screen(page, 'Player').innerText()).not.toBe(before);
    await page.keyboard.press('Meta+l');
    await expect(screen(page, 'Player').getByText('Sports 1 HD').first()).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(screen(page, 'Player')).toHaveCount(0);
  } },
  { name: 'live categories: opening a category shows its channel list', run: async (page) => {
    await page.keyboard.press('Meta+2');
    await page.getByText('LIVE | Football', { exact: true }).first().click();
    await expect(screen(page, 'Live category')).toBeVisible();
    await expect(screen(page, 'Live category').getByText(/Event 01/).first()).toBeVisible();
  } },
  { name: 'context menu on a title offers Play / Show Details / Download / Watchlist', run: async (page) => {
    await page.getByText('The Quiet Coast', { exact: true }).first().click({ button: 'right' });
    await expect(page.getByText('Show Details', { exact: true })).toBeVisible();
    await expect(page.getByText('Add to Watchlist', { exact: true })).toBeVisible();
    await page.getByText('Add to Watchlist', { exact: true }).click();
    await page.getByText('The Quiet Coast', { exact: true }).first().click({ button: 'right' });
    await expect(page.getByText('Remove from Watchlist', { exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByText('Remove from Watchlist', { exact: true })).toHaveCount(0);
  } },
  { name: 'settings: ⌘, opens Settings window with tabs, ⌘W closes it', run: async (page) => {
    await page.keyboard.press('Meta+,');
    await expect(screen(page, 'Settings window')).toBeVisible();
    if (await isElectron(page)) await expect(screen(page, 'Settings window').getByText('Clean up storage')).toBeVisible();
    else await expect(page.getByText('Relay Plus')).toBeVisible();
    await screen(page, 'Settings window').getByText('Playback', { exact: true }).click();
    await screen(page, 'Settings window').getByText('TV Guide', { exact: true }).click();
    await expect(screen(page, 'Settings window').getByText(await isElectron(page) ? 'Recordings' : /DVR/).first()).toBeVisible();
    await page.keyboard.press('Meta+w');
    await expect(screen(page, 'Settings window')).toHaveCount(0);
    await expect(screen(page, 'Main window')).toBeVisible();
  } },
  { name: 'add playlist: ⌘N opens the sheet, steps through, Cancel closes', run: async (page) => {
    await page.keyboard.press('Meta+n');
    await expect(screen(page, 'Sheet')).toBeVisible();
    await expect(screen(page, 'Sheet').getByText('Add a Playlist').first()).toBeVisible();
    await expect(screen(page, 'Sheet').getByText('Xtream Codes')).toBeVisible();
    await screen(page, 'Sheet').getByText('Continue', { exact: true }).click();
    await expect(screen(page, 'Sheet').getByText('Connection Details')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(screen(page, 'Sheet')).toHaveCount(0);
    await page.keyboard.press('Meta+n');
    await screen(page, 'Sheet').getByText('Cancel', { exact: true }).click();
    await expect(screen(page, 'Sheet')).toHaveCount(0);
  } },
  { name: 'customize: ⌥⌘I toggles the Customize inspector; ⌃⌘S hides the sidebar', run: async (page) => {
    await page.keyboard.press('Alt+Meta+i');
    await expect(screen(page, 'Customize inspector')).toBeVisible();
    await page.keyboard.press('Alt+Meta+i');
    await expect(screen(page, 'Customize inspector')).toHaveCount(0);
    const aside = screen(page, 'Main window').locator('aside').first();
    await page.keyboard.press('Control+Meta+s');
    await expect.poll(() => aside.evaluate((el) => getComputedStyle(el).opacity)).toBe('0');
    await page.keyboard.press('Control+Meta+s');
    await expect.poll(() => aside.evaluate((el) => getComputedStyle(el).opacity)).toBe('1');
  } },
  { name: 'window chrome: close/⌘0, minimize/⌘0, full screen toggle, drag by sidebar', run: async (page) => {
    const win = screen(page, 'Main window');
    // Browsers also expose a `relayShell` (the portable provider runtime); only Electron pins the window.
    if (await page.evaluate(() => (window as any).relayShell?.kind === 'electron')) {
      // Inside Electron the design's window is pinned to the app window and its fake
      // traffic lights are replaced by the OS ones (see tests/electron.spec.ts).
      const vp = page.viewportSize()!;
      await expect.poll(async () => { const b = (await win.boundingBox())!; return [b.x, b.y, b.width, b.height].map(Math.round); }, { timeout: 5_000 }).toEqual([0, 0, vp.width, vp.height]);
      await expect(tl(page, 'Close (⌘W)')).toBeHidden();
      return;
    }
    await tl(page, 'Close (⌘W)').click();
    await expect(win).toHaveCount(0);
    await page.keyboard.press('Meta+0');
    await expect(win).toBeVisible();
    await tl(page, 'Minimize (⌘M)').click();
    await expect(win).toHaveCount(0);
    await page.keyboard.press('Meta+0');
    await expect(win).toBeVisible();
    const normal = (await win.boundingBox())!;
    await tl(page, 'Full Screen (⌃⌘F)').click();
    await expect.poll(async () => (await win.boundingBox())!.width).toBeGreaterThan(normal.width + 20);
    await page.keyboard.press('Escape');
    await expect.poll(async () => (await win.boundingBox())!.width).toBeLessThan(normal.width + 20);
    const box = (await win.boundingBox())!;
    await page.mouse.move(box.x + 160, box.y + 30);
    await page.mouse.down();
    await page.mouse.move(box.x + 260, box.y + 70, { steps: 5 });
    await page.mouse.up();
    await expect.poll(async () => Math.round((await win.boundingBox())!.x - box.x)).toBe(100);
  } },
  { name: 'toasts: TV Guide sync failure appears and Retry shows progress', run: async (page) => {
    await expect(page.getByText('TV Guide sync failed', { exact: false }).first()).toBeVisible({ timeout: 8_000 });
    await page.getByText('Retry', { exact: true }).first().click();
    await expect(page.getByText('TV Guide sync failed')).toHaveCount(0);
  } },
  { name: 'downloads: active download keeps progressing', run: async (page) => {
    await page.keyboard.press('Meta+2');
    await page.getByText('Downloads', { exact: true }).first().click();
    await expect(screen(page, 'Downloads')).toBeVisible();
    if (await isElectron(page)) {
      await expect(screen(page, 'Downloads').getByText('No Downloads', { exact: true })).toBeVisible();
      return;
    }
    const p1 = await percentOf(page, 'Downloads');
    await expect.poll(() => percentOf(page, 'Downloads'), { timeout: 8_000 }).toBeGreaterThan(p1);
  } },
  { name: 'TV guide: filters by category and selects a program', run: async (page) => {
    await page.keyboard.press('Meta+3');
    // A plain click opens the category list below the button and leaves it open (shell/dropdown.js;
    // the design's pull-down re-selected the current item on the click's own mouse-up and closed).
    await screen(page, 'TV Guide').getByText(/^All Channels$/i).first().click();
    const list = page.locator('.rd-menu');
    await expect(list).toBeVisible();
    await expect(list.locator('.rd-item.rd-current')).toHaveText(/All Channels/);
    const box = (await list.boundingBox())!, button = (await screen(page, 'TV Guide').getByText(/^All Channels$/i).first().boundingBox())!;
    expect(box.y).toBeGreaterThan(button.y + button.height - 1);
    await list.getByText('Sports', { exact: true }).click();
    await expect(list).toHaveCount(0);
    await expect(screen(page, 'TV Guide').getByText('Motor 1').first()).toBeVisible();
    await expect(screen(page, 'TV Guide').getByText('News 24 HD')).toHaveCount(0);
  } },
  { name: 'record from channel context menu asks to set up a DVR server', run: async (page) => {
    // The demo guide has a programme on now from midnight to 3:40, which would be recorded instead: pin the evening.
    await page.evaluate(() => { const evening = new Date().setHours(20, 0, 0, 0); Date.now = () => evening; });
    await page.getByText('Motor 1', { exact: true }).first().click({ button: 'right' });
    await page.getByText(/^Record “/).click();
    await expect(screen(page, 'Alert')).toBeVisible();
    if (await isElectron(page)) {
      await expect(screen(page, 'Alert').getByText('Recording and DVR unavailable')).toBeVisible();
      await screen(page, 'Alert').getByText('OK', { exact: true }).click();
    } else {
      await expect(screen(page, 'Alert').getByText('Set up a DVR server?')).toBeVisible();
      await screen(page, 'Alert').getByText('Cancel', { exact: true }).click();
    }
    await expect(screen(page, 'Alert')).toHaveCount(0);
  } },
];
