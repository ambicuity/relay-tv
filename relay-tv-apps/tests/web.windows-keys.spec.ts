// Verifies the Windows keyboard remap in shell/desktop-shell.js by emulating a
// non-mac platform in Chromium: Ctrl→⌘, Ctrl+Shift→⌃⌘, Ctrl+Alt→⌥⌘, while
// ordinary editing shortcuts in text fields keep their default behaviour.
import { test, expect } from '@playwright/test';
import { collectErrors, waitForBoot, screen } from './helpers';

test.describe('Relay TV desktop design — Windows shortcut remap (emulated platform)', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { get: () => 'Win32' }));
  });

  test('Ctrl+1–6 / Ctrl+, / Ctrl+N / Ctrl+[ ] behave like the ⌘ shortcuts', async ({ page }) => {
    const errs = collectErrors(page);
    await page.goto('/desktop/index.html');
    await waitForBoot(page);
    await page.keyboard.press('Control+2'); await expect(screen(page, 'Live TV')).toBeVisible();
    await page.keyboard.press('Control+3'); await expect(screen(page, 'TV Guide')).toBeVisible();
    await page.keyboard.press('Control+['); await expect(screen(page, 'Live TV')).toBeVisible();
    await page.keyboard.press('Control+]'); await expect(screen(page, 'TV Guide')).toBeVisible();
    await page.keyboard.press('Control+,'); await expect(screen(page, 'Settings window')).toBeVisible();
    await page.keyboard.press('Control+w'); await expect(screen(page, 'Settings window')).toHaveCount(0);
    await page.keyboard.press('Control+n'); await expect(screen(page, 'Sheet')).toBeVisible();
    await page.keyboard.press('Escape'); await expect(screen(page, 'Sheet')).toHaveCount(0);
    await page.keyboard.press('Control+1'); await expect(screen(page, 'Home')).toBeVisible();
    errs.assertClean();
  });

  test('Ctrl+Shift+S toggles the sidebar, Ctrl+Alt+I the Customize inspector, Ctrl+Shift+F full screen', async ({ page }) => {
    await page.goto('/desktop/index.html');
    await waitForBoot(page);
    const aside = screen(page, 'Main window').locator('aside').first();
    await page.keyboard.press('Control+Shift+s');
    await expect.poll(() => aside.evaluate((el) => getComputedStyle(el).opacity)).toBe('0');
    await page.keyboard.press('Control+Shift+s');
    await expect.poll(() => aside.evaluate((el) => getComputedStyle(el).opacity)).toBe('1');
    await page.keyboard.press('Control+Alt+i'); await expect(screen(page, 'Customize inspector')).toBeVisible();
    await page.keyboard.press('Control+Alt+i'); await expect(screen(page, 'Customize inspector')).toHaveCount(0);
    const win = screen(page, 'Main window');
    const normal = (await win.boundingBox())!;
    await page.keyboard.press('Control+Shift+f');
    await expect.poll(async () => (await win.boundingBox())!.width).toBeGreaterThan(normal.width + 20);
    await page.keyboard.press('Escape');
  });

  test('Ctrl+A / Ctrl+C / Ctrl+V in the search field are left to the browser (not remapped)', async ({ page }) => {
    await page.goto('/desktop/index.html');
    await waitForBoot(page);
    await page.keyboard.press('Control+f');
    const input = page.locator('input[placeholder="Search"]');
    await expect(input).toBeFocused();
    await page.keyboard.type('neon');
    // The remap must not cancel editing shortcuts (the host OS/browser owns their default action),
    // and the typed text must survive them.
    const prevented = await page.evaluate(() => {
      const keys = ['a', 'c', 'v', 'x', 'z'];
      const out: Record<string, boolean> = {};
      const el = document.activeElement as HTMLElement;
      for (const key of keys) {
        const ev = new KeyboardEvent('keydown', { key, code: 'Key' + key.toUpperCase(), ctrlKey: true, bubbles: true, cancelable: true });
        el.dispatchEvent(ev);
        out[key] = ev.defaultPrevented;
      }
      return out;
    });
    expect(prevented).toEqual({ a: false, c: false, v: false, x: false, z: false });
    await expect(input).toHaveValue('neon');
    await expect(screen(page, 'Search')).toBeVisible();
  });
});
