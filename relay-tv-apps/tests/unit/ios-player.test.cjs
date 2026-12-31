'use strict';
// iPhone player and settings logic: touches on the turned full-screen picture (shell/ios-scrub.js), saved app
// settings (shell/ios-prefs.js) and title clean-up (shell/ios-format.js).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadUmd } = require('./load-umd.cjs');
const plain = (v) => JSON.parse(JSON.stringify(v));
const Scrub = loadUmd('ios-scrub.js', {});
const Prefs = loadUmd('ios-prefs.js', {});
const Format = loadUmd('ios-format.js', {});
const SCREEN = { left: 0, top: 0, width: 390, height: 844 };
const storage = (seed) => { const m = new Map(Object.entries(seed || {})); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) }; };

test('an upright picture reads touches as they are', () => {
  assert.deepEqual(plain(Scrub.toLocal(100, 60, { left: 0, top: 50, width: 390, height: 219 }, false)), { x: 100, y: 10, width: 390, height: 219 });
});

test('on the turned full-screen picture, down the phone is to the right of the picture', () => {
  assert.deepEqual(plain(Scrub.toLocal(390, 0, SCREEN, true)), { x: 0, y: 0, width: 844, height: 390 });
  assert.deepEqual(plain(Scrub.toLocal(195, 844, SCREEN, true)), { x: 844, y: 195, width: 844, height: 390 });
  assert.deepEqual(plain(Scrub.toLocal(0, 422, SCREEN, true)), { x: 422, y: 390, width: 844, height: 390 });
});

test('scrubbing follows the finger on the bar and gets finer as the finger moves away from it', () => {
  assert.equal(Scrub.step(0.5, 39, 390, 0), 0.6);
  assert.equal(Scrub.step(0.5, 39, 390, 30), 0.6, 'a finger is never exactly on the bar');
  const far = Scrub.step(0.5, 39, 390, 200);
  assert.ok(far > 0.5 && far < 0.55, String(far));
  assert.equal(Scrub.step(0.98, 39, 390, 0), 1);
  assert.equal(Scrub.step(0.02, -39, 390, 0), 0);
});

test('jumps add up from where the last one is going, and stay inside the title', () => {
  assert.equal(Scrub.jump(100, 1, 10, 3600), 110);
  assert.equal(Scrub.jump(4, -1, 10, 3600), 0);
  assert.equal(Scrub.jump(3595, 1, 10, 3600), 3599);
  assert.equal(Scrub.jump(100, 1, 10, 0), null, 'nothing to jump in before the length is known');
});

test('the picture is split into back, middle and forward', () => {
  assert.deepEqual([10, 420, 840].map((x) => Scrub.side(x, 844)), [-1, 0, 1]);
});

test('settings: defaults, only offered values, kept after a relaunch', () => {
  const disk = storage(), p = Prefs.create(disk);
  assert.equal(p.get('theme'), 'System');
  assert.equal(p.get('update'), 'Daily');
  p.set('theme', 'Dark'); p.set('launch', 'Live TV'); p.set('cleanNames', true);
  p.set('theme', 'Purple'); p.set('nonsense', 1); p.set('groupSimilar', 'yes');
  const again = Prefs.create(disk);
  assert.deepEqual([again.get('theme'), again.get('launch'), again.get('cleanNames'), again.get('groupSimilar'), again.get('nonsense')], ['Dark', 'Live TV', true, false, undefined]);
  assert.equal(Prefs.create(storage({ [Prefs.KEY]: '{broken' })).get('theme'), 'System');
});

test('a user agent is one printable line, or the app’s own', () => {
  const p = Prefs.create(storage());
  p.set('userAgent', '  VLC/3.0.20 LibVLC/3.0.20 ');
  assert.equal(p.get('userAgent'), 'VLC/3.0.20 LibVLC/3.0.20');
  p.set('userAgent', 'Bad\r\nX-Injected: 1');
  assert.equal(p.get('userAgent'), 'VLC/3.0.20 LibVLC/3.0.20', 'refused');
  p.set('userAgent', '');
  assert.equal(p.get('userAgent'), '');
});

test('listeners hear a change once, and not a repeated value', () => {
  const p = Prefs.create(storage()), seen = [];
  p.onChange((k) => seen.push(k));
  p.set('epgStyle', 'Greyscale'); p.set('epgStyle', 'Greyscale');
  assert.deepEqual(seen, ['epgStyle']);
});

test('a playlist is out of date by the chosen interval', () => {
  const now = Date.parse('2026-12-30T12:00:00Z'), ago = (h) => new Date(now - h * 3600e3).toISOString();
  assert.equal(Prefs.isStale('Daily', ago(25), now), true);
  assert.equal(Prefs.isStale('Daily', ago(5), now), false);
  assert.equal(Prefs.isStale('Weekly', ago(25), now), false);
  assert.equal(Prefs.isStale('Never', ago(9999), now), false);
  assert.equal(Prefs.isStale('Every launch', ago(1), now), true);
  assert.equal(Prefs.isStale('Daily', '', now), false, 'an unknown date does not download everything again');
});

test('names lose provider prefixes and quality tags, never the whole name', () => {
  for (const [raw, clean] of [['EN - The Hunger Games (2012)', 'The Hunger Games (2012)'], ['|DE| Dark', 'Dark'], ['4K-FR - Lupin', 'Lupin'], ['[MULTI] Black Clover', 'Black Clover'], ['MULTI Black Clover', 'Black Clover'],
    ['Dune 4K HDR', 'Dune'], ['Se7en', 'Se7en'], ['IT - Welcome to Derry', 'Welcome to Derry'], ['X-Men', 'X-Men'], ['UP', 'UP'], ['Catch-22', 'Catch-22'], ['4K', '4K'], ['FR| Dune', 'Dune'], ['IN | Dune', 'Dune'], ['WALL|E', 'WALL|E'], ['', '']]) assert.equal(Format.cleanTitle(raw), clean, raw);
});

test('versions of one title share a key; different years do not', () => {
  assert.equal(Format.titleKey('EN - Dune (2021)'), Format.titleKey('FR - Dune (2021) 4K'));
  assert.notEqual(Format.titleKey('Dune (1984)'), Format.titleKey('Dune (2021)'));
  assert.equal(Format.titleKey('千と千尋'), '千と千尋');
});
