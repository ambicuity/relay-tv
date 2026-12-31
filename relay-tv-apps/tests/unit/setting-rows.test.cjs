'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadUmd } = require('./load-umd.cjs');
let opened = null;
const R = loadUmd('setting-rows.js', { __relayDropdown: { open: (c) => { opened = c; } } });

test('a yes/no setting is a switch: the row and the knob both flip it once', () => {
  const seen = [];
  const row = R.toggle(true, (on) => seen.push(on));
  assert.equal(row.isToggle, true);
  assert.equal(row.knobX, '20px');
  row.click();
  let stopped = 0;
  row.toggle({ stopPropagation: () => { stopped += 1; } });
  assert.deepEqual(seen, [false, false]);
  assert.equal(stopped, 1, 'the row behind the knob does not flip it back');
});

test('a switch can use the look of the design it is shown in', () => {
  assert.equal(R.toggle(false, () => {}, (on) => ({ swBg: on ? 'a' : 'b', knobX: '1px' })).swBg, 'b');
});

test('a setting with several values opens a list, and only a different choice is saved', () => {
  const picked = [];
  R.choose('Limit', [{ label: 'A', value: 1 }, { label: 'B', value: 2 }], 1, (v) => picked.push(v));
  assert.equal(opened.title, 'Limit');
  assert.equal(opened.current, 1);
  opened.onPick(1); opened.onPick(2);
  assert.deepEqual(picked, [2]);
});
