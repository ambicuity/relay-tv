'use strict';
// Saved playlists on the iPhone (shell/ios-accounts.js): address changes, unreachable servers, saved libraries.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadUmd } = require('./load-umd.cjs');
const Accounts = loadUmd('ios-accounts.js', {});
const plain = (v) => JSON.parse(JSON.stringify(v));

/** Like the real runtime: it stores a normalized address and mints a library id unless given one. */
function setup({ importedAt = new Date().toISOString() } = {}) {
  let current = null, saved = null, minted = 0;
  const down = new Set(), calls = [], kept = new Map(), puts = [];
  const clean = (u) => (/^https?:/.test(u) ? u : 'http://' + u).replace(/:80$/, '').replace(/\/+$/, '');
  const provider = {
    connect: async (i) => { const url = clean(i.url); calls.push(i); if (down.has(url)) throw new Error('Server unreachable'); current = { name: i.name, url, user: i.user, pass: i.pass, libraryId: i.libraryId || 'library-' + (++minted) }; return { libraryId: current.libraryId }; },
    exportConnection: async () => current && { name: current.name, url: current.url, user: current.user, pass: current.pass },
    forget: async () => { current = null; },
  };
  const libraries = { get: async (id) => kept.get(id) || null, put: async (id, v) => { puts.push(id); kept.set(id, v); }, remove: async (id) => { kept.delete(id); } };
  const make = () => Accounts.create({ provider, libraries, store: { read: async () => saved, write: async (v) => { saved = plain(v); } }, current: async () => current && { importedAt, libraryId: current.libraryId } });
  const launch = async () => { const a = make(); await a.sync(current ? current.libraryId : ''); return a; };
  const add = async (name) => { await provider.connect({ name, url: name.toLowerCase() + '.example', user: 'u', pass: 'p' }); return launch(); };
  return { provider, launch, add, down, calls, kept, puts, current: () => current, saved: () => saved };
}
const names = (a) => plain(a.list()).map((x) => x.name);

test('a new address stays the same playlist, keeps its library id, and drops the old saved library', async () => {
  const t = setup(), acc = await t.add('One'), library = t.current().libraryId;
  await acc.edit(acc.list()[0].id, { name: 'One', url: 'two.example:80', user: 'u', pass: '' });
  const again = await t.launch();
  assert.deepEqual(names(again), ['One']);
  assert.equal(again.list()[0].active, true);
  assert.equal(t.current().libraryId, library, 'favourites and history survive');
  assert.deepEqual([...t.kept.keys()], [again.list()[0].id]);
});

test('another user name on the same server is another library', async () => {
  const t = setup(), acc = await t.add('One'), library = t.current().libraryId;
  await acc.edit(acc.list()[0].id, { name: 'One', url: 'one.example', user: 'someone-else', pass: 'x' });
  assert.notEqual(t.current().libraryId, library);
});

test('renaming does not download the library again', async () => {
  const t = setup(), acc = await t.add('One');
  await acc.edit(acc.list()[0].id, { ...plain(acc.details(acc.list()[0].id)), name: 'Living room', pass: '' });
  assert.ok(t.calls.at(-1).catalog);
  assert.deepEqual(names(acc), ['Living room']);
});

test('deleting the open playlist skips unreachable ones', async () => {
  const t = setup(); await t.add('One'); await t.add('Two'); const acc = await t.add('Three');
  t.kept.clear(); t.down.add('http://one.example');
  assert.equal((await acc.remove(acc.list()[2].id)).next, 'Two');
  assert.deepEqual(names(acc), ['One', 'Two']);
});

test('the open playlist can be deleted when no other one answers; the others stay saved', async () => {
  const t = setup(); await t.add('One'); const acc = await t.add('Two');
  t.kept.clear(); t.down.add('http://one.example');
  assert.equal((await acc.remove(acc.list()[1].id)).next, '');
  assert.equal(t.current(), null);
  assert.deepEqual(names(acc), ['One']);
});

test('an unchanged library is written once, and never under another playlist', async () => {
  const t = setup(); await t.add('One'); await t.launch(); await t.launch();
  assert.equal(t.puts.length, 1);
  const acc = await t.launch(); t.puts.length = 0; t.kept.clear();
  await acc.sync('library-of-another');
  assert.equal(t.puts.length, 0);
});

test('restored data moves to this phone’s library ids', async () => {
  const t = setup(), acc = await t.add('One'), origins = plain(acc.origins());
  const id = Object.keys(origins)[0], old = { 'relay.phone.v1': '{"libs":{"old-library-id":{"recent":[]}}}', 'relay.phone.origins': JSON.stringify({ 'old-library-id': origins[id], 'unknown-library': 'pzzz' }) };
  const moved = acc.adopt(old);
  assert.match(moved['relay.phone.v1'], new RegExp('"' + id + '":\\{"recent"'));
  assert.doesNotMatch(moved['relay.phone.v1'], /old-library-id/);
  assert.deepEqual(plain(acc.adopt({ 'relay.other': 'x' })), { 'relay.other': 'x' });
});
