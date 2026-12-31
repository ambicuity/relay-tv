// Draws the app icons of Relay Pro (shell/pro-looks.js): icon sets for the iPhone, Dock pictures for the Mac.
import { chromium } from '@playwright/test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CATALOG = path.join(ROOT, 'mobile/ios/App/App/Assets.xcassets'), DOCK = path.join(ROOT, 'desktop/pro-icons');
const IOS_SIZE = 1024, DOCK_SIZE = 512;
const looks = { exports: {} };
new Function('module', await readFile(path.join(ROOT, 'shell/pro-looks.js'), 'utf8'))(looks);
const { ICONS, iconSvg } = looks.exports;

await mkdir(DOCK, { recursive: true });
const browser = await chromium.launch(), page = await browser.newPage();
async function draw(svg, size, file, isOpaque) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<body style="margin:0;background:transparent">${svg.replace('<svg ', `<svg style="display:block" width="${size}" height="${size}" `)}</body>`);
  await page.screenshot({ path: file, omitBackground: !isOpaque });
}
for (const icon of ICONS.slice(1)) {
  const set = path.join(CATALOG, `AppIcon-${icon.id}.appiconset`); await mkdir(set, { recursive: true });
  await draw(iconSvg(icon), IOS_SIZE, path.join(set, 'icon.png'), true);
  await writeFile(path.join(set, 'Contents.json'), JSON.stringify({ images: [{ filename: 'icon.png', idiom: 'universal', platform: 'ios', size: '1024x1024' }], info: { author: 'xcode', version: 1 } }, null, 2) + '\n');
  await draw(iconSvg(icon, true), DOCK_SIZE, path.join(DOCK, `${icon.id}.png`), false);
}
await browser.close();
