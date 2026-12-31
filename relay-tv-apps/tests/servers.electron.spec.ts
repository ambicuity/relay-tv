// Plex, Jellyfin and Emby in the desktop app (Mac and Windows share this code): the token stays out of the window.
import { test, expect, _electron as electron } from '@playwright/test';
import { createRequire } from 'node:module';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { screen, waitForBoot } from './helpers';
import { checkLibrary, LABEL, openAdd, playFilm, type Kind } from './server-flow';
// @ts-ignore plain JS config export
import { BASE_URL } from '../playwright.config';

const DESKTOP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'desktop');
const electronBinary: string = createRequire(path.join(DESKTOP_DIR, 'package.json'))('electron');
// RELAY_PACKAGED_APP: see electron.spec.ts. A packaged app only signs in at the real plex.tv, so Plex is left out there.
const PACKAGED_APP = process.env.RELAY_PACKAGED_APP || '';
type W = any;

for (const kind of ['jellyfin', 'emby', 'plex'] as Kind[]) {
  test(`${LABEL[kind]} in the desktop app: added, browsed, played, kept after a restart`, async () => {
    test.skip(kind === 'plex' && !!PACKAGED_APP, 'the packaged app ignores the stand-in for plex.tv');
    if (PACKAGED_APP) test.setTimeout(240_000); // the Intel app is translated while it runs on Apple silicon
    const env = { ...process.env, RELAY_USER_DATA: mkdtempSync(path.join(tmpdir(), 'relay-servers-')), RELAY_PLEX_ACCOUNT: BASE_URL + '/test-plex-account' };
    const start = async () => {
      const app = await electron.launch({ executablePath: PACKAGED_APP || electronBinary, args: PACKAGED_APP ? [] : [DESKTOP_DIR], cwd: DESKTOP_DIR, env });
      const page = await app.firstWindow();
      await page.setViewportSize({ width: 1440, height: 900 });
      await waitForBoot(page);
      return { app, page };
    };
    const first = await start();
    try {
      const { page } = first;
      await openAdd(page);
      const sheet = screen(page, 'Sheet');
      await sheet.getByText(LABEL[kind], { exact: true }).click();
      await sheet.getByText('Continue', { exact: true }).click();
      if (kind !== 'plex') {
        for (const [i, v] of ['Home', `${BASE_URL}/test-${kind}`, 'test-user', 'test-pass'].entries()) await sheet.locator('input').nth(i).fill(v);
        await sheet.getByText('Import', { exact: true }).click();
      }
      await expect(sheet.getByText('Playlist Added', { exact: true })).toBeVisible({ timeout: 20_000 });
      await sheet.getByText('Done', { exact: true }).last().click();
      await checkLibrary(page, kind);
      const shown = await page.evaluate(async () => JSON.stringify([await (window as W).relayShell.catalog.get(), await (window as W).relayShell.provider.status()]));
      expect(shown).not.toMatch(/plex-server-token|jf-token-1|emby-token-1|"refs"/);
    } finally { await first.app.close(); }
    const again = await start();
    try { await checkLibrary(again.page, kind); await playFilm(again.page); } finally { await again.app.close(); }
  });
}
