// electron-builder afterPack hook: puts native ffmpeg/ffprobe for the app's own platform and
// architecture into the bundle, before it is signed. The npm packages cannot be used as they are:
// ffmpeg-static holds the build machine's binary, and ffprobe-static's darwin/arm64 file is an Intel one.
// Each binary is accepted only with the checksum pinned here, and only if its licence allows redistribution.
'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const STATIC_RELEASE = 'https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1';
// ffmpeg-static's own arm64 build was made with --enable-nonfree, which may not be redistributed.
const RIEDL_RELEASE = 'https://ffmpeg.martin-riedl.de/download/macos/arm64/1795207104_9.1';
const SOURCES = Object.freeze({
  'darwin-arm64': { url: (tool) => `${RIEDL_RELEASE}/${tool}.zip`, version: '9.1', source: 'https://git.martin-riedl.de/ffmpeg/build-script' },
  'darwin-x64': { url: (tool) => `${STATIC_RELEASE}/${tool}-darwin-x64.gz`, version: '6.1.1', source: 'https://github.com/eugeneware/ffmpeg-static/releases/tag/b6.1.1' },
  'win32-x64': { url: (tool) => `${STATIC_RELEASE}/${tool}-win32-x64.gz`, version: '6.1.1', source: 'https://github.com/eugeneware/ffmpeg-static/releases/tag/b6.1.1' },
});
const CACHE_DIR = path.join(__dirname, '..', 'build', 'media-bin'); // git-ignored
const SHA256 = Object.freeze({
  'ffmpeg-darwin-arm64': 'bc18dd239c4e699e080f0d92d3707004a160da54e12f8d4946e4145080143d40',
  'ffprobe-darwin-arm64': '9f0f5582b5d59c26279309b71fa8d7e2cec23910a2dfb0212e6724f2e18a521d',
  'ffmpeg-darwin-x64': 'ebdddc936f61e14049a2d4b549a412b8a40deeff6540e58a9f2a2da9e6b18894',
  'ffprobe-darwin-x64': 'fa3add0ce901f7241abe0dfc0155d958fc834aca3f8ce61f87cc712ae669c1e0',
  'ffmpeg-win32-x64': '04e1307997530f9cf2fe35cba2ca7e8875ca91da02f89d6c7243df819c94ad00',
  'ffprobe-win32-x64': '3a7e2dc003dc2cd1472827e4c7c4f056ae1ae0ae7c5bbc580c99b49827351ba4',
});
const ARCH_NAMES = Object.freeze({ 1: 'x64', 3: 'arm64' }); // electron-builder's Arch enum
const MACH_O_64 = 0xfeedfacf, MACH_CPUS = Object.freeze({ 0x0100000c: 'darwin-arm64', 0x01000007: 'darwin-x64' });
const ZIP_LOCAL = 0x04034b50, ZIP_CENTRAL_BYTES = Buffer.from('504b0102', 'hex');
const PE_OFFSET_AT = 0x3c, PE_X64 = 0x8664;

/** 'darwin-arm64', 'darwin-x64', 'win32-x64' or 'unknown', read from the executable's header. */
function binaryTarget(file) {
  const head = Buffer.alloc(4096), fd = fs.openSync(file, 'r');
  try { fs.readSync(fd, head, 0, head.length, 0); } finally { fs.closeSync(fd); }
  if (head.readUInt32LE(0) === MACH_O_64) return MACH_CPUS[head.readUInt32LE(4)] || 'unknown';
  if (head.toString('latin1', 0, 2) !== 'MZ') return 'unknown';
  const pe = head.readUInt32LE(PE_OFFSET_AT);
  return pe + 6 <= head.length && head.readUInt16LE(pe + 4) === PE_X64 ? 'win32-x64' : 'unknown';
}

const digest = (data) => crypto.createHash('sha256').update(data).digest('hex');
async function download(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Download failed (${res.status}): ${url}`);
  return Buffer.from(await res.arrayBuffer());
}

/** The one file inside a downloaded .gz or single-entry .zip (sizes come from the zip's central directory). */
function unpack(data) {
  if (data.readUInt32LE(0) !== ZIP_LOCAL) return zlib.gunzipSync(data);
  const entry = data.lastIndexOf(ZIP_CENTRAL_BYTES);
  const method = data.readUInt16LE(entry + 10), size = data.readUInt32LE(entry + 20), offset = data.readUInt32LE(entry + 42);
  const start = offset + 30 + data.readUInt16LE(offset + 26) + data.readUInt16LE(offset + 28);
  const body = data.subarray(start, start + size);
  return method === 0 ? body : zlib.inflateRawSync(body);
}

/** The path of a verified copy of one tool, downloaded once. */
async function fetchBinary(name, { cacheDir = CACHE_DIR, sha256 = SHA256[name], get = download } = {}) {
  if (!sha256) throw new Error(`No pinned media tool for ${name}.`);
  const file = path.join(cacheDir, name);
  if (fs.existsSync(file) && digest(fs.readFileSync(file)) === sha256) return file;
  const [tool, ...target] = name.split('-');
  const data = unpack(await get(SOURCES[target.join('-')].url(tool)));
  if (digest(data) !== sha256) throw new Error(`Checksum mismatch for ${name}: refusing to package it.`);
  if (data.includes('--enable-nonfree')) throw new Error(`${name} is a nonfree build and may not be redistributed.`);
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.writeFileSync(file, data);
  return file;
}

const notice = ({ version, source }) => `Relay TV runs FFmpeg ${version} (ffmpeg and ffprobe) as separate programs.
They are licensed under the GNU General Public License, version 3 or later: https://www.gnu.org/licenses/gpl-3.0.html
FFmpeg source code: https://ffmpeg.org/releases/ffmpeg-${version}.tar.xz
How these binaries were built: ${source}
`;

async function install(appDir, platform, arch, getTool = fetchBinary) {
  const exe = platform === 'win32' ? '.exe' : '', modules = path.join(appDir, 'node_modules');
  const probeRoot = path.join(modules, 'ffprobe-static', 'bin'), mpegRoot = path.join(modules, 'ffmpeg-static');
  fs.rmSync(probeRoot, { recursive: true, force: true });
  for (const old of ['ffmpeg', 'ffmpeg.exe']) fs.rmSync(path.join(mpegRoot, old), { force: true });
  const targets = { ffmpeg: path.join(mpegRoot, 'ffmpeg' + exe), ffprobe: path.join(probeRoot, platform, arch, 'ffprobe' + exe) };
  for (const [tool, target] of Object.entries(targets)) {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(await getTool(`${tool}-${platform}-${arch}`), target);
    fs.chmodSync(target, 0o755);
  }
  fs.writeFileSync(path.join(appDir, 'FFMPEG-NOTICE.txt'), notice(SOURCES[`${platform}-${arch}`]));
}

const STORE_NOTICE = `Relay TV runs FFmpeg 9.1 (ffmpeg and ffprobe) as separate programs, built without its GPL parts.
They are licensed under the GNU Lesser General Public License, version 2.1 or later: https://www.gnu.org/licenses/old-licenses/lgpl-2.1.html
FFmpeg source code: https://ffmpeg.org/releases/ffmpeg-9.1.tar.xz
How they were built: https://github.com/ambicuity/relay-tv/blob/main/relay-tv-apps/scripts/build-store-ffmpeg.sh
`;
/** The Mac App Store's own tools (scripts/build-store-ffmpeg.sh): its terms rule out the GPL ones. */
function installStoreTools(appDir, arch, cacheDir = CACHE_DIR) {
  const target = path.join(appDir, 'media'); fs.mkdirSync(target, { recursive: true });
  for (const tool of ['ffmpeg', 'ffprobe']) {
    const file = path.join(cacheDir, `${tool}-mas-${arch}`);
    if (!fs.existsSync(file)) throw new Error(`${path.basename(file)} is missing: run scripts/build-store-ffmpeg.sh first.`);
    const data = fs.readFileSync(file);
    if (data.includes('--enable-gpl') || data.includes('--enable-nonfree')) throw new Error(`${path.basename(file)} has a licence the App Store does not allow.`);
    fs.writeFileSync(path.join(target, tool), data, { mode: 0o755 });
  }
  for (const name of ['ffmpeg-static', 'ffprobe-static']) fs.rmSync(path.join(appDir, 'node_modules', name), { recursive: true, force: true });
  fs.writeFileSync(path.join(appDir, 'FFMPEG-NOTICE.txt'), STORE_NOTICE);
}

/** Electron's reasons to ask for the camera, microphone and Bluetooth: Relay uses none of them on a Mac. */
const UNUSED_PERMISSIONS = ['NSAudioCaptureUsageDescription', 'NSBluetoothAlwaysUsageDescription', 'NSBluetoothPeripheralUsageDescription', 'NSCameraUsageDescription', 'NSMicrophoneUsageDescription'];
function removeUnusedPermissions(plist) {
  const text = fs.readFileSync(plist, 'utf8');
  fs.writeFileSync(plist, UNUSED_PERMISSIONS.reduce((out, key) => out.replace(new RegExp(`\\s*<key>${key}</key>\\s*<string>[^<]*</string>`), ''), text));
}

async function afterPack(context) {
  const platform = context.electronPlatformName, arch = ARCH_NAMES[context.arch];
  if (platform === 'mas' && !arch) return; // the merged app: both halves already have their tools
  if (!arch) throw new Error(`Unsupported architecture: ${context.arch}`);
  const resources = platform !== 'win32' ? path.join(`${context.packager.appInfo.productFilename}.app`, 'Contents', 'Resources') : 'resources';
  const appDir = path.join(context.appOutDir, resources, 'app');
  if (platform === 'mas') { installStoreTools(appDir, arch); removeUnusedPermissions(path.join(context.appOutDir, resources, '../Info.plist')); } else await install(appDir, platform, arch);
}

module.exports = { default: afterPack, binaryTarget, fetchBinary, install, installStoreTools, removeUnusedPermissions, SOURCES };
