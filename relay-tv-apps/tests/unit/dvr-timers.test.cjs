'use strict';
// DVR timers (shell/dvr-timers.js): validation, recurrence expansion, overlap
// and conflict detection, schedule view, storage safety.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadUmd } = require('./load-umd.cjs');

const D = loadUmd('dvr-timers.js', {});
const plain = (x) => JSON.parse(JSON.stringify(x));
const T0 = Date.UTC(2026, 10, 3, 18, 0, 0);
const H = 3600000;
const timer = (over) => Object.assign({ channelSid: '7', channelName: 'News 24', title: 'Evening News', start: T0 + H, end: T0 + 2 * H }, over);

test('add validates the range and the kind', () => {
  const t = D.createTimers({ now: () => T0 });
  assert.throws(() => t.add({}), /valid time/i);
  assert.throws(() => t.add(timer({ title: ' ' })), /title is required/i);
  assert.throws(() => t.add(timer({ end: T0 })), /end must be after/i);
  assert.throws(() => t.add(timer({ start: T0, end: T0 + 13 * H })), /12 hours/i);
  assert.throws(() => t.add(timer({ kind: 'monthly' })), /unknown timer kind/i);
  assert.throws(() => t.add(timer({ start: 'soon', end: T0 })), /valid time/i);
});

test('re-adding the same slot replaces it; list stays sorted', () => {
  const t = D.createTimers({ now: () => T0 });
  t.add(timer({ start: T0 + 3 * H, end: T0 + 4 * H }));
  t.add(timer({}));
  t.add(timer({ title: 'Updated' }));
  assert.equal(t.list().length, 2);
  assert.equal(t.list()[0].title, 'Updated');
  assert.ok(t.list()[0].start < t.list()[1].start);
});

test('daily and weekly timers expand into airings within the horizon only', () => {
  const t = D.createTimers({ now: () => T0 });
  const d = t.add(timer({ kind: 'daily', start: T0 + H, end: T0 + 2 * H }));
  assert.equal(t.airings(d, T0, T0 + 3 * 24 * H).length, 3);
  assert.equal(t.airings(d, T0 + 10 * 24 * H, T0 + 11 * 24 * H).length, 1);
  const w = t.add(timer({ kind: 'weekly', channelSid: '9', start: T0 + H, end: T0 + 2 * H }));
  assert.equal(t.airings(w, T0, T0 + 15 * 24 * H).length, 3);
  const once = t.add(timer({ kind: 'once', channelSid: '5', start: T0 + H, end: T0 + 2 * H }));
  assert.equal(t.airings(once, T0, T0 + 30 * 24 * H).length, 1);
  assert.equal(t.airings(once, T0 + 3 * H, T0 + 4 * H).length, 0, 'past airings excluded');
});

test('overlapping airings conflict, including across recurrences; touching edges do not', () => {
  const t = D.createTimers({ now: () => T0 });
  t.add(timer({ channelSid: '7', start: T0 + H, end: T0 + 2 * H }));
  const hits = t.conflicts(timer({ channelSid: '9', start: T0 + 1.5 * H, end: T0 + 3 * H }));
  assert.equal(hits.length, 1);
  assert.equal(hits[0].overlapStart, T0 + 1.5 * H);
  const edge = t.conflicts(timer({ channelSid: '9', start: T0 + 2 * H, end: T0 + 3 * H }));
  assert.equal(edge.length, 0, 'back-to-back is fine');
  const daily = t.conflicts(timer({ kind: 'daily', channelSid: '9', start: T0 + 1.5 * H, end: T0 + 2.5 * H }), 3 * 24 * H);
  assert.equal(daily.length, 1, 'only the overlapping recurrence conflicts');
});

test('upcoming merges every timer soonest-first; remove drops timers', () => {
  const t = D.createTimers({ now: () => T0 });
  t.add(timer({ title: 'Late', start: T0 + 5 * H, end: T0 + 6 * H }));
  t.add(timer({ title: 'Soon', channelSid: '8', start: T0 + H, end: T0 + 2 * H }));
  const up = t.upcoming(24 * H);
  assert.deepEqual(plain(up.map((u) => u.title)), ['Soon', 'Late']);
  t.remove(t.list()[0].id);
  assert.equal(t.list().length, 1);
  assert.throws(() => t.remove('nope'), /does not exist/i);
});

test('caps at fifty timers and survives corrupt storage', () => {
  const t = D.createTimers({ now: () => T0, store: { load: () => null, save: () => { throw new Error('full'); } } });
  assert.throws(() => t.add(timer({})), /full/);
  assert.deepEqual(plain(t.list()), []);
  const r = D.createTimers({ now: () => T0 });
  for (let i = 0; i < 50; i++) r.add(timer({ channelSid: 'c' + i, start: T0 + i * H, end: T0 + i * H + 1800000 }));
  assert.throws(() => r.add(timer({ channelSid: 'overflow', start: T0, end: T0 + H })), /too many timers/i);
});
