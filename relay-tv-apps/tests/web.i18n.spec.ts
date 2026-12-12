// Interface language + right-to-left (shell/i18n.js) and the player's Sleep tab on both web bundles,
// with the fixture provider. Needs shell/i18n.js injected before onboarding.js and player-ui.js.
// The fixture serves no media bytes, so these tests exercise labels, direction and timer state.
import { test, expect, type Page } from '@playwright/test';
import { screen, waitForBoot } from './helpers';

const LOCALE_KEY = 'relay.locale.v1';

async function presetLocale(page: Page, code: string) {
  await page.addInitScript(([key, value]) => { try { localStorage.setItem(key, value); } catch (e) { /* storage blocked */ } }, [LOCALE_KEY, code]);
}
async function expectI18n(page: Page) {
  const loaded = await page.evaluate(() => typeof (window as any).__relayI18n?.t === 'function');
  expect(loaded, 'shell/i18n.js must be injected before onboarding.js and player-ui.js').toBe(true);
}
async function connectFixture(page: Page, layout: 'desktop' | 'mobile') {
  await page.goto(`/${layout}/index.html`);
  await waitForBoot(page);
  await page.evaluate(async () => { await (window as any).relayShell.provider.connect({ name: 'I18n Fixture', url: new URL('/test-provider', location.href).href, user: 'test-user', pass: 'test-pass' }); });
  await page.reload();
  await page.waitForFunction(() => (window as any).__relayLive?.playlist?.name === 'I18n Fixture');
  await waitForBoot(page);
  await expectI18n(page);
}
async function playFirstMovie(page: Page) {
  await page.evaluate(() => {
    const r = (window as any).__relayDesign.findRoot((c: any) => typeof c.openAdd === 'function');
    const L = (window as any).__relayLive;
    r.setState({ player: { live: false, title: L.movies[0].title, kind: 'movie', sid: L.movies[0].sid, ext: L.movies[0].ext }, paused: false, vodPct: 0, streamErr: false });
  });
}
const sleepSnapshot = (page: Page) => page.evaluate(() => (window as any).__relaySleepTimer.snapshot());

test.afterEach(async ({ page }) => {
  await page.evaluate(() => { (window as any).__relaySleepTimer?.cancel(); (window as any).__relayI18n?.setLocale(null); }).catch(() => {});
});

test.describe('interface language — first run', () => {
  test('the welcome step offers every language and re-renders right-to-left for Arabic', async ({ page }) => {
    await page.goto(`/${test.info().project.name === 'web-mobile' ? 'mobile' : 'desktop'}/index.html`);
    const overlay = page.locator('#relay-onboarding');
    await expect(overlay).toBeVisible({ timeout: 20_000 });
    await expectI18n(page);
    await expect(overlay.locator('.ob-langs button.ob-lang')).toHaveCount(7);
    await overlay.locator('button.ob-lang[lang="ar"]').click();
    await expect(overlay).toHaveAttribute('dir', 'rtl');
    await expect(overlay).toHaveAttribute('lang', 'ar');
    await expect(overlay.locator('h1')).toHaveText('مرحبًا بك في Relay TV');
    await expect(overlay.locator('button.ob-primary')).toHaveText('ابدأ');
    expect(await page.evaluate((k) => localStorage.getItem(k), LOCALE_KEY)).toBe('ar');
    await overlay.locator('button.ob-lang[lang="es"]').click();
    await expect(overlay).toHaveAttribute('dir', 'ltr');
    await expect(overlay.locator('h1')).toHaveText('Te damos la bienvenida a Relay TV');
    // The next step stays in the chosen language.
    await overlay.locator('button.ob-primary').click();
    await expect(overlay.locator('h1')).toHaveText('Añade tu primera lista');
  });
});

test.describe('interface language — desktop player', () => {
  test.skip(({ isMobile }) => !!isMobile, 'desktop bundle');

  test('Arabic mirrors the overlay, keeps the timeline LTR, and the Sleep tab sets a 15 min timer with a cluster pill', async ({ page }) => {
    await presetLocale(page, 'ar');
    await connectFixture(page, 'desktop');
    await playFirstMovie(page);
    const player = screen(page, 'Player');
    await expect(player).toBeVisible();
    const overlay = player.locator('.rp-root.rp-desktop');
    await expect(overlay).toHaveAttribute('dir', 'rtl');
    await expect(overlay).toHaveAttribute('lang', 'ar');
    await expect(player.locator('.rp-seek-tip')).toHaveAttribute('dir', 'ltr');
    await page.mouse.move(700, 450);
    const cluster = player.locator('.rp-cluster.rp-extras');
    await expect(cluster.locator('[title="قفل عناصر التحكم (L)"]')).toBeVisible();
    await cluster.locator('[title="إعدادات المشغّل"]').click();
    const panel = player.locator('.rp-panel');
    await expect(panel).toBeVisible();
    // The side sheet moves to the inline end (left) in RTL.
    const panelBox = (await panel.boundingBox())!, playerBox = (await player.boundingBox())!;
    expect(panelBox.x - playerBox.x).toBeLessThan(playerBox.width / 2);
    await panel.locator('.rp-tab[data-tab="sleep"]').click();
    await expect(panel.locator('.rp-tab[data-tab="sleep"]')).toHaveText('المؤقّت');
    await panel.locator('[data-sleep="15"]').click();
    await expect(panel.locator('[data-sleep="15"]')).toHaveClass(/rp-on/);
    await expect(panel.locator('.rp-sleep-status')).toContainText('سيتوقف التشغيل بعد');
    expect((await sleepSnapshot(page)).minutes).toBe(15);
    const pill = cluster.locator('.rp-sleep-ind');
    await expect(pill).toHaveAttribute('title', /^مؤقّت الإيقاف: متبقٍّ 1[45]:\d\d$/);
    await expect(pill.locator('span')).toHaveAttribute('dir', 'ltr');
    // Off cancels; the pill goes away.
    await panel.locator('[data-sleep="off"]').click();
    expect((await sleepSnapshot(page)).active).toBe(false);
    await expect(pill).toHaveCount(0);
  });

  test('Spanish at runtime: labels switch in place and the direction is LTR again', async ({ page }) => {
    await presetLocale(page, 'ar');
    await connectFixture(page, 'desktop');
    await playFirstMovie(page);
    const player = screen(page, 'Player');
    await expect(player.locator('.rp-root.rp-desktop')).toHaveAttribute('dir', 'rtl');
    await page.evaluate(() => (window as any).__relayI18n.setLocale('es'));
    await expect(player.locator('.rp-root.rp-desktop')).toHaveAttribute('dir', 'ltr');
    await page.mouse.move(700, 450);
    const cluster = player.locator('.rp-cluster.rp-extras');
    await expect(cluster.locator('[title="Bloquear controles (L)"]')).toBeVisible();
    await page.evaluate(() => (window as any).__relayPlayerUI.open('sleep'));
    const panel = player.locator('.rp-panel');
    await expect(panel.locator('.rp-tab[data-tab="sleep"]')).toHaveText('Temporizador');
    await expect(panel.locator('[data-sleep="eoe"]')).toHaveText('Fin del episodio');
    await panel.locator('[data-sleep="eoe"]').click();
    expect((await sleepSnapshot(page)).endOfEpisode).toBe(true);
    await expect(cluster.locator('.rp-sleep-ind')).toHaveAttribute('title', 'Temporizador: se detiene al terminar este título');
  });
});

test.describe('interface language — mobile player', () => {
  test.skip(({ isMobile }) => !isMobile, 'mobile bundle');

  test('Hebrew portrait player: overlay RTL, scrubber LTR, Sleep tab sets 15 min and shows the pill', async ({ page }) => {
    await presetLocale(page, 'he');
    await connectFixture(page, 'mobile');
    await playFirstMovie(page);
    const player = screen(page, 'Player');
    await expect(player).toBeVisible();
    const overlay = player.locator('.rp-root.rp-portrait');
    await expect(overlay).toHaveAttribute('dir', 'rtl');
    await expect(player.locator('.rp-scrub')).toHaveAttribute('dir', 'ltr');
    await player.locator('.rp-cluster.rp-extras [title="הגדרות הנגן"]').click();
    const panel = player.locator('.rp-panel');
    await expect(panel).toBeVisible();
    await panel.locator('.rp-tab[data-tab="sleep"]').click();
    await panel.locator('[data-sleep="15"]').click();
    expect((await sleepSnapshot(page)).minutes).toBe(15);
    await expect(player.locator('.rp-cluster.rp-extras .rp-sleep-ind')).toBeVisible();
    await expect(panel.locator('.rp-sleep-status')).toContainText('הניגון ייעצר בעוד');
  });

  test('Spanish landscape player: the Sleep tab and pill work in full screen too', async ({ page }) => {
    await presetLocale(page, 'es');
    await connectFixture(page, 'mobile');
    await playFirstMovie(page);
    const player = screen(page, 'Player');
    await expect(player).toBeVisible();
    await player.getByText('Full Screen', { exact: true }).click();
    const land = screen(page, 'Landscape player');
    await expect(land.locator('.rp-root.rp-landscape')).toHaveAttribute('dir', 'ltr');
    await page.evaluate(() => { (window as any).__relaySleepTimer.set(30); const r = (window as any).__relayDesign.findRoot((c: any) => typeof c.openAdd === 'function'); r.setState({ landCtl: true }); });
    const pill = land.locator('.rp-cluster.rp-extras .rp-sleep-ind');
    await expect(pill).toHaveAttribute('title', /^Temporizador: quedan (30:00|29:\d\d)$/);
    await pill.click();
    await expect(land.locator('.rp-panel [data-sleep="30"]')).toHaveClass(/rp-on/);
  });
});
