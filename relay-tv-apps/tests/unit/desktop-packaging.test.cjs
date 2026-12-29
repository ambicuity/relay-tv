'use strict';
// The desktop app must build from a clean checkout, with native media tools and a real signature.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const DESKTOP = path.join(__dirname, '../../desktop');
const config = fs.readFileSync(path.join(DESKTOP, 'electron-builder.yml'), 'utf8');
const media = () => require('../../desktop/packaging/media-binaries.cjs');
const tmp = (t) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-packaging-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };
const machO = (cpu) => { const b = Buffer.alloc(32); b.writeUInt32LE(0xfeedfacf, 0); b.writeUInt32LE(cpu, 4); return b; };

test('every file the packaging config needs exists and is not git-ignored', () => {
  const files = [...config.matchAll(/^\s*(?:afterPack|icon|entitlements|entitlementsInherit):\s*(\S+)\s*$/gm)].map((m) => m[1]);
  assert.ok(files.length >= 5);
  for (const file of files) {
    assert.ok(fs.existsSync(path.join(DESKTOP, file)), `${file} is missing`);
    let ignored = true;
    try { execFileSync('git', ['check-ignore', '-q', path.join(DESKTOP, file)], { cwd: DESKTOP }); } catch (err) { ignored = err.status !== 1; }
    assert.equal(ignored, false, `${file} is git-ignored`);
  }
});

test('the Mac app is signed for notarization: hardened runtime, no ad hoc identity, local network explained', () => {
  assert.match(config, /hardenedRuntime: true/);
  assert.doesNotMatch(config, /identity: "-"/);
  assert.match(config, /NSLocalNetworkUsageDescription: .{20,}/);
});

test('binaryTarget reads the platform and architecture from the file itself', (t) => {
  const dir = tmp(t), file = path.join(dir, 'bin'), { binaryTarget } = media();
  fs.writeFileSync(file, machO(0x0100000c)); assert.equal(binaryTarget(file), 'darwin-arm64');
  fs.writeFileSync(file, machO(0x01000007)); assert.equal(binaryTarget(file), 'darwin-x64');
  const pe = Buffer.alloc(256); pe.write('MZ'); pe.writeUInt32LE(128, 0x3c); pe.write('PE\0\0', 128); pe.writeUInt16LE(0x8664, 132);
  fs.writeFileSync(file, pe); assert.equal(binaryTarget(file), 'win32-x64');
  fs.writeFileSync(file, 'text'); assert.equal(binaryTarget(file), 'unknown');
});

test('a downloaded tool is used only when its checksum matches', async (t) => {
  const dir = tmp(t), { fetchBinary } = media(), body = zlib.gzipSync('tool'), sha256 = crypto.createHash('sha256').update('tool').digest('hex');
  let calls = 0; const get = async () => { calls += 1; return body; };
  const file = await fetchBinary('ffmpeg-darwin-arm64', { cacheDir: dir, sha256, get });
  assert.equal(fs.readFileSync(file, 'utf8'), 'tool');
  await fetchBinary('ffmpeg-darwin-arm64', { cacheDir: dir, sha256, get });
  assert.equal(calls, 1, 'the verified copy is reused');
  await assert.rejects(fetchBinary('ffprobe-darwin-arm64', { cacheDir: dir, sha256: '0'.repeat(64), get }), /checksum/i);
  assert.equal(fs.existsSync(path.join(dir, 'ffprobe-darwin-arm64')), false);
});

test('the packaged app keeps only the tools of its own platform', async (t) => {
  const app = tmp(t), { install } = media(), tool = path.join(app, 'tool');
  fs.writeFileSync(tool, machO(0x0100000c));
  for (const other of ['linux/x64', 'darwin/x64']) { fs.mkdirSync(path.join(app, 'node_modules/ffprobe-static/bin', other), { recursive: true }); fs.writeFileSync(path.join(app, 'node_modules/ffprobe-static/bin', other, 'ffprobe'), 'x'); }
  fs.mkdirSync(path.join(app, 'node_modules/ffmpeg-static'), { recursive: true });
  await install(app, 'darwin', 'arm64', async () => tool);
  assert.deepEqual(fs.readdirSync(path.join(app, 'node_modules/ffprobe-static/bin')), ['darwin']);
  assert.deepEqual(fs.readdirSync(path.join(app, 'node_modules/ffprobe-static/bin/darwin')), ['arm64']);
  assert.equal(fs.statSync(path.join(app, 'node_modules/ffmpeg-static/ffmpeg')).mode & 0o111, 0o111);
});

test('the video tools come from builds that may be redistributed, with their source named in the app', async (t) => {
  const { fetchBinary, install, SOURCES } = media(), dir = tmp(t);
  const nonfree = 'configuration: --enable-gpl --enable-nonfree', sha256 = crypto.createHash('sha256').update(nonfree).digest('hex');
  await assert.rejects(fetchBinary('ffmpeg-darwin-arm64', { cacheDir: dir, sha256, get: async () => zlib.gzipSync(nonfree) }), /redistribut/i);
  assert.equal(fs.existsSync(path.join(dir, 'ffmpeg-darwin-arm64')), false);
  const tool = path.join(dir, 'tool'), app = path.join(dir, 'app'); fs.writeFileSync(tool, 'x');
  await install(app, 'darwin', 'arm64', async () => tool);
  const notice = fs.readFileSync(path.join(app, 'FFMPEG-NOTICE.txt'), 'utf8');
  assert.match(notice, /GNU General Public License/);
  assert.ok(notice.includes(SOURCES['darwin-arm64'].source));
});
