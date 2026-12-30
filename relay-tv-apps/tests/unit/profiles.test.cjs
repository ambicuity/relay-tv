'use strict';
// Profiles: up to four per device, each with its own favorites, watchlist, Continue Watching, player
// settings and Trakt sign-in; the playlist (provider account) is shared.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadUmd } = require('./load-umd.cjs');
const P = loadUmd('profiles.js', { JSON, Promise, Number, Object, Array, String, Math, Date, TextEncoder, crypto: globalThis.crypto });
const plain = (x) => JSON.parse(JSON.stringify(x));

function memory() {
  const data = new Map();
  return { getItem: (k) => (data.has(k) ? data.get(k) : null), setItem: (k, v) => data.set(k, String(v)), removeItem: (k) => data.delete(k), keys: () => [...data.keys()], data };
}

test('a fresh device has one profile that keeps the existing data keys (nothing to migrate)', () => {
  const s = P.createStore(memory());
  assert.equal(s.list().length, 1);
  assert.equal(s.active().id, P.DEFAULT_ID);
  assert.equal(s.keyFor('relay.progress.v1'), 'relay.progress.v1');
  assert.equal(s.slot('trakt'), 'trakt');
  assert.equal(s.askOnLaunch(), false, 'one profile: no picker');
});

test('up to four profiles; names are required, trimmed and unique; avatars are one of the presets', () => {
  const s = P.createStore(memory());
  const b = s.add({ name: '  Junior ', avatar: 3, kids: true });
  assert.equal(b.name, 'Junior');
  assert.equal(b.kids, true);
  s.add({ name: 'Ankur', avatar: 1 });
  s.add({ name: 'Guest' });
  assert.equal(s.list().length, 4);
  assert.throws(() => s.add({ name: 'Fifth' }), /up to 4 profiles/);
  assert.throws(() => P.createStore(memory()).add({ name: '   ' }), /name/);
  assert.throws(() => P.createStore(memory()).add({ name: 'x'.repeat(21) }), /20 characters/);
  const t = P.createStore(memory()); t.add({ name: 'Sam' });
  assert.throws(() => t.add({ name: 'sam' }), /already/);
  assert.equal(P.createStore(memory()).add({ name: 'A', avatar: 99 }).avatar, 0);
  assert.equal(s.askOnLaunch(), true, 'several profiles: the picker shows at launch');
});

test('each other profile gets its own keys and Trakt slot; editing and deleting work', () => {
  const store = memory();
  const s = P.createStore(store);
  const b = s.add({ name: 'Kid', kids: true });
  s.setActive(b.id);
  assert.equal(s.keyFor('relay.progress.v1'), 'relay.progress.v1::' + b.id);
  assert.equal(s.keyFor('relay.onboarding.v1'), 'relay.onboarding.v1', 'device-wide keys are shared');
  assert.match(s.slot('trakt'), /^trakt-[a-z0-9]+$/);
  s.update(b.id, { name: 'Kiddo', kids: false, autoplayNext: false });
  assert.equal(s.get(b.id).name, 'Kiddo');
  assert.equal(s.get(b.id).autoplayNext, false);
  store.setItem('relay.progress.v1::' + b.id, '{}');
  s.remove(b.id);
  assert.equal(s.list().length, 1);
  assert.equal(s.active().id, P.DEFAULT_ID, 'removing the active profile returns to the first one');
  assert.equal(store.getItem('relay.progress.v1::' + b.id), null, 'its data is removed with it');
  assert.throws(() => s.remove(P.DEFAULT_ID), /last profile|at least one/);
});

test('a profile lock is a 4-digit PIN stored only as a salted hash', async () => {
  const store = memory();
  const s = P.createStore(store);
  const b = s.add({ name: 'Private' });
  await assert.rejects(s.setPin(b.id, '12a4'), /4 numbers/);
  await s.setPin(b.id, '1234');
  assert.equal(s.get(b.id).locked, true);
  assert.equal(store.data.get('relay.profiles.v1').includes('1234'), false, 'the PIN itself is never stored');
  assert.equal(await s.verifyPin(b.id, '1234'), true);
  assert.equal(await s.verifyPin(b.id, '4321'), false);
  await s.setPin(b.id, null);
  assert.equal(s.get(b.id).locked, false);
  assert.equal(await s.verifyPin(b.id, ''), true, 'an unlocked profile needs no PIN');
});

test('the shared library keeps the playlists once; favorites, watchlist and layout belong to each profile', () => {
  const base = JSON.stringify({ playlists: [{ name: 'Test' }], host: 'h', libraryId: 'L', desktop: { favorites: [1], watch: { A: true } } });
  // A profile without its own layout yet starts with the playlists and no favorites.
  const merged = JSON.parse(P.mergeLibrary(base, null));
  assert.deepEqual(plain(merged.playlists), [{ name: 'Test' }]);
  assert.equal(merged.desktop, undefined);
  // Writing as that profile updates the shared part and keeps the first profile's layout.
  const written = JSON.stringify({ playlists: [{ name: 'Test' }, { name: 'New' }], host: 'h', libraryId: 'L', desktop: { favorites: [9], watch: {} } });
  const split = P.splitLibrary(written, base);
  assert.deepEqual(plain(JSON.parse(split.base).desktop), { favorites: [1], watch: { A: true } });
  assert.equal(JSON.parse(split.base).playlists.length, 2);
  assert.deepEqual(plain(JSON.parse(split.overlay)), { desktop: { favorites: [9], watch: {} } });
  assert.deepEqual(plain(JSON.parse(P.mergeLibrary(split.base, split.overlay)).desktop), { favorites: [9], watch: {} });
});

test("children's profiles see family categories only, and never adult ones", () => {
  assert.equal(P.kidsCategory('[EN] KIDS'), true);
  assert.equal(P.kidsCategory('AR | KIDS'), true);
  assert.equal(P.kidsCategory('[EN] ANIME'), false, 'anime categories often carry mature titles');
  assert.equal(P.kidsCategory('[FR] ENFANTS'), true);
  assert.equal(P.kidsCategory('Disney+ Movies'), true);
  assert.equal(P.kidsCategory('Cartoon Network'), true);
  assert.equal(P.kidsCategory('VIP | UFC PPV'), false);
  assert.equal(P.kidsCategory('[EN] NETFLIX'), false);
  assert.equal(P.kidsCategory('XXX ADULT KIDS'), false);
});

test('in the app, switching profile switches which data the rest of the app reads and writes', () => {
  class Storage { constructor() { this.m = new Map(); } getItem(k) { return this.m.has(k) ? this.m.get(k) : null; } setItem(k, v) { this.m.set(k, String(v)); } removeItem(k) { this.m.delete(k); } }
  const win = { Storage, localStorage: new Storage(), crypto: globalThis.crypto };
  win.localStorage.setItem('relay.library.v1', JSON.stringify({ playlists: [{ name: 'Test' }], desktop: { favorites: [1] } }));
  win.localStorage.setItem('relay.progress.v1', '{"first":true}');
  const store = P.install(win);
  // First profile: unchanged keys.
  assert.equal(win.localStorage.getItem('relay.progress.v1'), '{"first":true}');
  const kid = store.add({ name: 'Kid', kids: true });
  store.setActive(kid.id);
  assert.equal(win.localStorage.getItem('relay.progress.v1'), null, 'a new profile starts with an empty Continue Watching');
  win.localStorage.setItem('relay.progress.v1', '{"kid":true}');
  const lib = JSON.parse(win.localStorage.getItem('relay.library.v1'));
  assert.equal(lib.playlists[0].name, 'Test', 'the playlist is shared');
  assert.equal(lib.desktop, undefined, 'favorites are not');
  store.setActive(P.DEFAULT_ID);
  assert.equal(win.localStorage.getItem('relay.progress.v1'), '{"first":true}');
  assert.deepEqual(plain(JSON.parse(win.localStorage.getItem('relay.library.v1')).desktop), { favorites: [1] });
  assert.equal(win.localStorage.m.get('relay.progress.v1::' + kid.id), '{"kid":true}');
});

test('asking at launch can be turned on for one profile and off for several, and is remembered', () => {
  const kv = memory(), s = P.createStore(kv);
  s.setAskOnLaunch(true); assert.equal(s.askOnLaunch(), true);
  assert.equal(P.createStore(kv).askOnLaunch(), true);
  s.add({ name: 'Sam' }); s.setAskOnLaunch(false); s.add({ name: 'Kim' });
  assert.equal(P.createStore(kv).askOnLaunch(), false);
});
