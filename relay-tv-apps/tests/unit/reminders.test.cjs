'use strict';
// Guide reminders (shell/reminders.js): validation, per-library scoping, due
// computation, once-only firing that survives restarts, pruning and events.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadUmd } = require('./load-umd.cjs');

const R = loadUmd('reminders.js', {});

function memoryStore(saved) {
  let items = saved ? saved.slice() : [];
  return { load: () => items.slice(), save: (next) => { items = next.slice(); }, get items() { return items; } };
}

const T0 = Date.UTC(2026, 10, 3, 18, 0, 0);
const START = T0 + 30 * 60000;

test('add validates channel, title and start', () => {
  const r = R.createReminders({ now: () => T0 });
  assert.throws(() => r.add({}), /programme/i);
  assert.throws(() => r.add({ title: 'News', start: START }), /channel/i);
  assert.throws(() => r.add({ title: ' ', channelSid: '1', start: START }), /title/i);
  assert.throws(() => r.add({ title: 'News', channelSid: '1', start: -5 }), /start/i);
});

test('adding the same programme twice replaces instead of duplicating', () => {
  const r = R.createReminders({ now: () => T0 });
  r.add({ title: 'News', channelSid: '7', start: START });
  r.add({ title: 'News (updated)', channelSid: '7', start: START });
  assert.equal(r.list().length, 1);
  assert.equal(r.list()[0].title, 'News (updated)');
});

test('due honours minutesBefore; check fires once even across restarts', () => {
  const store = memoryStore();
  const r = R.createReminders({ now: () => T0, store });
  r.add({ title: 'Match', channelSid: '9', start: START, minutesBefore: 5 });
  assert.equal(r.due(T0).length, 0); // 30 min away, 5 min notice
  assert.equal(r.due(START - 5 * 60000).length, 1);
  const fired = [];
  assert.equal(r.check((x) => fired.push(x.title), START - 60000).length, 1);
  assert.deepEqual(fired, ['Match']);
  assert.equal(r.check(() => { throw new Error('must not refire'); }, START).length, 0);
  // A restart (new instance, same store) still does not refire.
  const r2 = R.createReminders({ now: () => START, store });
  assert.equal(r2.check(() => { throw new Error('must not refire after restart'); }).length, 0);
});

test('a throwing callback still marks the reminder fired', () => {
  const r = R.createReminders({ now: () => T0 });
  r.add({ title: 'Show', channelSid: '3', start: T0 + 60000, minutesBefore: 5 });
  assert.equal(r.check(() => { throw new Error('ui broken'); }).length, 1);
  assert.equal(r.check(() => { throw new Error('must not refire'); }).length, 0);
});

test('old programmes prune away; list stays capped and sorted', () => {
  let t = T0;
  const r = R.createReminders({ now: () => t });
  r.add({ title: 'Old', channelSid: '1', start: T0 - 7200000, end: T0 - 3600000 });
  r.add({ title: 'Later', channelSid: '2', start: T0 + 7200000 });
  r.add({ title: 'Sooner', channelSid: '3', start: T0 + 3600000 });
  const list = r.list();
  assert.equal(list.length, 2);
  assert.equal(list[0].title, 'Sooner');
});

test('remove and clear work; events fire', () => {
  const r = R.createReminders({ now: () => T0 });
  const events = [];
  r.onChange((e) => events.push(e.type));
  const added = r.add({ title: 'News', channelSid: '1', start: START });
  r.remove(added.id);
  assert.equal(r.list().length, 0);
  r.add({ title: 'News', channelSid: '1', start: START });
  r.clear();
  assert.equal(r.list().length, 0);
  assert.deepEqual(events, ['added', 'removed', 'added', 'cleared']);
});

test('library is dynamic so playlist switches re-scope the instance', () => {
  let lib = 'a';
  const store = {
    load: () => [],
    save: () => {},
  };
  const r = R.createReminders({ now: () => T0, library: () => lib, store });
  assert.equal(r.library, 'a');
  lib = 'b';
  assert.equal(r.library, 'b');
});
