'use strict';
// Playlist health summary (shell/playlist-health.js): row shaping, expiry
// formatting, attention flagging and tolerance of missing inputs.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadUmd } = require('./load-umd.cjs');

const H = loadUmd('playlist-health.js', {});
const plain = (x) => JSON.parse(JSON.stringify(x));
const byId = (rows) => Object.fromEntries(rows.map((r) => [r.id, r]));

test('healthy playlist summarizes without warnings', () => {
  const out = H.summarize({
    account: { status: 'Active', expires: Date.UTC(2027, 0, 15), trial: false, expired: false, problem: '', message: '' },
    playlistName: 'Home Fiber',
    countsLine: '28,426 channels · 159,012 movies · 64,167 series',
    refreshedAgo: '2 hours ago',
    storageSizes: { cache: '12 MB', guide: '3 MB', metadata: '8 MB' },
  });
  assert.equal(out.needsAttention, false);
  assert.equal(out.headline, 'This playlist is healthy.');
  const rows = byId(plain(out.rows));
  assert.equal(rows.playlist.value, 'Home Fiber');
  assert.equal(rows.status.tone, 'good');
  assert.equal(rows.counts.value, '28,426 channels · 159,012 movies · 64,167 series');
  assert.equal(rows.refreshed.value, '2 hours ago');
  assert.equal(rows['storage-guide'].value, '3 MB');
});

test('expired trial flags attention with the account message', () => {
  const out = H.summarize({
    account: { status: 'Expired', expires: Date.UTC(2026, 9, 22), trial: true, expired: true, problem: 'expired', message: 'Your provider trial expired.' },
    playlistName: 'Trial',
    countsLine: '10 channels · 5 movies · 2 series',
    refreshedAgo: 'yesterday',
    storageSizes: {},
  });
  assert.equal(out.needsAttention, true);
  assert.equal(out.headline, 'Your provider trial expired.');
  const rows = byId(plain(out.rows));
  assert.equal(rows.status.tone, 'bad');
  assert.equal(rows.expires.label, 'Trial ends');
  assert.equal(rows.expires.tone, 'bad');
});

test('inactive (non-expired) accounts flag attention too', () => {
  const out = H.summarize({ account: { status: 'Disabled', expired: false, problem: 'inactive', message: 'Contact your provider.' } });
  assert.equal(out.needsAttention, true);
  assert.equal(out.headline, 'Contact your provider.');
});

test('missing inputs render dashes, never throw', () => {
  const out = H.summarize({});
  assert.equal(out.needsAttention, false);
  assert.equal(out.headline, 'This playlist is healthy.');
  const rows = byId(plain(out.rows));
  assert.equal(rows.playlist.value, '—');
  assert.equal(rows.expires.value, '—');
  assert.equal(rows['storage-cache'].value, '—');
  assert.equal(H.summarize(null).rows.length, 8);
});
