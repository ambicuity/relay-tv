'use strict';
// Android's launch screen: one drawable with the real icon, instead of stretched screenshots of it.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const res = path.join(__dirname, '../../mobile/android/app/src/main/res');
const read = (file) => fs.readFileSync(path.join(res, file), 'utf8');

test('the launch screen centres the app icon on the brand background at any screen shape', () => {
  const splash = read('drawable/splash.xml');
  assert.match(splash, /@color\/splash_background/);
  assert.match(splash, /android:gravity="center"[^>]*android:drawable="@drawable\/splash_icon"/);
  assert.ok(fs.statSync(path.join(res, 'drawable-nodpi/splash_icon.png')).size > 5000);
  const strays = fs.readdirSync(res).filter((dir) => fs.existsSync(path.join(res, dir, 'splash.png')));
  assert.deepEqual(strays, [], 'a density-specific splash.png would override the drawable');
});

test('Android 12 and later use the same background and icon in the system launch screen', () => {
  const styles = read('values/styles.xml');
  assert.match(styles, /name="windowSplashScreenBackground">@color\/splash_background</);
  assert.match(styles, /name="windowSplashScreenAnimatedIcon">@drawable\/splash_system_icon</);
});
