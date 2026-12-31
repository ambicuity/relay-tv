'use strict';
// The Mac App Store version: folders that stay open after a restart, what it leaves out, and its packaging.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const DESKTOP = path.join(__dirname, '../../desktop');
const read = (f) => fs.readFileSync(path.join(DESKTOP, f), 'utf8');
const { createFolderAccess } = require('../../desktop/store.cjs');
const tmp = (t) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-store-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };

test('a chosen folder is opened again after a restart', (t) => {
  const file = path.join(tmp(t), 'folders.json'), opened = [], app = { startAccessingSecurityScopedResource: (b) => { opened.push(b); return () => {}; } };
  createFolderAccess({ file, app }).remember('/Volumes/Films', 'BOOK1');
  assert.deepEqual(opened, ['BOOK1'], 'usable at once');
  createFolderAccess({ file, app }).restore();
  assert.deepEqual(opened, ['BOOK1', 'BOOK1']);
});
test('a folder that is gone does not stop the others or the app', (t) => {
  const file = path.join(tmp(t), 'folders.json'), opened = [], warnings = [];
  const app = { startAccessingSecurityScopedResource: (b) => { if (b === 'GONE') throw new Error('stale'); opened.push(b); return () => {}; } };
  const access = createFolderAccess({ file, app, warn: (m) => warnings.push(m) });
  access.remember('/a', 'GONE'); access.remember('/b', 'OK'); opened.length = 0;
  createFolderAccess({ file, app, warn: (m) => warnings.push(m) }).restore();
  assert.deepEqual(opened, ['OK']); assert.ok(warnings.length >= 1);
  fs.writeFileSync(file, 'not json'); assert.doesNotThrow(() => createFolderAccess({ file, app, warn() {} }).restore());
});
test('no bookmark (outside the sandbox) is nothing to remember; old folders are kept to a limit', (t) => {
  const file = path.join(tmp(t), 'folders.json'), app = { startAccessingSecurityScopedResource: () => () => {} }, access = createFolderAccess({ file, app });
  access.remember('/a', undefined); assert.equal(fs.existsSync(file), false);
  for (let i = 0; i < 30; i++) access.remember('/f' + i, 'B' + i);
  const saved = JSON.parse(fs.readFileSync(file, 'utf8')); assert.equal(saved.length, 20); assert.equal(saved.at(-1).path, '/f29');
});
test('the packaging is sandboxed, for both kinds of Mac, under the iPhone app’s identifier', () => {
  const config = read('electron-builder.mas.yml'), main = read('packaging/entitlements.mas.plist'), child = read('packaging/entitlements.mas.inherit.plist');
  assert.match(config, /appId: com\.relaytv\.mobile/); assert.match(config, /arch: \[universal\]/); assert.match(config, /- store\.cjs/); assert.match(read('electron-builder.yml'), /- store\.cjs/);
  assert.doesNotMatch(config, /- (?:vpn|vpn-openvpn|display-rate)\.cjs|vpn-profiles|display\/\*/, 'parts the sandbox blocks are not shipped');
  for (const key of ['app-sandbox', 'network.client', 'network.server', 'files.user-selected.read-write', 'files.bookmarks.app-scope', 'files.downloads.read-write']) assert.ok(main.includes('com.apple.security.' + key), key);
  assert.deepEqual([...child.matchAll(/<key>(.*?)<\/key>/g)].map((m) => m[1]), ['com.apple.security.app-sandbox', 'com.apple.security.inherit']);
});
test('both packagings ship the same modules, apart from what the sandbox blocks', () => {
  const modules = (f) => [...read(f).matchAll(/^\s*-\s*([\w.-]+\.cjs)\s*$/gm)].map((m) => m[1]).sort();
  assert.deepEqual(modules('electron-builder.mas.yml'), modules('electron-builder.yml').filter((m) => !['vpn.cjs', 'vpn-openvpn.cjs', 'display-rate.cjs'].includes(m)));
});
test('a GPL or nonfree FFmpeg is refused for the App Store', async (t) => {
  const dir = tmp(t), { installStoreTools } = require('../../desktop/packaging/media-binaries.cjs'), app = path.join(dir, 'app'), cache = path.join(dir, 'cache');
  fs.mkdirSync(cache); fs.mkdirSync(path.join(app, 'node_modules/ffmpeg-static'), { recursive: true }); fs.mkdirSync(path.join(app, 'node_modules/ffprobe-static/bin'), { recursive: true });
  for (const tool of ['ffmpeg', 'ffprobe']) fs.writeFileSync(path.join(cache, `${tool}-mas-arm64`), 'x --enable-gpl x');
  assert.throws(() => installStoreTools(app, 'arm64', cache), /licence/);
  for (const tool of ['ffmpeg', 'ffprobe']) fs.writeFileSync(path.join(cache, `${tool}-mas-arm64`), 'lgpl');
  installStoreTools(app, 'arm64', cache);
  assert.equal(fs.statSync(path.join(app, 'media/ffmpeg')).mode & 0o111, 0o111); assert.equal(fs.existsSync(path.join(app, 'node_modules/ffmpeg-static')), false); assert.equal(fs.existsSync(path.join(app, 'node_modules/ffprobe-static')), false);
  assert.match(fs.readFileSync(path.join(app, 'FFMPEG-NOTICE.txt'), 'utf8'), /Lesser General Public License/);
  assert.throws(() => installStoreTools(app, 'x64', cache), /build-store-ffmpeg/);
});
test('the App Store version does not ask for a camera, microphone or Bluetooth', (t) => {
  const file = path.join(tmp(t), 'Info.plist'), { removeUnusedPermissions } = require('../../desktop/packaging/media-binaries.cjs');
  fs.writeFileSync(file, '<dict>\n\t<key>A</key>\n\t<string>a</string>\n\t<key>NSCameraUsageDescription</key>\n\t<string>x</string>\n\t<key>NSMicrophoneUsageDescription</key>\n\t<string>y</string>\n</dict>');
  removeUnusedPermissions(file); assert.equal(fs.readFileSync(file, 'utf8'), '<dict>\n\t<key>A</key>\n\t<string>a</string>\n</dict>');
});
