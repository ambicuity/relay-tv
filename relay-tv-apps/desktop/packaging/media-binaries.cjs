// electron-builder afterPack hook: puts native ffmpeg/ffprobe for the app's own platform and
// architecture into the bundle, before it is signed. The npm packages cannot be used as they are:
// ffmpeg-static holds the build machine's binary, and ffprobe-static's darwin/arm64 file is an Intel one.
// Binaries come from the ffmpeg-static release and are accepted only with the checksum pinned here.
'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const RELEASE = 'https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1';
const CACHE_DIR = path.join(__dirname, '..', 'build', 'media-bin'); // git-ignored
const SHA256 = Object.freeze({
  'ffmpeg-darwin-arm64': 'a90e3db6a3fd35f6074b013f948b1aa45b31c6375489d39e572bea3f18336584',
  'ffprobe-darwin-arm64': 'bb2db6f5d8cef919da12fbf592119a987202a8c060a886f3cab091f9cab90b64',
  'ffmpeg-darwin-x64': 'ebdddc936f61e14049a2d4b549a412b8a40deeff6540e58a9f2a2da9e6b18894',
  'ffprobe-darwin-x64': 'fa3add0ce901f7241abe0dfc0155d958fc834aca3f8ce61f87cc712ae669c1e0',
  'ffmpeg-win32-x64': '04e1307997530f9cf2fe35cba2ca7e8875ca91da02f89d6c7243df819c94ad00',
  'ffprobe-win32-x64': '3a7e2dc003dc2cd1472827e4c7c4f056ae1ae0ae7c5bbc580c99b49827351ba4',
});
const ARCH_NAMES = Object.freeze({ 1: 'x64', 3: 'arm64' }); // electron-builder's Arch enum
const MACH_O_64 = 0xfeedfacf, MACH_CPUS = Object.freeze({ 0x0100000c: 'darwin-arm64', 0x01000007: 'darwin-x64' });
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

/** The path of a verified copy of one tool, downloaded once. */
async function fetchBinary(name, { cacheDir = CACHE_DIR, sha256 = SHA256[name], get = download } = {}) {
  if (!sha256) throw new Error(`No pinned media tool for ${name}.`);
  const file = path.join(cacheDir, name);
  if (fs.existsSync(file) && digest(fs.readFileSync(file)) === sha256) return file;
  const data = zlib.gunzipSync(await get(`${RELEASE}/${name}.gz`));
  if (digest(data) !== sha256) throw new Error(`Checksum mismatch for ${name}: refusing to package it.`);
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.writeFileSync(file, data);
  return file;
}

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
}

async function afterPack(context) {
  const platform = context.electronPlatformName, arch = ARCH_NAMES[context.arch];
  if (!arch) throw new Error(`Unsupported architecture: ${context.arch}`);
  const resources = platform === 'darwin' ? path.join(`${context.packager.appInfo.productFilename}.app`, 'Contents', 'Resources') : 'resources';
  await install(path.join(context.appOutDir, resources, 'app'), platform, arch);
}

module.exports = { default: afterPack, binaryTarget, fetchBinary, install };
