import { test, expect, type Page, type CDPSession } from '@playwright/test';
import { screen, waitForBoot } from './helpers';

// The TV build (www/tv) as a Samsung (Tizen) or LG (webOS) web app: platform stubs injected before
// load, remote keys sent as real key events with the TV keyCodes, a fixture playlist with numbered
// channels. Chromium only (the TV web engines are Chromium-based).
test.use({ viewport: { width: 1920, height: 1080 } });

const CHANNELS = [101, 102, 103, 104, 105].map((num, k) => ({ stream_id: 201 + k, num, name: `Fixture ${num}`, category_id: '1' }));

type Platform = 'tizen' | 'webos';
async function stubPlatform(page: Page, platform: Platform) {
  await page.addInitScript((p) => {
    const w = window as any;
    w.__tvCalls = { registered: [], exits: [] };
    if (p === 'tizen') {
      w.tizen = {
        tvinputdevice: {
          getSupportedKeys: () => ['MediaPlayPause', 'MediaPlay', 'MediaPause', 'MediaStop', 'MediaFastForward', 'MediaRewind', 'ChannelUp', 'ChannelDown', 'ColorF0Red', 'ColorF1Green', 'ColorF2Yellow', 'ColorF3Blue', '0', '1', '2', '3', '4', '5', '6', '7', '8', '9'].map((name) => ({ name })),
          registerKey: (name: string) => w.__tvCalls.registered.push(name),
        },
        application: { getCurrentApplication: () => ({ exit: () => w.__tvCalls.exits.push('tizen.exit') }) },
      };
    } else {
      w.webOS = { platformBack: () => w.__tvCalls.exits.push('webOS.platformBack') };
    }
  }, platform);
}

async function importFixture(page: Page) {
  // Several numbered channels in one category (the shared fixture has one).
  await page.route(/\/test-provider\/player_api\.php\?.*action=get_live_streams/, (route) => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(CHANNELS) }));
  await page.evaluate(() => (window as any).__relayDesign.findRoot((c: any) => typeof c.openAdd === 'function').openAdd());
  const sheet = screen(page, 'Sheet');
  await sheet.getByText('Continue', { exact: true }).click();
  const fields = sheet.locator('input');
  await fields.nth(0).fill('TV Fixture');
  await fields.nth(1).fill(new URL('/test-provider', page.url()).href);
  await fields.nth(2).fill('test-user');
  await fields.nth(3).fill('test-pass');
  await sheet.getByText('Import', { exact: true }).click();
  await expect(sheet.getByText('Playlist Added', { exact: true })).toBeVisible();
  await sheet.getByText('Done', { exact: true }).last().click();
  await page.waitForFunction(() => (window as any).__relayLive?.playlist?.name === 'TV Fixture' && (window as any).__relayLive.channels.length === 5);
  await waitForBoot(page);
}

async function boot(page: Page, platform: Platform, withPlaylist = false) {
  await stubPlatform(page, platform);
  await page.goto('/tv/index.html');
  await waitForBoot(page);
  if (withPlaylist) await importFixture(page);
  // Until the build injects it, load the channel-number module after the design (it waits for the root).
  if (!(await page.evaluate(() => !!(window as any).__relayChannelNumber))) await page.addScriptTag({ path: 'shell/channel-number.js' });
  await page.waitForFunction(() => { const r = (window as any).__relayDesign.findRoot((c: any) => c.state && c.state.win); return !!r && r.__relayFavFirst; });
  return page.context().newCDPSession(page);
}

// A remote key press as the TV delivers it: trusted keydown/keyup carrying the platform keyCode.
async function remote(cdp: CDPSession, keyCode: number, key = 'Unidentified') {
  const text = /^[0-9]$/.test(key) ? key : undefined;
  await cdp.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode, key, ...(text ? { text, unmodifiedText: text } : {}) });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode, key });
}
const digits = async (cdp: CDPSession, value: string) => { for (const d of value) await remote(cdp, 48 + Number(d), d); };

const design = (page: Page) => page.evaluate(() => {
  const r = (window as any).__relayDesign.findRoot((c: any) => c.state && c.state.win);
  const p = r.state.player;
  return { route: r.route().v, player: p ? { live: p.live, ch: p.ch, list: p.list } : null, favFirst: r.state.prefs.favFirst };
});
const indexOfNum = (page: Page, num: number) => page.evaluate((n) => (window as any).__relayLive.allChannels.find((c: any) => c.num === String(n)).i, num);
// With a playlist connected, Live TV opens as the guide-style list ("guide" route).
const LIVE_ROUTE = /^(live|guide)$/;
const calls = (page: Page) => page.evaluate(() => (window as any).__tvCalls);

test('Tizen: platform detected, remote keys registered, Back walks back then exits on Home', async ({ page }) => {
  const cdp = await boot(page, 'tizen');
  expect(await page.evaluate(() => (window as any).__relayTv.platform())).toBe('tizen');
  await expect(page.locator('body')).toHaveClass(/relay-tv-tizen/);
  const registered = (await calls(page)).registered;
  for (const k of ['MediaPlayPause', 'MediaStop', 'ChannelUp', 'ChannelDown', 'ColorF0Red', '0', '9']) expect(registered).toContain(k);
  expect((await design(page)).favFirst).toBe(true); // Favorites first defaults on for TV

  await page.evaluate(() => (window as any).__relayDesign.findRoot((c: any) => c.state && c.state.win).nav('live'));
  await expect.poll(async () => (await design(page)).route).toMatch(LIVE_ROUTE);
  await remote(cdp, 10009);
  await expect.poll(async () => (await design(page)).route).toBe('home');
  expect((await calls(page)).exits).toEqual([]);
  await remote(cdp, 10009);
  await expect.poll(async () => (await calls(page)).exits).toEqual(['tizen.exit']);
});

test('Tizen: channel up/down follow the favourites-first list while a channel plays', async ({ page }) => {
  const cdp = await boot(page, 'tizen', true);
  const [c101, c102, c103, c104] = await Promise.all([101, 102, 103, 104].map((n) => indexOfNum(page, n)));
  // 104 is the only favourite: it leads the channel order.
  await page.evaluate(([fav, first]) => {
    const r = (window as any).__relayDesign.findRoot((c: any) => c.state && c.state.win);
    r.setState({ favs: { [fav]: 1 } }, () => r.playChannel(first));
  }, [c104, c101]);
  await expect.poll(async () => (await design(page)).player?.ch).toBe(c101);
  expect((await design(page)).player?.list?.slice(0, 3)).toEqual([c104, c101, c102]);
  await remote(cdp, 427); // ChannelUp: next channel in the list
  await expect.poll(async () => (await design(page)).player?.ch).toBe(c102);
  await remote(cdp, 427);
  await expect.poll(async () => (await design(page)).player?.ch).toBe(c103);
  await remote(cdp, 428); // ChannelDown
  await remote(cdp, 428);
  await remote(cdp, 428);
  await expect.poll(async () => (await design(page)).player?.ch).toBe(c104);
  await remote(cdp, 413); // MediaStop closes the player
  await expect.poll(async () => (await design(page)).player).toBeNull();
});

test('Tizen: digits tune by channel number; unknown numbers say so', async ({ page }) => {
  const cdp = await boot(page, 'tizen', true);
  await page.evaluate(() => (window as any).__relayDesign.findRoot((c: any) => c.state && c.state.win).nav('live'));
  await expect.poll(async () => (await design(page)).route).toMatch(LIVE_ROUTE);
  const overlay = page.locator('#relay-chnum');
  await digits(cdp, '10');
  await expect(overlay).toHaveAttribute('data-state', 'typing');
  await expect(overlay.locator('.rcn-num')).toHaveText('10––');
  await digits(cdp, '3');
  await expect(overlay.locator('.rcn-name')).toHaveText('Fixture 103'); // preview while typing
  expect((await design(page)).player).toBeNull();
  // Commits on its own ~1.5 s after the last digit.
  const c103 = await indexOfNum(page, 103);
  await expect.poll(async () => (await design(page)).player?.ch, { timeout: 4_000 }).toBe(c103);

  // While the live player is up: OK commits at once.
  await digits(cdp, '105');
  await remote(cdp, 13, 'Enter');
  const c105 = await indexOfNum(page, 105);
  await expect.poll(async () => (await design(page)).player?.ch, { timeout: 1_000 }).toBe(c105);

  await digits(cdp, '999');
  await remote(cdp, 13, 'Enter');
  await expect(overlay).toHaveAttribute('data-state', 'miss');
  await expect(overlay.locator('.rcn-name')).toHaveText('No channel 999');
  expect((await design(page)).player?.ch).toBe(c105);

  // Back while typing abandons the number and leaves the player open.
  await digits(cdp, '10');
  await remote(cdp, 10009);
  await expect(overlay).toHaveAttribute('data-state', 'hidden');
  await page.waitForTimeout(1_800);
  expect((await design(page)).player?.ch).toBe(c105);
});

test('Favorites first: favourite channels lead the Live TV category list', async ({ page }) => {
  await boot(page, 'tizen', true);
  const c103 = await indexOfNum(page, 103);
  await page.evaluate((fav) => {
    const r = (window as any).__relayDesign.findRoot((c: any) => c.state && c.state.win);
    r.setState({ favs: { [fav]: 1 } }, () => r.go({ v: 'live', cat: 0 }));
  }, c103);
  const order = () => page.evaluate(() => (window as any).__relayDesign.findRoot((c: any) => c.state && c.state.win).renderVals().liveRows.map((x: any) => x.num));
  await expect.poll(order).toEqual(['103', '101', '102', '104', '105']);
  // On screen too: in the channel list (not the sidebar's Favorite Channels), 103 sits above 101.
  const listOrder = () => page.evaluate(() => Array.from(document.querySelectorAll('[data-screen-label="Main window"] *'))
    .filter((el) => !el.closest('aside') && el.children.length === 0 && /^Fixture 10\d$/.test((el.textContent || '').trim()) && el.getBoundingClientRect().height > 0)
    .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top).map((el) => (el.textContent || '').trim()));
  await expect.poll(async () => (await listOrder()).slice(0, 2)).toEqual(['Fixture 103', 'Fixture 101']);
  // Turned off, the provider's order returns.
  await page.evaluate(() => (window as any).__relayChannelNumber.setFavoritesFirst(false));
  await expect.poll(order).toEqual(['101', '102', '103', '104', '105']);
});

test('webOS: Back (461) closes the player, then leaves the app from Home', async ({ page }) => {
  const cdp = await boot(page, 'webos', true);
  expect(await page.evaluate(() => (window as any).__relayTv.platform())).toBe('webos');
  const c102 = await indexOfNum(page, 102);
  await page.evaluate((i) => (window as any).__relayDesign.findRoot((c: any) => c.state && c.state.win).playChannel(i), c102);
  await expect.poll(async () => (await design(page)).player?.ch).toBe(c102);
  await remote(cdp, 461);
  await expect.poll(async () => (await design(page)).player).toBeNull();
  expect((await design(page)).route).toBe('home');
  expect((await calls(page)).exits).toEqual([]);
  // Channel entry works here too (keyboard digits as on desktop).
  await page.evaluate(() => (window as any).__relayDesign.findRoot((c: any) => c.state && c.state.win).nav('live'));
  await expect.poll(async () => (await design(page)).route).toMatch(LIVE_ROUTE);
  await page.keyboard.type('104');
  await page.keyboard.press('Enter');
  const c104 = await indexOfNum(page, 104);
  await expect.poll(async () => (await design(page)).player?.ch).toBe(c104);
  await remote(cdp, 461); // player
  await expect.poll(async () => (await design(page)).player).toBeNull();
  await remote(cdp, 461); // Live TV -> Home
  await expect.poll(async () => (await design(page)).route).toBe('home');
  await remote(cdp, 461);
  await expect.poll(async () => (await calls(page)).exits).toEqual(['webOS.platformBack']);
});
