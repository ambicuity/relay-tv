'use strict';
// App Store upload and review requirements that a normal Xcode build does not enforce.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ios = path.join(__dirname, '../../mobile/ios/App');
const read = (file) => fs.readFileSync(path.join(ios, file), 'utf8');
const plist = read('App/Info.plist');
const project = read('App.xcodeproj/project.pbxproj');
const downloads = read('App/RelayDownloadsPlugin.swift');
const valueAfter = (source, key, pattern) => (new RegExp(`<key>${key}</key>\\s*${pattern}`).exec(source) || [])[1];

test('Info.plist explains the camera and local network prompts', () => {
  assert.ok(valueAfter(plist, 'NSCameraUsageDescription', '<string>([^<]{20,})</string>'));
  assert.ok(valueAfter(plist, 'NSLocalNetworkUsageDescription', '<string>([^<]{20,})</string>'));
});

test('Info.plist declares export compliance, a 64-bit device and picture-in-picture audio', () => {
  assert.equal(valueAfter(plist, 'ITSAppUsesNonExemptEncryption', '<(true|false)/>'), 'false');
  assert.match(plist, /<key>UIRequiredDeviceCapabilities<\/key>\s*<array>\s*<string>arm64<\/string>\s*<\/array>/);
  assert.match(plist, /<key>UIBackgroundModes<\/key>\s*<array>\s*<string>audio<\/string>\s*<\/array>/);
});

test('the portrait-only app targets iPhone (iPad multitasking requires every orientation)', () => {
  const families = [...project.matchAll(/TARGETED_DEVICE_FAMILY = ([^;]+);/g)].map((m) => m[1]);
  assert.deepEqual(families, ['1', '1']);
});

test('the privacy manifest is bundled and covers the disk space API', () => {
  const manifest = read('App/PrivacyInfo.xcprivacy');
  assert.match(manifest, /NSPrivacyAccessedAPICategoryDiskSpace/);
  assert.match(manifest, /E174\.1/);
  assert.match(project, /PrivacyInfo\.xcprivacy in Resources \*\/,/);
});

test('downloads survive app updates, stay out of iCloud backup and do not crash on a full disk', () => {
  assert.match(downloads, /isExcludedFromBackup = true/);
  assert.match(downloads, /write\(contentsOf:/);
  assert.doesNotMatch(downloads, /handle\.write\(data\)/); // raises an uncatchable exception when the disk is full
  assert.match(downloads, /static func resolve\(/); // the container path changes with every update
});

test('every Capacitor plugin the app depends on is linked into the iOS project', () => {
  const spm = read('CapApp-SPM/Package.swift');
  const deps = Object.keys(JSON.parse(fs.readFileSync(path.join(ios, '../../package.json'), 'utf8')).dependencies);
  for (const name of deps.filter((d) => !/\/(android|ios|core)$/.test(d))) assert.ok(spm.includes(`node_modules/${name}"`), name);
});

test('the launch screen centres a small icon: iOS draws black instead of an oversized launch image', () => {
  const fs = require('node:fs'), path = require('node:path');
  const app = path.join(__dirname, '../../mobile/ios/App/App');
  const set = path.join(app, 'Assets.xcassets/Splash.imageset');
  const board = fs.readFileSync(path.join(app, 'Base.lproj/LaunchScreen.storyboard'), 'utf8');
  assert.match(board, /image="Splash"/);
  assert.match(board, /firstAttribute="centerX"/);
  assert.match(board, /firstAttribute="centerY"/);
  assert.doesNotMatch(board, /systemBackgroundColor/);
  const { images } = JSON.parse(fs.readFileSync(path.join(set, 'Contents.json'), 'utf8'));
  assert.deepEqual(fs.readdirSync(set).filter((f) => f.endsWith('.png')).sort(), images.map((i) => i.filename).sort());
  for (const { filename, scale } of images) {
    assert.equal(fs.readFileSync(path.join(set, filename)).readUInt32BE(16), 144 * parseInt(scale, 10), filename);
  }
});
