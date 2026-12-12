'use strict';
// Saved playlists registry (shell/playlists.js): validation, dedupe, cap,
// rename/remove, active selection with fallback, per-playlist scope keys.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadUmd } = require('./load-umd.cjs');

const P = loadUmd('playlists.js', {});
const mem = () => { let items = []; return { load: () => items.slice(), save: (n) => { items = n.slice(); } }; };
const T0 = Date.UTC(2026, 10, 3);

test('add validates name, host and kind', () => {
  const r = P.createRegistry({ now: () => T0 });
  assert.throws(() => r.add({}), /address is required/i);
  assert.throws(() => r.add({ name: ' ', host: 'http://x' }), /name is required/i);
  assert.throws(() => r.add({ name: 'P', host: ' ' }), /address is required/i);
  assert.throws(() => r.add({ name: 'P', host: 'http://x', kind: 'stalker' }), /unknown playlist kind/i);
  const e = r.add({ name: ' Home ', host: 'HTTP://Example.com:8080 ', kind: 'xtream', user: 'u1' });
  assert.equal(e.name, 'Home');
  assert.equal(r.active().id, e.id, 'first playlist becomes active');
});

test('re-adding the same address updates the name instead of duplicating', () => {
  const r = P.createRegistry({ now: () => T0 });
  const a = r.add({ name: 'Old', host: 'http://x', user: 'u' });
  const b = r.add({ name: 'New', host: 'http://X/', user: 'u' });
  assert.equal(r.list().length, 1, 'host matches case-insensitively');
  assert.equal(r.list()[0].name, 'New');
  assert.equal(b.id, a.id);
});

test('different users are different playlists; registry caps at ten', () => {
  let t = T0;
  const r = P.createRegistry({ now: () => t });
  r.add({ name: 'A', host: 'http://x', user: 'u1' });
  r.add({ name: 'B', host: 'http://x', user: 'u2' });
  assert.equal(r.list().length, 2);
  for (let i = 0; i < 8; i++) r.add({ name: 'P' + i, host: 'http://h' + i });
  assert.equal(r.list().length, 10);
  assert.throws(() => r.add({ name: 'Full', host: 'http://overflow' }), /too many playlists/i);
});

test('rename, remove and active fallback', () => {
  const r = P.createRegistry({ now: () => T0 });
  const a = r.add({ name: 'A', host: 'http://a' });
  const b = r.add({ name: 'B', host: 'http://b' });
  r.setActive(b.id);
  assert.equal(r.active().id, b.id);
  r.rename(b.id, 'Bee');
  assert.equal(r.active().name, 'Bee');
  assert.throws(() => r.rename('missing', 'X'), /not saved/i);
  r.remove(b.id);
  assert.equal(r.active().id, a.id, 'removing the active playlist falls back to the first');
  assert.throws(() => r.remove('missing'), /not saved/i);
  assert.throws(() => r.setActive('missing'), /not saved/i);
});

test('switching emits and stamps last use; scope keys isolate per-playlist data', () => {
  let t = T0;
  const events = [];
  const r = P.createRegistry({ now: () => t });
  r.onChange((e) => events.push(e.type));
  const a = r.add({ name: 'A', host: 'http://a' });
  const b = r.add({ name: 'B', host: 'http://b' });
  t += 60000;
  r.setActive(b.id);
  assert.ok(r.active().lastUsedAt > a.lastUsedAt);
  assert.deepEqual(events, ['added', 'added', 'switched']);
  assert.equal(r.scopeKey('relay.progress.v1', a.id), 'relay.progress.v1:' + a.id);
  assert.equal(r.scopeKey('relay.progress.v1'), 'relay.progress.v1:' + b.id, 'defaults to the active playlist');
  const empty = P.createRegistry({ now: () => T0 });
  assert.equal(empty.scopeKey('relay.progress.v1'), 'relay.progress.v1:default');
  assert.throws(() => r.scopeKey(''), /scope base/i);
});

test('m3u sources register alongside xtream accounts', () => {
  const r = P.createRegistry({ now: () => T0 });
  r.add({ name: 'IPTV', host: 'http://example.com/list.m3u', kind: 'm3u' });
  assert.equal(r.list()[0].kind, 'm3u');
  assert.equal(r.list().length, 1);
});
