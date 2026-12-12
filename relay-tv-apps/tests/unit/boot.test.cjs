'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

async function boot(get, saved, native = true) {
  const nodes = [];
  const window = { __relayLibrary: { load: () => saved } };
  if (native) window.relayShell = { catalog: { get } };
  const context = vm.createContext({ window, console, document: {
    head: { appendChild: (node) => nodes.push(node) },
    createElement: (tag) => ({ tag }),
  } });
  for (const file of ['live-data.js', 'boot.js']) vm.runInContext(fs.readFileSync(path.join(__dirname, '../../shell', file), 'utf8'), context);
  await new Promise((resolve) => setImmediate(resolve));
  return { window, starts: nodes.filter((node) => node.src === './support.js').length };
}
const saved = { playlists: [{ name: 'My Provider', h: 330 }] };

test('missing or malformed native catalog produces an empty library instead of demo content', async () => {
  for (const get of [() => null, () => ({ liveStreams: [] }), () => { throw new Error('test IPC unavailable'); }]) {
    const result = await boot(get, saved);
    assert.equal(result.starts, 1);
    assert.equal(result.window.__relayLive.channels.length, 0);
    assert.equal(result.window.__relayLive.movies.length, 0);
    assert.equal(result.window.__relayLive.playlist.name, 'My Provider');
    assert.match(result.window.__relayCatalogError, /Reconnect/);
  }
});

test('first launch without a saved library and browser preview still start the design once', async () => {
  for (const native of [false, true]) {
    const result = await boot(() => null, null, native);
    assert.equal(result.starts, 1);
    assert.equal(result.window.__relayCatalogError, undefined);
  }
});
