'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadUmd } = require('./load-umd.cjs');
const L = loadUmd('pro-looks.js', {}), Prefs = loadUmd('ios-prefs.js', {});
const { ICONS } = require('../../desktop/purchase.cjs');
const ROOT = path.join(__dirname, '../..');
const light = (hex) => { const [r, g, b] = [1, 3, 5].map((i) => { const v = parseInt(hex.slice(i, i + 2), 16) / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (a, b) => { const [x, y] = [light(a), light(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

test('every theme is readable: links on white and black, text on the colour', () => {
  for (const t of L.THEMES) { assert.ok(contrast(t.link, '#ffffff') >= 4.5, t.id + ' link'); assert.ok(contrast(t.night, '#000000') >= 4.5, t.id + ' night'); assert.ok(contrast(t.ink, t.color) >= 4.5, t.id + ' ink'); }
});
test('the lists agree everywhere: settings, iPhone icon sets, Mac', () => {
  const ids = (list) => [...list].map((x) => x.id || x).join();
  assert.equal(ids(Prefs.CHOICES.accent), ids(L.THEMES)); assert.equal(ids(Prefs.CHOICES.appIcon), ids(L.ICONS)); assert.equal(ids(ICONS), ids(L.ICONS));
  for (const i of L.ICONS.slice(1)) assert.ok(fs.existsSync(path.join(ROOT, 'mobile/ios/App/App/Assets.xcassets', `AppIcon-${i.id}.appiconset/icon.png`)), i.id);
  const swift = fs.readFileSync(path.join(ROOT, 'mobile/ios/App/App/RelayPurchasePlugin.swift'), 'utf8'); assert.equal(ids(JSON.parse(/let icons = (\[[^\]]*\])/.exec(swift)[1])), ids(L.ICONS));
  assert.match(fs.readFileSync(path.join(ROOT, 'mobile/ios/App/App.xcodeproj/project.pbxproj'), 'utf8'), /INCLUDE_ALL_APPICON_ASSETS = YES/);
});
test('the iPhone app tells Apple which window the payment sheet belongs to', () => {
  const swift = fs.readFileSync(path.join(ROOT, 'mobile/ios/App/App/RelayPurchasePlugin.swift'), 'utf8'); assert.match(swift, /purchase\(confirmIn: scene\)/);
});
test('only the first theme and icon are free, and orange changes no variable', () => {
  assert.equal(L.THEMES.filter((t) => L.isFree(L.THEMES, t.id)).map((t) => t.id).join(), 'Orange'); assert.ok(L.isFree(L.ICONS, 'Standard') && !L.isFree(L.ICONS, 'Night'));
  assert.deepEqual({ ...L.variables(L.THEMES[0], true) }, {}); assert.equal(L.variables(L.theme('Blue'), false)['--ix-accent'], '#0a84ff'); assert.equal(L.theme('nothing').id, 'Orange');
});
test('a backup never carries the purchase to another device', () => {
  const B = require('./load-umd.cjs').loadUmd('backup.js', {});
  assert.deepEqual(['relay.adfree.v1', 'relay.ads.v1', 'relay.mac.icon.v1', 'relay.look.v1'].map((k) => B.included(k)), [false, false, false, true]);
});
