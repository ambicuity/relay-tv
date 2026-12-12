'use strict';
// "Download over Wi-Fi only" and "Data saver" decisions (shell/network-policy.js).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadUmd } = require('./load-umd.cjs');
const N = loadUmd('network-policy.js', { JSON, Object });
const plain = (x) => JSON.parse(JSON.stringify(x));

const WIFI = { connected: true, connectionType: 'wifi' };
const CELL = { connected: true, connectionType: 'cellular' };
const OFF = { connected: false, connectionType: 'none' };

test('defaults: Wi-Fi only on, Data saver off; malformed saved prefs fall back to defaults', () => {
  assert.deepEqual(plain(N.readPrefs(null)), { wifiOnly: true, dataSaver: false });
  assert.deepEqual(plain(N.readPrefs('{broken')), { wifiOnly: true, dataSaver: false });
  assert.deepEqual(plain(N.readPrefs('{"wifiOnly":false,"dataSaver":"yes"}')), { wifiOnly: false, dataSaver: false });
});

test('withPref returns a new object and rejects unknown keys', () => {
  const before = N.readPrefs(null);
  const after = N.withPref(before, 'dataSaver', true);
  assert.equal(before.dataSaver, false);
  assert.equal(after.dataSaver, true);
  assert.throws(() => N.withPref(before, 'nope', true), /Unknown network preference/);
});

test('status: missing status counts as connected/unknown; disconnected is always type none', () => {
  assert.deepEqual(plain(N.normalizeStatus(undefined)), { connected: true, type: 'unknown' });
  assert.deepEqual(plain(N.normalizeStatus({ connected: false, connectionType: 'wifi' })), { connected: false, type: 'none' });
  assert.deepEqual(plain(N.normalizeStatus({ connectionType: 'weird' })), { connected: true, type: 'unknown' });
  assert.equal(N.isMetered(CELL), true);
  assert.equal(N.isMetered(WIFI), false);
  assert.equal(N.isMetered({ connected: true, connectionType: 'unknown' }), false);
});

test('downloads wait for Wi-Fi on cellular when Wi-Fi only is on', () => {
  const d = N.downloadDecision({ wifiOnly: true, dataSaver: false }, CELL);
  assert.equal(d.allowed, false);
  assert.equal(d.reason, 'wifi-only');
  assert.equal(d.label, 'Waiting for Wi-Fi');
  assert.equal(N.downloadDecision({ wifiOnly: true }, WIFI).allowed, true);
});

test('Wi-Fi only off: cellular downloads run unless Data saver is on', () => {
  assert.equal(N.downloadDecision({ wifiOnly: false, dataSaver: false }, CELL).allowed, true);
  const d = N.downloadDecision({ wifiOnly: false, dataSaver: true }, CELL);
  assert.equal(d.allowed, false);
  assert.equal(d.reason, 'data-saver');
  assert.match(d.label, /^Waiting for Wi-Fi/);
});

test('offline always waits for a connection, whatever the prefs', () => {
  const d = N.downloadDecision({ wifiOnly: false, dataSaver: false }, OFF);
  assert.equal(d.allowed, false);
  assert.equal(d.reason, 'offline');
  assert.equal(d.label, 'Waiting for a connection');
});

test('unknown connection type (e.g. Ethernet TV box) does not block downloads', () => {
  assert.equal(N.downloadDecision({ wifiOnly: true, dataSaver: true }, { connected: true, connectionType: 'unknown' }).allowed, true);
});

test('playback hints ask for low bitrate only with Data saver on a metered network', () => {
  assert.equal(N.playbackHints({ dataSaver: true }, CELL).lowBitrate, true);
  assert.equal(N.playbackHints({ dataSaver: true }, WIFI).lowBitrate, false);
  assert.equal(N.playbackHints({ dataSaver: false }, CELL).lowBitrate, false);
});

test('decisionChanged reports only flips of the allowed state', () => {
  const prefs = { wifiOnly: true };
  assert.equal(N.decisionChanged(prefs, WIFI, CELL), true);
  assert.equal(N.decisionChanged(prefs, CELL, OFF), false);
  assert.equal(N.decisionChanged(prefs, CELL, WIFI), true);
});
