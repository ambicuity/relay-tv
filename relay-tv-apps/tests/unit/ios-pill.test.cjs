'use strict';
// Movement of the tab bar's glass (shell/ios-pill.js) and which way pages slide (shell/ios-motion.js).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadUmd } = require('./load-umd.cjs');
const Pill = loadUmd('ios-pill.js', {});
function motion() {
  const window = {}, document = { addEventListener() {} };
  loadUmd('ios-motion.js', { window, document, Element: { prototype: {} } });
  return window.__relayIosMotion;
}

test('the glass starts where it is, passes its goal slightly, and rests exactly on it', () => {
  const p = Pill.path(0, 100, 1);
  assert.deepEqual([p[0].x, p.at(-1).x, p[0].scale, p.at(-1).scale], [0, 100, 1, 1]);
  const furthest = Math.max(...p.map((s) => s.x));
  assert.ok(furthest > 100 && furthest < 104, String(furthest));
  assert.ok(Math.max(...p.map((s) => s.scale)) > 1.12, 'it lifts on the way');
});

test('no step of the movement jumps', () => {
  const p = Pill.path(0, 100, 1);
  p.slice(1).forEach((s, i) => { assert.ok(Math.abs(s.x - p[i].x) < 13, `step ${i}: ${s.x - p[i].x}`); assert.ok(Math.abs(s.scale - p[i].scale) < 0.04); });
});

test('a new choice halfway continues from the size it has', () => assert.ok(Pill.path(40, 0, 1.16)[0].scale >= 1.16));

test('letting go chooses the nearest tab', () => assert.deepEqual([0, 49, 51, 400].map((x) => Pill.nearest(x, [10, 90, 170])), [0, 0, 1, 2]));

test('tabs slide in their order; opened pages come from the right and go back to it', () => {
  const { step } = motion(), page = (tab, depth = 0, id = tab + depth) => ({ tab, depth, id });
  const plain = (v) => JSON.parse(JSON.stringify(v));
  assert.deepEqual(plain(step(page('home'), page('series'))), { dir: 1, isPush: false });
  assert.deepEqual(plain(step(page('movies'), page('live'))), { dir: -1, isPush: false });
  assert.deepEqual(plain(step(page('live'), page('live', 1))), { dir: 1, isPush: true });
  assert.deepEqual(plain(step(page('live', 1), page('live'))), { dir: -1, isPush: true });
  assert.equal(step(page('live'), page('live')), null);
  assert.equal(step(undefined, page('home')), null, 'the first screen does not slide in');
});
