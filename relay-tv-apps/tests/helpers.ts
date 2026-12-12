import { expect, type Page } from '@playwright/test';

export type Flow = { name: string; run: (page: Page) => Promise<void> };

/** Collects console errors / page errors so every flow can assert the design ran clean. */
export function collectErrors(page: Page) {
  const errors: string[] = [];
  // The Android emulator reaches the fixture server over plain http from an https page, so the
  // WebView blocks the fixture's sample artwork as mixed content; artwork is cosmetic and real
  // providers serve it over https. Everything else must stay clean.
  const fixtureArt = (text: string) => /\/test-art\/[a-z]+\.svg/.test(text) && /mixed.content/i.test(text);
  page.on('console', (m) => { if (m.type() === 'error' && !fixtureArt(m.text())) errors.push(`console.error: ${m.text()}`); });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('requestfailed', (r) => { const msg = `requestfailed: ${r.url()} (${r.failure()?.errorText})`; if (!fixtureArt(msg)) errors.push(msg); });
  return {
    errors,
    assertClean: () => expect(errors, 'design must run without console/page/network errors').toEqual([]),
  };
}

export const screen = (page: Page, label: string) => page.locator(`[data-screen-label="${label}"]`);

/** Clicks the first element with exact `text` whose top edge is above `maxY` (disambiguates headers
 *  from tab bars). Retries briefly because the design re-renders its header a tick after navigation. */
export async function clickTextAbove(page: Page, text: string, maxY: number, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  let lastSeen = 0;
  while (Date.now() < deadline) {
    const candidates = page.getByText(text, { exact: true });
    lastSeen = await candidates.count();
    for (let i = 0; i < lastSeen; i += 1) {
      const box = await candidates.nth(i).boundingBox();
      if (box && box.y < maxY) { await candidates.nth(i).click(); return; }
    }
    await page.waitForTimeout(100);
  }
  throw new Error(`no visible "${text}" above y=${maxY} within ${timeoutMs}ms (found ${lastSeen})`);
}

export async function percentOf(page: Page, label: string): Promise<number> {
  const text = (await screen(page, label).innerText()).replace(/\s+/g, ' ');
  const m = text.match(/(\d+)\s?%/);
  if (!m) throw new Error(`no percentage in ${label}: ${text.slice(0, 200)}`);
  return Number(m[1]);
}

/** Waits until the viewport size has stopped changing (Android hides its system bars right after
 *  load, which shifts the layout and can make an early tap land on the wrong element). */
export async function settleViewport(page: Page, quietMs = 400, maxMs = 3_000) {
  const start = Date.now();
  let last = await page.evaluate(() => [innerWidth, innerHeight].join('x'));
  let quietSince = Date.now();
  while (Date.now() - start < maxMs) {
    await page.waitForTimeout(100);
    const now = await page.evaluate(() => [innerWidth, innerHeight].join('x'));
    if (now !== last) { last = now; quietSince = Date.now(); }
    else if (Date.now() - quietSince >= quietMs) return;
  }
}

export async function waitForBoot(page: Page) {
  await expect(page.locator('#dc-root')).toBeAttached({ timeout: 20_000 });
  await expect(page.locator('[data-screen-label]').first()).toBeVisible({ timeout: 20_000 });
  await settleViewport(page);
  // Feature flows start from the design's Home; the first-run experience has its own flows.
  await page.evaluate(() => (window as any).__relayOnboarding?.complete('test'));
  await expect(page.locator('#relay-onboarding')).toHaveCount(0);
}

/** Types into a field and then blurs it, so the Android soft keyboard does not stay over the page. */
export async function fillAndBlur(page: Page, locator: ReturnType<Page['locator']>, value: string) {
  await locator.fill(value);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
}
