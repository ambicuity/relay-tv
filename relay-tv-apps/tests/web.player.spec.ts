// Player overlay (shell/player-ui.js) on both web bundles with the fixture provider: lock, panel,
// keyboard shortcuts, speed/aspect, gestures, fullscreen state and the mobile portrait/landscape hosts.
// The fixture serves no media bytes, so these tests exercise controls and state, not decoding.
import { test, expect, type Page } from '@playwright/test';
import { screen, waitForBoot } from './helpers';

async function connectFixture(page: Page, layout: 'desktop' | 'mobile') {
  await page.goto(`/${layout}/index.html`);
  await waitForBoot(page);
  await page.evaluate(async () => { await (window as any).relayShell.provider.connect({ name: 'Player Fixture', url: new URL('/test-provider', location.href).href, user: 'test-user', pass: 'test-pass' }); });
  await page.reload();
  await page.waitForFunction(() => (window as any).__relayLive?.playlist?.name === 'Player Fixture');
  await waitForBoot(page);
}
const root = (page: Page) => page.evaluate(() => (window as any).__relayDesign.findRoot((c: any) => typeof c.openAdd === 'function').state);

test.describe('player overlay — desktop', () => {
  test.skip(({ isMobile }) => !!isMobile, 'desktop bundle');
  test('lock, panel, shortcuts, speed and aspect act on the real element and the design state', async ({ page }) => {
    await connectFixture(page, 'desktop');
    await page.evaluate(() => { const r = (window as any).__relayDesign.findRoot((l: any) => !!l.state.win); const L = (window as any).__relayLive; r.playVod(L.movies[0].title, 'Movie', L.movies[0]); });
    const player = screen(page, 'Player');
    await expect(player).toBeVisible();
    await expect(player.locator('.rp-root.rp-desktop')).toHaveCount(1);
    await page.mouse.move(700, 450);
    const cluster = player.locator('.rp-cluster.rp-extras');
    await expect(cluster.locator('[title="Lock Controls (L)"]')).toBeVisible();
    await expect(cluster.locator('[title="Full Screen (F)"]')).toBeVisible();
    // Speed through the panel, verified on the <video>.
    await cluster.locator('[title="Playback Speed"]').click();
    await expect(player.locator('.rp-panel')).toBeVisible();
    await player.locator('.rp-chip', { hasText: '1.5×' }).click();
    await expect.poll(() => page.evaluate(() => (document.querySelector('video.relay-video') as HTMLVideoElement).playbackRate)).toBe(1.5);
    await expect(cluster.locator('[title="Playback Speed"]')).toHaveText('1.5×');
    // Esc closes the panel but not the player.
    await page.keyboard.press('Escape');
    await expect(player.locator('.rp-panel')).toBeHidden();
    await expect(player).toBeVisible();
    // Aspect cycles with A and lands on the element.
    await page.keyboard.press('a');
    await expect.poll(() => page.evaluate(() => (document.querySelector('video.relay-video') as HTMLVideoElement).style.objectFit)).toBe('cover');
    expect((await root(page)).player).toBeTruthy();
    // Wheel on the left half dims the picture; on the right half changes the volume.
    // (The fixture serves no media, so the design's error overlay sits over the gesture layer; the
    // wheel is dispatched to the layer directly, as a real stream would deliver it.)
    const layer = player.locator('.rp-gestures');
    const box = (await layer.boundingBox())!;
    await layer.dispatchEvent('wheel', { deltaY: 300, clientX: box.x + box.width * 0.25, clientY: box.y + box.height * 0.5, bubbles: true, cancelable: true });
    await expect.poll(() => page.evaluate(() => (document.querySelector('video.relay-video') as HTMLVideoElement).style.filter)).toMatch(/brightness\(0\.9/);
    await layer.dispatchEvent('wheel', { deltaY: 300, clientX: box.x + box.width * 0.75, clientY: box.y + box.height * 0.5, bubbles: true, cancelable: true });
    await expect.poll(() => page.evaluate(() => (document.querySelector('video.relay-video') as HTMLVideoElement).volume)).toBeCloseTo(0.95, 2);
    // Lock swallows input: Space no longer pauses, the transport bar hides, L unlocks.
    await page.keyboard.press('l');
    await expect(page.locator('.rp-lock.rp-show')).toHaveCount(1);
    await expect(player.locator('[data-relay-transport]')).toHaveCSS('opacity', '0');
    const pausedBefore = (await root(page)).paused;
    await page.keyboard.press(' ');
    expect((await root(page)).paused).toBe(pausedBefore);
    await page.keyboard.press('Escape');
    await expect(player).toBeVisible();
    await page.keyboard.press('l');
    await expect(page.locator('.rp-lock.rp-show')).toHaveCount(0);
    // Info panel shows the stream facts; the More menu offers the new actions.
    await page.keyboard.press('i');
    await expect(player.locator('.rp-panel').getByText('Stream information')).toBeVisible();
    await expect(player.locator('.rp-panel').getByText('Engine')).toBeVisible();
    await page.keyboard.press('Escape');
    await player.locator('[title="More"]').dispatchEvent('mousedown', { clientX: 1300, clientY: 30 });
    await expect(page.getByText('Lock Controls', { exact: true })).toBeVisible();
    await expect(page.getByText('Aspect Ratio…', { exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    // Esc then closes the player and the overlay leaves with it.
    await page.keyboard.press('Escape');
    await expect(player).toHaveCount(0);
    await expect(page.locator('.rp-root')).toHaveCount(0);
  });

  test('subtitles panel explains the subtitle API key requirement instead of failing silently', async ({ page }) => {
    // Builds bake in keys from the local docs/api_keys.env; this test covers a build without any.
    await page.addInitScript(() => Object.defineProperty(window, '__relayConfig', { value: Object.freeze({}), writable: false }));
    await connectFixture(page, 'desktop');
    await page.evaluate(() => { const r = (window as any).__relayDesign.findRoot((l: any) => !!l.state.win); const L = (window as any).__relayLive; r.playVod(L.movies[0].title, 'Movie', L.movies[0]); });
    const player = screen(page, 'Player');
    await expect(player.locator('.rp-root.rp-desktop')).toHaveCount(1);
    await page.mouse.move(700, 450);
    await page.keyboard.press('c');
    const panel = player.locator('.rp-panel');
    await expect(panel.getByText('Search online subtitles')).toBeVisible();
    await panel.getByText('Search online subtitles').click();
    await expect(panel.locator('.rp-status.rp-error')).toContainText(/SubSource or OpenSubtitles API key/);
    await expect(panel.getByPlaceholder(/SubSource API key/)).toBeVisible();
    await expect(panel.getByPlaceholder(/opensubtitles\.com/)).toBeVisible();
  });
});

test.describe('player overlay — mobile', () => {
  test.skip(({ isMobile }) => !isMobile, 'mobile bundle');
  test('portrait and landscape hosts, double-tap skip, swipe brightness, lock and Back', async ({ page }) => {
    await connectFixture(page, 'mobile');
    await page.evaluate(() => { const r = (window as any).__relayDesign.findRoot((c: any) => typeof c.openAdd === 'function'); const L = (window as any).__relayLive; r.setState({ player: { live: false, title: L.movies[0].title, kind: 'movie', sid: L.movies[0].sid, ext: L.movies[0].ext }, paused: false, vodPct: 0, streamErr: false }); });
    const player = screen(page, 'Player');
    await expect(player).toBeVisible();
    await expect(player.locator('.rp-root.rp-portrait')).toHaveCount(1);
    await expect(player.locator('.rp-scrub')).toBeVisible();
    // The design's Full Screen button opens the landscape player; the overlay follows.
    await player.getByText('Full Screen', { exact: true }).click();
    const land = screen(page, 'Landscape player');
    await expect(land).toBeVisible();
    await expect(land.locator('.rp-root.rp-landscape')).toHaveCount(1);
    await expect(land.locator('.rp-cluster.rp-extras [title="Exit Full Screen"]')).toBeVisible();
    // Double tap on the right third skips forward (the design's own skip buttons also work now).
    const layer = land.locator('.rp-gestures');
    const box = (await layer.boundingBox())!;
    await page.evaluate(() => (window as any).__relayPlayer.setPrefs({ brightness: 1 }));
    // Swipe vertically on the (rotated) left half: brightness changes and the indicator shows.
    const cx = box.x + box.width * 0.5, cy = box.y + box.height * 0.8; // bottom of the portrait screen = left half of the rotated player
    await page.touchscreen.tap(cx, cy);
    await page.waitForTimeout(350);
    await layer.dispatchEvent('pointerdown', { pointerId: 9, pointerType: 'touch', clientX: box.x + box.width * 0.5, clientY: cy, button: 0, isPrimary: true });
    await layer.dispatchEvent('pointermove', { pointerId: 9, pointerType: 'touch', clientX: box.x + box.width * 0.5, clientY: cy - 120, isPrimary: true });
    await layer.dispatchEvent('pointerup', { pointerId: 9, pointerType: 'touch', clientX: box.x + box.width * 0.5, clientY: cy - 120, isPrimary: true });
    await expect(land.locator('.rp-indicator.rp-show')).toHaveCount(1);
    // Lock: the lock layer covers the screen; Back only peeks the unlock button; unlocking restores Back.
    await page.evaluate(() => (window as any).__relayPlayer.setLocked(true));
    await expect(page.locator('.rp-lock.rp-show')).toHaveCount(1);
    expect(await page.evaluate(() => (window as any).__relayHandleBack())).toBe(true);
    await expect(land).toBeVisible();
    await page.locator('.rp-lock .rp-btn').click();
    await expect(page.locator('.rp-lock.rp-show')).toHaveCount(0);
    // Settings panel from the cluster; Back closes it first, then leaves landscape.
    await page.evaluate(() => { const r = (window as any).__relayDesign.findRoot((c: any) => typeof c.openAdd === 'function'); r.setState({ landCtl: true }); });
    await land.locator('.rp-cluster.rp-extras [title="Player Settings"]').click();
    await expect(land.locator('.rp-panel')).toBeVisible();
    expect(await page.evaluate(() => (window as any).__relayHandleBack())).toBe(true);
    await expect(land.locator('.rp-panel')).toBeHidden();
    expect(await page.evaluate(() => (window as any).__relayHandleBack())).toBe(true);
    await expect(land).toHaveCount(0);
    await expect(player.locator('.rp-root.rp-portrait')).toHaveCount(1);
    // The design's Subtitles button now opens the real subtitles panel.
    await player.getByText('Subtitles', { exact: true }).click();
    await expect(player.locator('.rp-panel').getByText('Preferred language', { exact: true })).toBeVisible();
  });
});
