'use strict';
// Per-profile downloads quota (shell/download-quota.js).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadUmd } = require('./load-umd.cjs');
const Q = loadUmd('download-quota.js', { JSON, Object, Number, Math, Array, Infinity });
const GB = Q.GB;
const MB = 1048576;

const items = [
  { id: 'movie:1', state: 'done', size: 3 * GB, received: 3 * GB, profile: 'p1' },
  { id: 'movie:2', state: 'downloading', size: 4 * GB, received: 1 * GB, profile: 'p1' },
  { id: 'movie:3', state: 'done', size: 2 * GB, received: 2 * GB, profile: 'pkid' },
  { id: 'movie:4', state: 'done', size: 500 * MB }, // saved before profile tagging: first profile
];

test('bytes: finished files count their size, unfinished ones what has been received', () => {
  assert.equal(Q.itemBytes(items[0]), 3 * GB);
  assert.equal(Q.itemBytes(items[1]), 1 * GB);
  assert.equal(Q.itemBytes({ state: 'queued', size: 0, received: 0 }), 0);
  assert.equal(Q.itemBytes({ state: 'done', size: 0, received: 7 }), 7);
  assert.equal(Q.itemBytes(null), 0);
});

test('usage is per profile; untagged downloads belong to the first profile', () => {
  const u = Q.usageByProfile(items);
  assert.equal(u.p1, 4 * GB + 500 * MB);
  assert.equal(u.pkid, 2 * GB);
});

test('no quota (default): always allowed', () => {
  const r = Q.check({ items, profileId: 'p1', quota: 0 });
  assert.equal(r.allowed, true);
  assert.equal(r.message, '');
});

test('a profile over its quota is blocked with a clear message; others are not', () => {
  const r = Q.check({ items, profileId: 'p1', quota: 2 * GB, profileName: 'Me' });
  assert.equal(r.allowed, false);
  assert.match(r.message, /^Me’s downloads use 4\.5 GB of the 2 GB limit\. Remove downloads or raise the limit/);
  const kid = Q.check({ items, profileId: 'pkid', quota: 5 * GB });
  assert.equal(kid.allowed, true);
  assert.equal(kid.remaining, 3 * GB);
});

test('exactly at the quota counts as reached', () => {
  assert.equal(Q.check({ items, profileId: 'pkid', quota: 2 * GB }).allowed, false);
});

test('only the offered choices are valid quotas; saving returns a new map', () => {
  assert.deepEqual([...Q.CHOICES], [0, 2 * GB, 5 * GB, 10 * GB, 20 * GB]);
  const before = {};
  const after = Q.withQuota(before, 'p2', 5 * GB);
  assert.deepEqual(before, {});
  assert.equal(Q.quotaFor(after, 'p2'), 5 * GB);
  assert.equal(Q.quotaFor(Q.withQuota(after, 'p2', 0), 'p2'), 0);
  assert.equal(Q.quotaFor({ p2: 3 * GB }, 'p2'), 0, '3 GB is not a choice');
  assert.deepEqual(JSON.parse(JSON.stringify(Q.readQuotas('{bad'))), {});
});

test('the Settings row cycles Unlimited → 2 → 5 → 10 → 20 GB → Unlimited', () => {
  let q = 0; const seen = [];
  for (let i = 0; i < 5; i++) { q = Q.nextChoice(q); seen.push(Q.quotaLabel(q)); }
  assert.deepEqual(seen, ['2 GB', '5 GB', '10 GB', '20 GB', 'Unlimited']);
});
