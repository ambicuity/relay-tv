'use strict';
// The iPhone's app settings: validation, storage, and the shared code that reads them.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadUmd } = require('./load-umd.cjs');
const Prefs = loadUmd('ios-prefs.js', { JSON, Object, Number, Math, String, Date, Infinity });

function memory(initial) { const data = new Map(initial ? [[Prefs.KEY, initial]] : []); return { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, v) }; }

test('settings are kept, announced, and wrong values are refused', () => {
  const storage = memory(), prefs = Prefs.create(storage), heard = [];
  prefs.onChange((k) => heard.push(k));
  assert.equal(prefs.set('theme', 'Dark'), 'Dark');
  assert.equal(prefs.set('theme', 'Pink'), 'Dark');
  assert.equal(prefs.set('zapDelay', 750), 750);
  assert.equal(prefs.set('zapDelay', 99999), 750);
  assert.equal(prefs.set('cleanNames', 'yes'), false);
  assert.equal(prefs.set('nothing', 1), undefined);
  assert.deepEqual(heard, ['theme', 'zapDelay']);
  assert.equal(Prefs.create(storage).get('theme'), 'Dark');
});

test('a user agent is one line of plain text', () => {
  const prefs = Prefs.create(memory());
  assert.equal(prefs.set('userAgent', ' Player/1.0 (iPhone) '), 'Player/1.0 (iPhone)');
  for (const bad of ['a\r\nX-Other: 1', 'é', 'x'.repeat(201)]) assert.equal(prefs.set('userAgent', bad), 'Player/1.0 (iPhone)');
  assert.equal(prefs.set('userAgent', ''), '');
});

test('a damaged record falls back to the defaults, field by field', () => {
  assert.equal(Prefs.create(memory('{oops')).get('theme'), 'System');
  const prefs = Prefs.create(memory(JSON.stringify({ theme: 'Neon', epgStyle: 'Greyscale' })));
  assert.equal(prefs.get('theme'), 'System'); assert.equal(prefs.get('epgStyle'), 'Greyscale');
});

test('playlists are out of date after the chosen time, never with Never', () => {
  const now = Date.parse('2026-12-30T12:00:00Z'), ago = (h) => new Date(now - h * 3600e3).toISOString();
  assert.equal(Prefs.isStale('Daily', ago(23), now), false); assert.equal(Prefs.isStale('Daily', ago(25), now), true);
  assert.equal(Prefs.isStale('Weekly', ago(100), now), false); assert.equal(Prefs.isStale('Every 3 days', ago(73), now), true);
  assert.equal(Prefs.isStale('Every launch', ago(0.01), now), true); assert.equal(Prefs.isStale('Never', ago(9999), now), false);
  assert.equal(Prefs.isStale('Daily', '', now), false, 'an unknown date never causes a download');
});

test('live buffer: whole range only', () => {
  const R = loadUmd('player-prefs.js', { JSON, Object, Number, Math, String }), prefs = R.createPrefs({ storage: null });
  assert.equal(prefs.get().liveBuffer, 4);
  assert.equal(prefs.set({ liveBuffer: 12 }).liveBuffer, 12); assert.equal(prefs.set({ liveBuffer: 500 }).liveBuffer, R.LIVE_BUFFER.max);
});

test('nothing sent to a provider has a fixed user agent only', () => {
  for (const f of ['provider-runtime.js', 'provider-client.js', 'mobile-downloads.js', 'xmltv-sources.js']) {
    const source = fs.readFileSync(path.join(__dirname, '../../shell', f), 'utf8');
    assert.doesNotMatch(source, /'User-Agent': 'RelayTV/, f);
  }
});
