import { defineConfig } from '@playwright/test';

const PORT = Number(process.env.RELAY_PW_PORT || 4173);
export const BASE_URL = `http://127.0.0.1:${PORT}`;

export default defineConfig({
  testDir: 'tests',
  timeout: 90_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]],
  use: { baseURL: BASE_URL, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  // Always start our own server: a stray `npm run serve` lacks the provider fixture and would turn
  // every import test into a misleading 404.
  webServer: { env: { RELAY_TEST_PROVIDER: '1' }, command: `node scripts/serve.mjs ${PORT}`, url: `${BASE_URL}/build-manifest.json`, reuseExistingServer: false, timeout: 15_000 },
  projects: [
    { name: 'web-desktop', testMatch: /web\.(desktop|windows-keys|provider|player|i18n|servers)\.spec\.ts/, use: { viewport: { width: 1440, height: 900 } } },
    { name: 'web-mobile', testMatch: /web\.(mobile|provider|player|i18n|servers)\.spec\.ts/, use: { viewport: { width: 412, height: 915 }, isMobile: true, hasTouch: true } },
    { name: 'web-ios', testMatch: /web\.ios(\.\w+)?\.spec\.ts/, use: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } },
    { name: 'web-tv', testMatch: /web\.(tv|servers)\.spec\.ts/, use: { viewport: { width: 1920, height: 1080 } } },
    { name: 'electron', testMatch: /electron\.spec\.ts/ },
    { name: 'electron-live', testMatch: /live\.spec\.ts/, retries: 0 },
    // The emulator occasionally stalls the WebView devtools socket or the soft keyboard mid-test;
    // one retry absorbs those device hiccups (a real failure still fails twice).
    { name: 'android-engine', testMatch: /android\.engine\.spec\.ts/, retries: 0 },
    { name: 'android', testMatch: /android\.spec\.ts/, retries: 1 },
    { name: 'android-native', testMatch: /android\.(native|remote|servers)\.spec\.ts/, retries: 0 },
  ],
});
