'use strict';
// Sleep timer (shell/sleep-timer.js): presets, countdown, end-of-episode mode,
// once-only firing and labels.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadUmd } = require('./load-umd.cjs');

const S = loadUmd('sleep-timer.js', {});

test('off by default; set validates', () => {
  const t = S.createSleepTimer({ now: () => 1000 });
  assert.equal(t.snapshot().active, false);
  assert.equal(t.poll(), false);
  assert.throws(() => t.set(0), /minutes/i);
  assert.throws(() => t.set(-5), /minutes/i);
  assert.throws(() => t.set('soon'), /minutes/i);
});

test('countdown fires once at expiry', () => {
  let now = 0;
  const t = S.createSleepTimer({ now: () => now });
  t.set(30);
  assert.equal(t.snapshot().active, true);
  assert.equal(t.remaining(), 30 * 60000);
  assert.equal(t.poll(now + 29 * 60000), false);
  assert.equal(t.poll(now + 30 * 60000), true);
  assert.equal(t.snapshot().active, false);
  assert.equal(t.poll(now + 31 * 60000), false);
});

test('cancel disarms; remaining label formats h:mm:ss', () => {
  let now = 0;
  const t = S.createSleepTimer({ now: () => now });
  t.set(90);
  assert.equal(t.snapshot().remainingLabel, '1:30:00');
  t.cancel();
  assert.equal(t.snapshot().active, false);
  assert.equal(t.snapshot().remainingLabel, '');
});

test('end-of-episode arms without a clock and fires on title end only', () => {
  const t = S.createSleepTimer({ now: () => 5000 });
  t.set(-1);
  assert.equal(t.snapshot().endOfEpisode, true);
  assert.equal(t.snapshot().remainingLabel, 'End of episode');
  assert.equal(t.poll(undefined, false), false);
  assert.equal(t.poll(undefined, true), true);
  assert.equal(t.snapshot().active, false);
});

test('minutes clamp at 8 hours; listeners see snapshots', () => {
  let now = 0;
  const t = S.createSleepTimer({ now: () => now });
  const seen = [];
  t.onChange((s) => seen.push(s.active));
  t.set(9999);
  assert.equal(t.snapshot().minutes <= 480, true);
  t.cancel();
  assert.deepEqual(seen, [true, false]);
});

test('short label uses m:ss', () => {
  let now = 0;
  const t = S.createSleepTimer({ now: () => now });
  t.set(15);
  assert.equal(t.snapshot().remainingLabel, '15:00');
});
