// Renders the Relay TV app icon (desktop/packaging/icon.png, 1024×1024) with the
// bundled Chromium so no native image library is needed.
import { chromium } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'desktop', 'packaging', 'icon.png');
const SIZE = 1024;
const ACCENT = '#ff9f0a'; // the design's default "Orange" accent

const html = `<!doctype html><meta charset="utf-8"><body style="margin:0;background:transparent">
<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 1024 1024">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#2d3038"/><stop offset="1" stop-color="#101114"/></linearGradient>
    <linearGradient id="acc" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffb340"/><stop offset="1" stop-color="${ACCENT}"/></linearGradient>
  </defs>
  <rect x="64" y="64" width="896" height="896" rx="200" fill="url(#bg)"/>
  <rect x="64" y="64" width="896" height="896" rx="200" fill="none" stroke="rgba(255,255,255,.14)" stroke-width="6"/>
  <rect x="212" y="300" width="600" height="400" rx="56" fill="rgba(255,255,255,.08)" stroke="rgba(255,255,255,.35)" stroke-width="14"/>
  <path d="M452 400 L452 600 L632 500 Z" fill="url(#acc)"/>
  <rect x="392" y="740" width="240" height="26" rx="13" fill="rgba(255,255,255,.35)"/>
</svg></body>`;

await mkdir(path.dirname(OUT), { recursive: true });
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: SIZE, height: SIZE }, deviceScaleFactor: 1 });
await page.setContent(html);
await page.locator('svg').screenshot({ path: OUT, omitBackground: true });
await browser.close();
console.log(`[icon] wrote ${path.relative(ROOT, OUT)} (${SIZE}×${SIZE})`);
