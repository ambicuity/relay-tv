import { expect, type Page } from '@playwright/test';
import type { Flow } from '../helpers';

// Profiles (shell/profiles.js + profiles-ui.js), the same on every app: up to four, Who's watching at
// launch, Add / Edit, children's profile, profile lock with a 4-digit PIN, and Delete.
const layer = (page: Page) => page.locator('#relay-profiles');
const tile = (page: Page, name: string) => layer(page).locator('.rpf-tile', { hasText: name });

async function addProfile(page: Page, name: string, opts: { kids?: boolean } = {}) {
  await layer(page).locator('.rpf-add').click();
  await expect(layer(page).getByText('Add Profile', { exact: true }).first()).toBeVisible();
  await layer(page).locator('.rpf-input').fill(name);
  if (opts.kids) await layer(page).getByRole('switch', { name: /Children/ }).click();
  await layer(page).getByRole('button', { name: 'Save' }).click();
  await expect(tile(page, name)).toBeVisible();
}
async function typePin(page: Page, pin: string) {
  for (const d of pin) await layer(page).locator('.rpf-key', { hasText: new RegExp(`^${d}$`) }).click();
}
/** A fresh app start (the session marker that skips Who's watching after a profile switch is cleared). */
async function relaunch(page: Page) {
  await page.evaluate(() => sessionStorage.clear());
  await page.reload();
  await expect(page.locator('#dc-root')).toBeAttached({ timeout: 20_000 });
}

export const profileFlows: Flow[] = [
  { name: 'profiles: up to four, Who’s watching at launch, each profile keeps its own Continue Watching', run: async (page) => {
    await page.evaluate(() => (window as any).__relayProfilesUI.manage());
    await expect(layer(page).getByText('Manage Profiles')).toBeVisible();
    await addProfile(page, 'Ankur');
    await addProfile(page, 'Junior', { kids: true });
    await addProfile(page, 'Guest');
    await expect(layer(page).locator('.rpf-add'), 'the fifth profile cannot be added').toHaveCount(0);
    await layer(page).getByRole('button', { name: 'Done' }).click();
    await expect(layer(page)).toHaveCount(0);
    // The first profile's data stays where it was (restored afterwards: Android keeps app data between tests).
    const original = await page.evaluate(() => localStorage.getItem('relay.progress.v1'));
    await page.evaluate(() => localStorage.setItem('relay.progress.v1', '{"mine":1}'));
    await relaunch(page);
    await expect(layer(page).getByText('Who’s watching?')).toBeVisible({ timeout: 10_000 });
    await expect(layer(page).locator('.rpf-tile:not(.rpf-add)')).toHaveCount(4);
    await expect(layer(page).getByRole('button', { name: /Junior, children’s profile/ })).toBeVisible();
    await tile(page, 'Junior').click();
    await expect.poll(() => page.evaluate(() => (window as any).__relayProfiles?.active().name).catch(() => null), { timeout: 20_000 }).toBe('Junior');
    await page.waitForTimeout(1500);
    await expect(layer(page), 'switching profile is not a new launch: no second Who’s watching').toHaveCount(0);
    const state = await page.evaluate(() => { const P = (window as any).__relayProfiles; return { name: P.active().name, kids: P.isKids(), progress: localStorage.getItem('relay.progress.v1') }; });
    expect(state).toEqual({ name: 'Junior', kids: true, progress: null });
    await page.evaluate(() => (window as any).__relayProfilesUI.open());
    await tile(page, 'Me').click();
    await expect(page.locator('#dc-root')).toBeAttached({ timeout: 20_000 });
    await expect.poll(() => page.evaluate(() => (window as any).__relayProfiles.active().name).catch(() => null)).toBe('Me');
    expect(await page.evaluate(() => localStorage.getItem('relay.progress.v1'))).toBe('{"mine":1}');
    await page.evaluate((value) => {
      const P = (window as any).__relayProfiles;
      P.list().filter((p: any) => p.id !== P.active().id).forEach((p: any) => P.remove(p.id));
      if (value === null) localStorage.removeItem('relay.progress.v1'); else localStorage.setItem('relay.progress.v1', value);
    }, original);
  } },
  { name: 'profiles: a profile lock asks for the 4-digit PIN, wrong PINs are refused, and the profile can be deleted', run: async (page) => {
    await page.evaluate(() => (window as any).__relayProfilesUI.manage());
    await addProfile(page, 'Private');
    await tile(page, 'Private').click();
    await expect(layer(page).getByText('Edit Profile', { exact: true })).toBeVisible();
    await layer(page).getByRole('button', { name: /Profile Lock/ }).click();
    await layer(page).getByRole('button', { name: 'Create a Profile Lock' }).click();
    await typePin(page, '2580');
    await expect(layer(page).getByText('Enter the PIN again to confirm.')).toBeVisible();
    await typePin(page, '1111');
    await expect(layer(page).getByText('The PINs don’t match. Try again.')).toBeVisible();
    await typePin(page, '2580');
    await expect(layer(page).getByText('Edit Profile', { exact: true })).toBeVisible();
    await expect(layer(page).getByText(/On · a 4-digit PIN/)).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem('relay.profiles.v1')!.includes('2580')), 'the PIN is never stored').toBe(false);
    await layer(page).getByRole('button', { name: 'Cancel' }).click();
    await layer(page).getByRole('button', { name: 'Done' }).click();
    // Opening the locked profile.
    await relaunch(page);
    await expect(layer(page).getByRole('button', { name: /Private, locked/ })).toBeVisible({ timeout: 10_000 });
    await tile(page, 'Private').click();
    await expect(layer(page).getByText('Enter your PIN to access this profile.')).toBeVisible();
    await typePin(page, '1234');
    await expect(layer(page).getByText('Incorrect PIN. Try again.')).toBeVisible();
    await page.keyboard.type('2580'); // keyboard and remote number keys work too
    await expect(page.locator('#dc-root')).toBeAttached({ timeout: 20_000 });
    await expect.poll(() => page.evaluate(() => (window as any).__relayProfiles?.active().name).catch(() => null), { timeout: 15_000 }).toBe('Private');
    // Delete it (from Manage Profiles, with its PIN), back to one profile: no picker at launch.
    await page.waitForTimeout(1000);
    await page.evaluate(() => (window as any).__relayProfilesUI.open());
    await layer(page).getByRole('button', { name: 'Manage Profiles' }).click();
    await tile(page, 'Private').click();
    await layer(page).getByRole('button', { name: 'Delete Profile' }).click();
    await typePin(page, '2580');
    await expect(layer(page).getByText('Delete “Private”?')).toBeVisible();
    await layer(page).getByRole('button', { name: 'Delete Profile' }).click();
    await expect(page.locator('#dc-root')).toBeAttached({ timeout: 20_000 });
    await expect.poll(() => page.evaluate(() => (window as any).__relayProfiles?.list().length).catch(() => null), { timeout: 15_000 }).toBe(1);
    await relaunch(page);
    await page.waitForTimeout(1500);
    await expect(layer(page), 'one profile: no Who’s watching').toHaveCount(0);
  } },
];

/** Settings ▸ Profiles: Switch profile opens Who's watching, Manage profiles opens the editor. */
export function settingsEntryFlow(kind: 'desktop' | 'mobile'): Flow {
  return { name: 'profiles: Settings has Switch profile and Manage profiles', run: async (page) => {
    if (kind === 'desktop') {
      // The app's own Settings window (shell/desktop-features.js) runs in the Mac/Windows/TV apps only.
      if (!(await page.evaluate(() => (window as any).relayShell?.kind === 'electron'))) return;
      await page.keyboard.press('Meta+,');
      await expect(page.locator('[data-screen-label="Settings window"]')).toBeVisible();
    } else {
      await page.locator('[style*="icons/settings.svg"]').first().click();
      await expect(page.locator('[data-screen-label="Settings"]')).toBeVisible();
    }
    await expect(page.getByText('Manage profiles', { exact: true })).toBeVisible();
    await page.getByText('Switch profile', { exact: true }).click();
    await expect(layer(page).getByText('Who’s watching?')).toBeVisible();
    await layer(page).getByRole('button', { name: 'Cancel' }).click();
    await expect(layer(page)).toHaveCount(0);
  } };
}
