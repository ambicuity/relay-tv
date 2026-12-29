// Samsung (Tizen) and LG (webOS) TV web apps from the built TV bundle (www/tv, see build-www.mjs).
// Writes unpacked app folders dist-tv/tizen/ (config.xml) and dist-tv/webos/ (appinfo.json), their
// icons (rendered from desktop/packaging/icon.png, the output of build-icon.mjs), and an unsigned zip of
// the Tizen widget layout. Signing/packaging (.wgt / .ipk) needs the Samsung and LG SDKs: see
// docs/TV-WEB-BUILDS.md.
//   node scripts/build-tv-web.mjs [--out <dir>]
import { readFile, writeFile, mkdir, rm, cp, readdir, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TV_BUNDLE = path.join(ROOT, 'www', 'tv');
const ICON_SOURCE = path.join(ROOT, 'desktop', 'packaging', 'icon.png');

export const APP = Object.freeze({
  name: 'Relay TV',
  vendor: 'Relay TV',
  // Tizen: the package id is exactly 10 alphanumerics; the application id is "<package>.<name>".
  tizenPackage: 'RelayTVApp',
  tizenAppName: 'RelayTV',
  tizenWidgetId: 'https://relaytv.app/tv',
  tizenRequiredVersion: '4.0', // 2018+ Samsung TVs
  webosId: 'com.relaytv.tv', // lowercase reverse-domain, as webOS requires
  bgColor: '#101114',
});
// [file, width, height]. Samsung's TV app icon is 512×423; webOS uses 80×80 and 130×130.
export const ICONS = Object.freeze({
  tizen: [['icon.png', 512, 423]],
  webos: [['icon.png', 80, 80], ['largeIcon.png', 130, 130]],
});
export const TIZEN_PRIVILEGES = Object.freeze([
  'http://tizen.org/privilege/internet',
  'http://tizen.org/privilege/tv.inputdevice', // media, colour, channel and number keys (shell/tv-shell.js)
  'http://tizen.org/privilege/application.launch',
]);

function xmlEscape(v) {
  return String(v).replace(/[<>&"']/g, (ch) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[ch]);
}
function assertVersion(version) {
  if (!/^\d{1,3}\.\d{1,3}\.\d{1,5}$/.test(String(version))) throw new Error(`version must be x.y.z (got ${JSON.stringify(version)})`);
  return String(version);
}

export function tizenConfigXml({ version }) {
  const v = assertVersion(version);
  const appId = `${APP.tizenPackage}.${APP.tizenAppName}`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<widget xmlns="http://www.w3.org/ns/widgets" xmlns:tizen="http://tizen.org/ns/widgets" id="${xmlEscape(APP.tizenWidgetId)}" version="${v}" viewmodes="maximized">
  <tizen:application id="${appId}" package="${APP.tizenPackage}" required_version="${APP.tizenRequiredVersion}"/>
  <tizen:profile name="tv-samsung"/>
  <name>${xmlEscape(APP.name)}</name>
  <author>${xmlEscape(APP.vendor)}</author>
  <content src="index.html"/>
  <icon src="icon.png"/>
  <feature name="http://tizen.org/feature/screen.size.all"/>
  <!-- Providers, guides and artwork live on arbitrary hosts: allow cross-origin requests to all. -->
  <access origin="*" subdomains="true"/>
  <tizen:allow-navigation>*</tizen:allow-navigation>
${TIZEN_PRIVILEGES.map((p) => `  <tizen:privilege name="${p}"/>`).join('\n')}
  <tizen:setting screen-orientation="landscape" context-menu="disable" background-support="disable" encryption="disable" install-location="auto" hwkey-event="enable"/>
</widget>
`;
}

export function webosAppInfo({ version }) {
  return {
    id: APP.webosId,
    version: assertVersion(version),
    vendor: APP.vendor,
    type: 'web',
    main: 'index.html',
    title: APP.name,
    icon: 'icon.png',
    largeIcon: 'largeIcon.png',
    bgColor: APP.bgColor,
    resolution: '1920x1080',
    // Back arrives as keyCode 461 for shell/tv-shell.js instead of walking the WebView history.
    disableBackHistoryAPI: true,
    handlesRelaunch: false,
  };
}

// ---- zip (no dependency): deflate entries, CRC-32, central directory -------------------------------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
export function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1; // fixed timestamp: reproducible archives
/** @param {{ name: string, data: Buffer }[]} entries */
export function zip(entries) {
  const locals = [], centrals = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8'), packed = deflateRawSync(data), crc = crc32(data);
    const stored = packed.length >= data.length, body = stored ? data : packed, method = stored ? 0 : 8;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10); local.writeUInt16LE(DOS_DATE, 12); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nameBuf.length, 26); local.writeUInt16LE(0, 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10); central.writeUInt16LE(0, 12); central.writeUInt16LE(DOS_DATE, 14); central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBuf, body);
    centrals.push(central, nameBuf);
    offset += local.length + nameBuf.length + body.length;
  }
  const dir = Buffer.concat(centrals), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}
async function listFiles(dir, base = dir) {
  const out = [];
  for (const entry of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...await listFiles(full, base));
    else if (entry.isFile()) out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out;
}

// ---- icons: the app icon resized with the bundled Chromium (no native image library) --------------
async function renderIcons(outDirs) {
  if (!existsSync(ICON_SOURCE)) throw new Error(`missing ${path.relative(ROOT, ICON_SOURCE)}: run npm run build:icon first`);
  const { chromium } = await import('@playwright/test');
  const src = 'data:image/png;base64,' + (await readFile(ICON_SOURCE)).toString('base64');
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ deviceScaleFactor: 1 });
    for (const [platform, list] of Object.entries(ICONS)) {
      for (const [file, w, h] of list) {
        const side = Math.min(w, h);
        await page.setViewportSize({ width: w, height: h });
        await page.setContent(`<!doctype html><body style="margin:0;background:transparent"><div id="c" style="width:${w}px;height:${h}px;display:flex;align-items:center;justify-content:center"><img src="${src}" style="width:${side}px;height:${side}px"></div></body>`);
        await page.waitForFunction(() => document.querySelector('img').complete);
        await page.locator('#c').screenshot({ path: path.join(outDirs[platform], file), omitBackground: true });
      }
    }
  } finally {
    await browser.close();
  }
}

export async function buildTvWeb({ out = path.join(ROOT, 'dist-tv'), icons = true } = {}) {
  if (!existsSync(path.join(TV_BUNDLE, 'index.html'))) throw new Error('www/tv is missing: run npm run build:www first');
  const index = await readFile(path.join(TV_BUNDLE, 'index.html'), 'utf8');
  if (!index.includes('./shell/tv-shell.js')) throw new Error('www/tv/index.html does not load shell/tv-shell.js: not a TV build');
  const { version } = JSON.parse(await readFile(path.join(ROOT, 'package.json'), 'utf8'));
  const dirs = { tizen: path.join(out, 'tizen'), webos: path.join(out, 'webos') };
  await rm(out, { recursive: true, force: true });
  for (const dir of Object.values(dirs)) {
    await mkdir(dir, { recursive: true });
    await cp(TV_BUNDLE, dir, { recursive: true });
  }
  await writeFile(path.join(dirs.tizen, 'config.xml'), tizenConfigXml({ version }));
  await writeFile(path.join(dirs.webos, 'appinfo.json'), JSON.stringify(webosAppInfo({ version }), null, 2) + '\n');
  if (icons) await renderIcons(dirs);
  // The widget layout (config.xml at the root) zipped; `tizen package` adds the signatures for a .wgt.
  const files = await listFiles(dirs.tizen);
  const entries = await Promise.all(files.map(async (name) => ({ name, data: await readFile(path.join(dirs.tizen, name)) })));
  const zipPath = path.join(out, `relay-tv-tizen-${version}-unsigned.zip`);
  await writeFile(zipPath, zip(entries));
  return { out, dirs, zipPath, version, files: files.length, zipBytes: (await stat(zipPath)).size };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const i = process.argv.indexOf('--out');
  const out = i > 0 && process.argv[i + 1] ? path.resolve(process.argv[i + 1]) : undefined;
  buildTvWeb({ out, icons: !process.argv.includes('--no-icons') }).then((r) => {
    console.log(`[tv-web] ${path.relative(ROOT, r.dirs.tizen)}/ and ${path.relative(ROOT, r.dirs.webos)}/ (v${r.version}, ${r.files} files each)`);
    console.log(`[tv-web] ${path.relative(ROOT, r.zipPath)} (${(r.zipBytes / 1048576).toFixed(1)} MB, unsigned)`);
  }).catch((err) => { console.error('[tv-web] ' + err.message); process.exit(1); });
}
