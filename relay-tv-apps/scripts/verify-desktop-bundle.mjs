// Verify the shipped app against the current staged source, not only the packaging config.
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DESKTOP = path.join(ROOT, 'desktop');

async function webFiles(dir, relative = 'www') {
  const files = [];
  for (const entry of await readdir(path.join(dir, relative), { withFileTypes: true })) {
    const file = path.join(relative, entry.name);
    if (entry.isDirectory()) files.push(...await webFiles(dir, file));
    else if (entry.isFile()) files.push(file);
  }
  return files;
}

// Every platform build regenerates www/config.js with a fresh build time; that alone is not staleness.
function sameIgnoringBuildTime(a, b) {
  const strip = (buf) => buf.toString('utf8').replace(/"builtAt":"[^"]*"/, '');
  return strip(a) === strip(b);
}

export async function verifyDesktopBundle(bundleDir, sourceDir = DESKTOP) {
  // Every main-process module the builder packages (from electron-builder.yml) plus the web bundle.
  const config = await readFile(path.join(sourceDir, 'electron-builder.yml'), 'utf8');
  const modules = [...config.matchAll(/^\s*-\s*([\w.-]+\.cjs)\s*$/gm)].map((m) => m[1]);
  const files = [...modules, ...await webFiles(sourceDir)];
  for (const file of files) {
    const expected = await readFile(path.join(sourceDir, file));
    let actual;
    try { actual = await readFile(path.join(bundleDir, file)); }
    catch (error) {
      if (error.code === 'ENOENT') throw new Error(`Missing bundle file: ${file}. Rebuild the desktop app.`);
      throw error;
    }
    if (!actual.equals(expected) && !(file.endsWith('config.js') && sameIgnoringBuildTime(actual, expected))) throw new Error(`Stale bundle file: ${file}. Rebuild the desktop app.`);
  }
  return { filesChecked: files.length };
}

// The packaged ffmpeg/ffprobe must run on the bundle's own platform and architecture.
export async function verifyMediaBinaries(bundleDir, target) {
  const require = createRequire(import.meta.url);
  const { binaryTarget } = require(path.join(DESKTOP, 'packaging', 'media-binaries.cjs'));
  const [platform, arch] = target.split('-');
  const exe = platform === 'win32' ? '.exe' : '';
  const expected = [path.join('node_modules/ffmpeg-static', 'ffmpeg' + exe), path.join('node_modules/ffprobe-static/bin', platform, arch, 'ffprobe' + exe)];
  for (const file of expected) {
    const actual = binaryTarget(path.join(bundleDir, file));
    if (actual !== target) throw new Error(`${file} is built for ${actual}, not ${target}.`);
  }
  const probeRoot = path.join(bundleDir, 'node_modules/ffprobe-static/bin');
  const platforms = await readdir(probeRoot);
  if (platforms.join() !== platform) throw new Error(`ffprobe-static ships binaries for other platforms: ${platforms.join(', ')}.`);
  return expected.length;
}

// macOS refuses a downloaded app that is not signed and notarized. An un-notarized build is only a local one.
function verifyMacSignature(appDir) {
  execFileSync('codesign', ['--verify', '--deep', '--strict', appDir], { stdio: 'pipe' });
  try { execFileSync('xcrun', ['stapler', 'validate', appDir], { stdio: 'pipe' }); return true; } catch (error) {
    if (process.env.APPLE_KEYCHAIN_PROFILE) throw new Error(`${appDir} is not notarized: ${String(error.stdout || error.message).trim()}`);
    return false;
  }
}

async function main() {
  const platform = process.argv[2] || '--platform=all';
  const bundles = {
    '--platform=mac': ['mac-arm64/Relay TV.app/Contents/Resources/app', 'mac/Relay TV.app/Contents/Resources/app'],
    '--platform=win': ['win-unpacked/resources/app'],
  };
  if (platform === '--platform=all') bundles[platform] = [...bundles['--platform=mac'], ...bundles['--platform=win']];
  if (!bundles[platform]) throw new Error('Use --platform=mac, --platform=win, or --platform=all.');
  for (const relative of bundles[platform]) {
    const result = await verifyDesktopBundle(path.join(DESKTOP, 'dist', relative));
    const target = relative.startsWith('mac-arm64') ? 'darwin-arm64' : relative.startsWith('mac/') ? 'darwin-x64' : 'win32-x64';
    await verifyMediaBinaries(path.join(DESKTOP, 'dist', relative), target);
    console.log(`[verify] ${relative}: ${result.filesChecked} runtime files match current source; ffmpeg/ffprobe are ${target}`);
    if (target.startsWith('darwin') && !verifyMacSignature(path.join(DESKTOP, 'dist', relative.split('/Contents/')[0]))) {
      console.warn(`[verify] ${target}: signed but NOT NOTARIZED. Do not distribute it; see README (APPLE_KEYCHAIN_PROFILE).`);
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => { console.error('[verify]', error.message); process.exitCode = 1; });
}
