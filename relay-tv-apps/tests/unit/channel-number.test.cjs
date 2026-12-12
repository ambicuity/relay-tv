'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadUmd } = require('./load-umd.cjs');

const CN = loadUmd('channel-number.js');

// A manual clock: timers run only when the test advances time.
function fakeTimers() {
  let now = 0, id = 0;
  const timers = new Map();
  return {
    setTimeout: (fn, ms) => { id += 1; timers.set(id, { fn, at: now + ms }); return id; },
    clearTimeout: (t) => { timers.delete(t); },
    advance(ms) {
      now += ms;
      for (const [t, { fn, at }] of [...timers]) if (at <= now) { timers.delete(t); fn(); }
    },
    pending: () => timers.size,
  };
}
function entry(extra) {
  const clock = fakeTimers(), commits = [], changes = [];
  const e = CN.createEntry({ setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, onCommit: (v) => commits.push(v), onChange: (v) => changes.push(v), ...extra });
  return { e, clock, commits, changes };
}

test('digits accumulate and commit after the 1.5 s timeout', () => {
  const { e, clock, commits } = entry();
  e.push('1'); clock.advance(1000); e.push('0'); clock.advance(1000); e.push('3');
  assert.equal(e.value(), '103');
  assert.equal(e.active(), true);
  clock.advance(1499);
  assert.deepEqual(commits, []);
  clock.advance(1);
  assert.deepEqual(commits, ['103']);
  assert.equal(e.active(), false);
  assert.equal(clock.pending(), 0);
});

test('OK commits immediately and the 4th digit commits on its own', () => {
  const a = entry();
  a.e.push('4'); a.e.push('2');
  assert.equal(a.e.commit(), '42');
  assert.deepEqual(a.commits, ['42']);
  assert.equal(a.clock.pending(), 0);
  const b = entry();
  ['1', '2', '3', '4'].forEach((d) => b.e.push(d));
  assert.deepEqual(b.commits, ['1234']);
  assert.equal(b.e.active(), false);
});

test('cancel discards the digits without committing; non-digits are refused', () => {
  const { e, clock, commits, changes } = entry();
  assert.equal(e.push('x'), false);
  e.push('7');
  assert.equal(e.cancel(), true);
  clock.advance(5000);
  assert.deepEqual(commits, []);
  assert.deepEqual(changes, ['7', '']);
  assert.equal(e.cancel(), false);
  assert.equal(e.commit(), '');
  assert.deepEqual(commits, []);
});

test('digitOf reads keys, remote keyCodes and the numpad, ignoring modified keys', () => {
  assert.equal(CN.digitOf({ key: '5' }), '5');
  assert.equal(CN.digitOf({ key: 'Unidentified', keyCode: 51 }), '3');
  assert.equal(CN.digitOf({ key: '', keyCode: 96 }), '0');
  assert.equal(CN.digitOf({ key: '1', metaKey: true }), null); // ⌘1 is the design's Home shortcut
  assert.equal(CN.digitOf({ key: '!', keyCode: 49, shiftKey: true }), null);
  assert.equal(CN.digitOf({ key: 'a', keyCode: 65 }), null);
  assert.equal(CN.digitOf(null), null);
});

test('findChannel matches the channel number, ignoring leading zeros', () => {
  const channels = [{ i: 0, num: '101', name: 'One' }, null, { i: 2, num: '7', name: 'Seven' }, { i: 3, num: 'A1', name: 'Alpha' }];
  assert.equal(CN.findChannel(channels, '101').name, 'One');
  assert.equal(CN.findChannel(channels, '007').name, 'Seven');
  assert.equal(CN.findChannel(channels, 'A1').name, 'Alpha');
  assert.equal(CN.findChannel(channels, '123'), null);
  assert.equal(CN.findChannel(channels, ''), null);
  assert.equal(CN.findChannel(null, '1'), null);
});

test('favoritesFirst is a stable partition for indices and channel objects, never mutating', () => {
  const favs = { 3: 1, 1: 1, 5: 0 };
  const list = [0, 1, 2, 3, 4, 5];
  const out = [...CN.favoritesFirst(list, favs)];
  assert.deepEqual(out, [1, 3, 0, 2, 4, 5]);
  assert.deepEqual(list, [0, 1, 2, 3, 4, 5]);
  const rows = list.map((i) => ({ i }));
  assert.deepEqual([...CN.favoritesFirst(rows, favs)].map((r) => r.i), [1, 3, 0, 2, 4, 5]);
  assert.deepEqual([...CN.favoritesFirst(list, null)], list);
  assert.notEqual(CN.favoritesFirst(list, null), list);
  assert.equal(CN.favoritesFirst(undefined, favs).length, 0);
});

test('Favorites first defaults on for TV only; an explicit preference wins', () => {
  assert.equal(CN.favoritesFirstEnabled({}, true), true);
  assert.equal(CN.favoritesFirstEnabled({}, false), false);
  assert.equal(CN.favoritesFirstEnabled(undefined, true), true);
  assert.equal(CN.favoritesFirstEnabled({ favFirst: false }, true), false);
  assert.equal(CN.favoritesFirstEnabled({ favFirst: true }, false), true);
});
