'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createPrefs, DEFAULTS, ASPECTS, SPEEDS } = require('./load-umd.cjs').loadUmd('player-prefs.js');

function memoryStorage(initial) {
  const map = new Map(Object.entries(initial || {}));
  return { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)), removeItem: (k) => map.delete(k), map };
}

test('prefs start from defaults and persist validated changes as a new object', () => {
  const storage = memoryStorage();
  const prefs = createPrefs({ storage, key: 'relay.player.test' });
  const before = prefs.get();
  assert.equal(JSON.stringify(before), JSON.stringify(DEFAULTS));
  const after = prefs.set({ aspect: 'fill', brightness: 0.4, volume: 2, speed: 1.5 });
  assert.notEqual(after, before, 'a new object is returned');
  assert.equal(before.aspect, 'fit', 'the previous object is untouched');
  assert.equal(after.aspect, 'fill');
  assert.equal(after.brightness, 0.4);
  assert.equal(after.volume, 1, 'volume is clamped to 0..1');
  assert.equal(after.speed, 1.5);
  const stored = JSON.parse(storage.getItem('relay.player.test'));
  assert.equal(stored.aspect, 'fill');
  assert.equal(stored.speed, undefined, 'speed is a session preference, never persisted');
});

test('prefs reject unknown values and corrupt storage without throwing', () => {
  const storage = memoryStorage({ 'relay.player.v1': '{not json' });
  const prefs = createPrefs({ storage });
  assert.equal(prefs.get().aspect, 'fit');
  const p = prefs.set({ aspect: 'banana', deinterlace: 'sometimes', subtitleSize: 900, speed: 9 });
  assert.equal(p.aspect, 'fit');
  assert.equal(p.deinterlace, 'auto');
  assert.equal(p.subtitleSize, 40, 'subtitle size is clamped to the allowed range');
  assert.equal(p.speed, 2, 'speed is clamped to the allowed range');
  assert.ok(ASPECTS.some((a) => a.id === 'fill'));
  assert.ok(SPEEDS.includes(1));
});

test('subscribers are told about every change and storage failures are tolerated', () => {
  const storage = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } };
  const prefs = createPrefs({ storage });
  const seen = [];
  const off = prefs.subscribe((p) => seen.push(p.brightness));
  prefs.set({ brightness: 0.5 });
  prefs.set({ brightness: 0.7 });
  off();
  prefs.set({ brightness: 0.9 });
  assert.equal(JSON.stringify(seen), JSON.stringify([0.5, 0.7]));
  assert.equal(prefs.get().brightness, 0.9, 'the in-memory value is kept even when storage fails');
});
