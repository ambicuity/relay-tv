// Renders the launch screen (mobile/assets/splash*.png, and the icons that iOS and Android centre themselves) from the app
// icon with the bundled Chromium. The icon is inlined and decoded first: a page that cannot load it
// must fail here, not ship a "broken image" launch screen.
import { chromium } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MOBILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'mobile');
const IMAGE_SET = path.join(MOBILE, 'ios/App/App/Assets.xcassets/Splash.imageset');
const ANDROID_ICON = path.join(MOBILE, 'android/app/src/main/res/drawable-nodpi/splash_icon.png');
const IOS_ICON_POINTS = 144; // LaunchScreen.storyboard
const SIZE = 2732, ICON_SIZE = 560, BACKGROUND = '#101114';
const OUTPUTS = ['splash.png', 'splash-dark.png'].map((f) => path.join(MOBILE, 'assets', f));

const icon = (await readFile(path.join(MOBILE, 'assets', 'icon-only.png'))).toString('base64');
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: SIZE, height: SIZE }, deviceScaleFactor: 1 });
  await page.setContent(`<!doctype html><body style="margin:0;height:100vh;background:${BACKGROUND};display:flex;align-items:center;justify-content:center">
<img width="${ICON_SIZE}" height="${ICON_SIZE}" src="data:image/png;base64,${icon}"></body>`);
  await page.locator('img').evaluate((img) => img.decode());
  const png = await page.screenshot();
  await Promise.all(OUTPUTS.map((file) => writeFile(file, png)));
  // The phones centre the icon themselves (LaunchScreen.storyboard, res/drawable/splash.xml). iOS shows
  // plain black when a launch image is too large in memory, so it must never get the full-size one.
  await page.evaluate(() => { document.body.style.background = 'transparent'; });
  await writeFile(ANDROID_ICON, await page.locator('img').screenshot({ omitBackground: true }));
  for (const scale of [1, 2, 3]) {
    const size = IOS_ICON_POINTS * scale;
    await page.locator('img').evaluate((img, px) => { img.width = px; img.height = px; }, size);
    await writeFile(path.join(IMAGE_SET, `splash-icon@${scale}x.png`), await page.locator('img').screenshot({ omitBackground: true }));
  }
} finally {
  await browser.close();
}
console.log(`[splash] wrote ${OUTPUTS.length} launch images and the phone icons (${SIZE}×${SIZE})`);
