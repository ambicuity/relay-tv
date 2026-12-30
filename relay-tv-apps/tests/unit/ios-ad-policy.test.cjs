'use strict';
// When ads, the rating question and the paid unlock may appear (shell/ios-ad-policy.js).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadUmd } = require('./load-umd.cjs');
const A = loadUmd('ios-ad-policy.js', { Object, Number, String, JSON, Math, Date });
const MIN = 60000, now = 1.8e12;
const s = (x) => ({ ...A.EMPTY, launches: 5, firstAt: now - 10 * 864e5, ...x });

test('nobody who paid, earned a free hour or uses a children’s profile sees an ad', () => {
  assert.equal(A.isServed({ owned: false, isKids: false, state: s(), now }), true);
  assert.equal(A.isServed({ owned: true, isKids: false, state: s(), now }), false);
  assert.equal(A.isServed({ owned: false, isKids: true, state: s(), now }), false);
  assert.equal(A.isServed({ owned: false, isKids: false, state: s({ freeUntil: now + 1 }), now }), false);
  assert.equal(A.isServed({ owned: false, isKids: false, state: s({ freeUntil: now }), now }), true);
  assert.equal(A.isServed({ owned: false, isKids: false, state: s({ freeUntil: now + 9e9 }), now }), true, 'a clock moved back cannot give more than the hour');
});

test('full-screen ads keep their distance, and only follow a natural pause', () => {
  assert.equal(A.canInterrupt(s({ fullAt: now - 3 * MIN }), now), false);
  assert.equal(A.canInterrupt(s({ fullAt: now - 4 * MIN }), now), true);
  assert.equal(A.canInterrupt(s({ launches: 1 }), now), false, 'not on the first start');
  assert.equal(A.afterVideo(s(), 59e3, now), false); assert.equal(A.afterVideo(s(), 61e3, now), true);
  assert.equal(A.afterTitles(s(), 3, now), false); assert.equal(A.afterTitles(s(), 4, now), true);
});

test('the app-open ad waits for the third start, or a real absence', () => {
  assert.equal(A.onOpen(s({ launches: 2 }), Infinity, now), false);
  assert.equal(A.onOpen(s({ launches: 3 }), Infinity, now), true);
  assert.equal(A.onOpen(s(), 2 * MIN, now), false); assert.equal(A.onOpen(s(), 10 * MIN, now), true);
  assert.equal(A.onOpen(s({ fullAt: now - MIN }), Infinity, now), false);
});

test('the rating question comes after several good sessions, once per version, with months between', () => {
  const good = { goodVideos: 3, firstAt: now - 4 * 864e5 };
  assert.equal(A.canAskRating(s(good), '2.0.0', now), true);
  assert.equal(A.canAskRating(s({ ...good, goodVideos: 2 }), '2.0.0', now), false);
  assert.equal(A.canAskRating(s({ ...good, firstAt: now - 864e5 }), '2.0.0', now), false);
  assert.equal(A.canAskRating(s({ ...good, ratedVersion: '2.0.0', ratedAt: now - 400 * 864e5 }), '2.0.0', now), false);
  assert.equal(A.canAskRating(s({ ...good, ratedVersion: '1.9', ratedAt: now - 30 * 864e5 }), '2.0.0', now), false);
  assert.equal(A.canAskRating(s({ ...good, ratedVersion: '1.9', ratedAt: now - 130 * 864e5 }), '2.0.0', now), true);
});

test('damaged saved data starts afresh', () => {
  for (const bad of [null, '', 'x', '[]', '{"launches":"9","fullAt":-4,"ratedVersion":7}']) assert.deepEqual({ ...A.parse(bad) }, { ...A.EMPTY });
  assert.equal(A.parse('{"launches":4}').launches, 4);
});
