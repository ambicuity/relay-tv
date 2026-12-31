'use strict';
// The phones' runtime with a media server: what it saves, and that new episodes survive a restart.
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadUmd, loadMediaServer } = require('./load-umd.cjs');

const { server: media } = loadMediaServer();
const parts = { './provider-client.js': loadUmd('provider-client.js', { AbortController, TextDecoder, TextEncoder, atob }), './provider-store.js': loadUmd('provider-store.js'), './media-server.js': media };
const { createRuntime } = loadUmd('provider-runtime.js', { require: (id) => parts[id], AbortController });
const creds = { kind: 'plex', host: 'plex://box', user: '', pass: '', token: 'secret-token', userId: '', deviceId: 'd', serverName: 'Box', addresses: [{ uri: 'http://10.0.0.2:32400', rank: 0 }] };
const catalog = () => ({ version: 1, importedAt: new Date().toISOString(), playlist: { name: 'Box', host: creds.host, kind: 'plex' }, account: { kind: 'plex' }, counts: { live: 0, movies: 1, series: 1 }, liveCategories: [], liveStreams: [], vodCategories: [{ id: '1', name: 'Movies' }], seriesCategories: [{ id: '2', name: 'Shows' }],
  movies: [{ id: 1, cat: '1', name: 'Film', icon: 'relay-art:/library/1' }], series: [{ id: 2, cat: '2', name: 'Show', icon: '' }], refs: { 1: '/a' } });
function runtime(saved) {
  const writes = [];
  const client = { signIn: async () => creds, importCatalog: async () => catalog(), locate: async () => 'x', artUrl: (_, p) => 'http://10.0.0.2:32400' + p + '?X-Plex-Token=secret-token', recheck() {},
    series: async () => ({ detail: { id: 2, seasons: [] }, refs: { 9: '/new' } }), streamUrl: (_, refs, kind, id) => refs[id] || null };
  const store = { read: async () => saved || null, write: async (v) => { writes.push(JSON.parse(JSON.stringify(v))); }, clear: async () => {} };
  return { shell: createRuntime({ window: {}, store, media: client }), writes };
}

test('the saved library has no token; the shown one does', async () => {
  const { shell, writes } = runtime();
  const summary = await shell.provider.connect({ type: 'plex', pin: '1', server: 'box' });
  assert.equal(summary.line, '1 movies · 1 series');
  assert.ok(!JSON.stringify(writes[0].catalog).includes('secret-token'));
  assert.match((await shell.catalog.get()).movies[0].icon, /X-Plex-Token/);
  assert.equal((await shell.catalog.stored()).movies[0].icon, 'relay-art:/library/1');
});

test('an episode newer than the import plays after a restart', async () => {
  const first = runtime();
  await first.shell.provider.connect({ type: 'plex', pin: '1', server: 'box' });
  await first.shell.series.get(2);
  const again = runtime(first.writes.at(-1));
  await again.shell.catalog.get();
  assert.equal(again.shell.streamUrl('series', 9, 'mkv'), '/new');
});
