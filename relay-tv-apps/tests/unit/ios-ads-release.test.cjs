'use strict';
// The iPhone app's ad and purchase setup (Info.plist, scripts/check-ads.mjs, the native plugins).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const app = path.join(__dirname, '../../mobile/ios/App/App');
const plist = fs.readFileSync(path.join(app, 'Info.plist'), 'utf8');
const own = (n, unit) => `ca-app-pub-1234567890123456${n}${unit}`;
const sample = (over = {}) => { const u = { banner: own('/', '0000000001'), interstitial: own('/', '0000000002'), open: own('/', '0000000003'), rewarded: own('/', '0000000004'), ...over }; return `<key>GADApplicationIdentifier</key><string>${over.app || own('~', '0000000009')}</string>` + Object.entries(u).filter(([k]) => k !== 'app').map(([k, v]) => `<key>${k}</key><string>${v}</string>`).join(''); };

test('a release with test, mixed, repeated or missing ad ids is refused', async () => {
  const { adProblems } = await import('../../scripts/check-ads.mjs');
  assert.deepEqual(adProblems(sample()), []);
  assert.match(adProblems(sample({ app: 'nonsense' }))[0], /would close/);
  assert.match(adProblems(sample({ banner: 'ca-app-pub-3940256099942544/2435281174' })).join(), /banner ad unit is Google’s test unit/);
  assert.match(adProblems(sample({ open: 'ca-app-pub-9999999999999999/0000000003' })).join(), /another AdMob account/);
  assert.match(adProblems(sample({ open: own('/', '0000000001') })).join(), /used twice/);
  assert.match(adProblems(sample({ rewarded: '' })).join(), /rewarded ad unit is missing/);
});

test('Info.plist has an app id for each start, the tracking explanation and Google’s network list', () => {
  assert.match(plist, /<key>GADApplicationIdentifier<\/key>\s*<string>ca-app-pub-\d{16}~\d{10}<\/string>/); // without it the app closes at once
  assert.match(plist, /<key>NSUserTrackingUsageDescription<\/key>\s*<string>[^<]{40,}<\/string>/);
  const networks = [...plist.matchAll(/<string>([a-z0-9]{10}\.skadnetwork)<\/string>/g)].map((m) => m[1]);
  assert.ok(networks.length >= 49); assert.equal(new Set(networks).size, networks.length); assert.ok(networks.includes('cstr6suwn9.skadnetwork')); // Google's own
});

test('debug builds never use real ad units, and no price is written into the app', () => {
  const ads = fs.readFileSync(path.join(app, 'RelayAdsPlugin.swift'), 'utf8');
  assert.match(ads, /#if DEBUG\s+return test\s+#else/);
  for (const f of ['ios-ads.js', 'ios-settings.js']) assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '../../shell', f), 'utf8'), /[$₹]\s?\d/);
});
