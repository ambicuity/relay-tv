// Adding a Plex, Jellyfin or Emby playlist through the app's own sheet, shared by the tests of every device.
import { expect, type Page } from '@playwright/test';

export type Kind = 'jellyfin' | 'emby' | 'plex';
export const LABEL: Record<Kind, string> = { jellyfin: 'Jellyfin', emby: 'Emby', plex: 'Plex' };
export const SERVER: Record<Kind, string> = { jellyfin: 'Attic Jellyfin', emby: 'Attic Emby', plex: 'Living Room Plex' };
type W = any;

/** Points Plex's sign-in at the test server; `two`: an account with two servers. */
export async function usePlexFixture(page: Page, two = false) {
  await page.addInitScript((path) => { (window as W).__relayPlexAccount = location.origin + path; }, two ? '/test-plex-account2' : '/test-plex-account');
}
export const openAdd = (page: Page) => page.evaluate(() => (window as W).__relayDesign.findRoot((c: any) => typeof c.openAdd === 'function').openAdd());

/** The library, a film and an episode of the connected server, and what it says about the account. */
export async function checkLibrary(page: Page, kind: Kind) {
  await page.waitForFunction(() => (window as W).__relayLive?.movies?.length === 451, null, { timeout: 8_000 });
  const seen = await page.evaluate(async () => {
    const w = window as W, L = w.__relayLive, provider = w.relayShell.provider, film = L.movies.find((m: any) => /Harbor Lights/.test(m.title));
    const series = await w.relayShell.series.get(L.series[0].sid), info = await w.relayShell.vod.get(film.sid), account = await provider.account();
    const url = w.relayShell.media?.streamUrl ? await w.relayShell.media.streamUrl('movie', film.sid, film.ext) : w.relayShell.streamUrl('movie', film.sid, film.ext);
    const art = new Image(); art.src = w.__relayArtUrl(film.icon); // as the app shows it
    await art.decode();
    // The Keychain's stand-in in a browser holds the sign-in; nothing else may.
    const saved = Object.keys(localStorage).filter((k) => !k.startsWith('relay.secret.')).map((k) => localStorage.getItem(k)).join('\n');
    return { counts: L.counts, seasons: series.seasons.map((s: any) => s.episodes.length), length: info.info.durationSecs, type: account.typeLabel, server: account.server, url, artWidth: art.naturalWidth, saved };
  });
  expect(seen).toMatchObject({ counts: { live: '0', movies: '451', series: '1' }, seasons: [2, 1], length: 120, type: LABEL[kind], server: SERVER[kind] });
  expect(seen.artWidth).toBeGreaterThan(0);
  expect(seen.saved).not.toMatch(/plex-server-token|jf-token-1|emby-token-1|test-pass/);
}
/** Opens the player on a film, in any of the designs. */
export async function openFilm(page: Page, name: string) {
  await page.waitForFunction(() => !!(window as W).__relayPlayer?.design()); // after a restart the saved library is there before the screen
  await page.evaluate((title) => {
    const w = window as W, film = w.__relayLive.movies.find((m: any) => m.title.startsWith(title));
    w.__relayPlayer.design().setState({ player: { live: false, kind: 'movie', title: film.title, sid: film.sid, ext: film.ext, sub: 'Movie' }, paused: false, vodPct: 0 });
  }, name);
}
/** Plays a film for real: the picture must move. */
export async function playFilm(page: Page) {
  await openFilm(page, 'Harbor Lights');
  await expect.poll(() => page.evaluate(() => document.querySelector('video')?.currentTime ?? 0), { timeout: 30_000 }).toBeGreaterThan(0.5);
}
