// Renders the launch screen (mobile/assets/splash*.png, the iOS Splash image set and Android's splash icon) from the app
// icon with the bundled Chromium. The icon is inlined and decoded first: a page that cannot load it
// must fail here, not ship a "broken image" launch screen.
import { chromium } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MOBILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'mobile');
const IMAGE_SET = path.join(MOBILE, 'ios/App/App/Assets.xcassets/Splash.imageset');
const ANDROID_ICON = path.join(MOBILE, 'android/app/src/main/res/drawable-nodpi/splash_icon.png');
const SIZE = 2732, ICON_SIZE = 560, BACKGROUND = '#101114';
const OUTPUTS = [
  ...['splash.png', 'splash-dark.png'].map((f) => path.join(MOBILE, 'assets', f)),
  ...['1x', '2x', '3x'].flatMap((s) => ['', '-dark'].map((d) => path.join(IMAGE_SET, `Default@${s}~universal~anyany${d}.png`))),
];

const icon = (await readFile(path.join(MOBILE, 'assets', 'icon-only.png'))).toString('base64');
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: SIZE, height: SIZE }, deviceScaleFactor: 1 });
  await page.setContent(`<!doctype html><body style="margin:0;height:100vh;background:${BACKGROUND};display:flex;align-items:center;justify-content:center">
<img width="${ICON_SIZE}" height="${ICON_SIZE}" src="data:image/png;base64,${icon}"></body>`);
  await page.locator('img').evaluate((img) => img.decode());
  const png = await page.screenshot();
  await Promise.all(OUTPUTS.map((file) => writeFile(file, png)));
  // Android centres the icon itself (res/drawable/splash.xml), so it gets the icon alone.
  await page.evaluate(() => { document.body.style.background = 'transparent'; });
  await writeFile(ANDROID_ICON, await page.locator('img').screenshot({ omitBackground: true }));
} finally {
  await browser.close();
}
console.log(`[splash] wrote ${OUTPUTS.length} launch images and the Android icon (${SIZE}×${SIZE})`);
