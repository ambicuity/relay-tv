// Plex, Jellyfin and Emby inside the Android app: its own HTTP (CapacitorHttp), account storage and player,
// against the stand-in servers of the Playwright web server (10.0.2.2 from an emulator).
// Needs ANDROID_TESTS=1 and an emulator with the debug APK. RELAY_ANDROID_TV=1: the app runs as on a TV.
import { test, expect, _android as android, type AndroidDevice, type Page } from '@playwright/test';
import { waitForBoot } from './helpers';
import { checkLibrary, LABEL, openFilm, type Kind } from './server-flow';

const PKG = process.env.RELAY_ANDROID_PKG || 'com.relaytv.mobile';
const HOST = `http://10.0.2.2:${Number(process.env.RELAY_PW_PORT || 4173)}`;
type W = any;

test.describe('media servers in the Android app', () => {
  test.skip(process.env.ANDROID_TESTS !== '1', 'set ANDROID_TESTS=1 with an emulator running the debug APK');
  let device: AndroidDevice, page: Page;
  const launch = async () => {
    await device.shell(`am force-stop ${PKG}`);
    await new Promise((resolve) => setTimeout(resolve, 1_500)); // or the closing app's page is found
    await device.shell(`am start -n ${PKG}/com.relaytv.mobile.MainActivity ${process.env.RELAY_ANDROID_TV === '1' ? '--ez relay.forceTv true' : ''}`);
    page = await (await device.webView({ pkg: PKG })).page();
    await waitForBoot(page);
  };
  test.beforeAll(async () => {
    const found = (await android.devices()).find((d) => d.serial().startsWith('emulator-')); // never someone's real TV
    if (!found) throw new Error('No emulator is running.');
    device = found;
    await device.shell(`pm clear ${PKG}`);
  });
  test.afterAll(async () => { await device?.close(); });

  for (const kind of ['jellyfin', 'emby', 'plex'] as Kind[]) {
    test(`${LABEL[kind]}: signs in, imports, plays and is kept after a restart`, async () => {
      await launch();
      const line = await page.evaluate(async ([k, host]) => {
        const w = window as W;
        w.__relayOnboarding?.complete?.('test');
        let input: any = { type: k, name: 'Home', url: `${host}/test-${k}`, user: 'test-user', pass: 'test-pass' };
        if (k === 'plex') {
          // The address of plex.tv is only replaceable before the page starts: a second runtime signs in, its session is used.
          const http = w.Capacitor.registerPlugin('CapacitorHttp'), S = w.RelayMediaServer, client = S.createClient({ send: S.nativeSend(http), plexAccount: `${host}/test-plex-account` });
          const start = await client.plexStart();
          let answer: any;
          do { answer = await client.plexPoll(start.id); } while (!answer.ready);
          input = S.connectionOf(await client.signIn({ type: 'plex', pin: start.id, server: answer.servers[0].id }), 'Home');
        }
        const summary = await w.relayShell.provider.connect(input);
        w.__relayLibrary.saveProvider(summary);
        return summary.line;
      }, [kind, HOST]);
      expect(line).toBe('451 movies · 1 series');
      await page.waitForTimeout(2_000); // the WebView writes its storage to disk
      await launch();
      await checkLibrary(page, kind);
      await openFilm(page, 'Harbor Lights');
      await expect.poll(() => page.evaluate(() => (window as W).__relayPlayer.position()), { timeout: 40_000 }).toBeGreaterThan(1);
    });
  }
});
