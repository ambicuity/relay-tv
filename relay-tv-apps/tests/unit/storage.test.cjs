'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../../desktop/storage.cjs'), 'utf8');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-storage-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let cacheBytes = 182 * 1024 * 1024;
  const electron = { app: { getPath: () => dir }, session: { defaultSession: { getCacheSize: async () => cacheBytes, clearCache: async () => { cacheBytes = 0; } } } };
  // In-memory caches held by the provider module: series/movie details and guide lookups.
  const memory = { metadata: 1_500_000, guide: 0 };
  const provider = { memory, cacheSizes: () => ({ ...memory }), clearSeriesCache: () => { provider.cleared = (provider.cleared || 0) + 1; memory.metadata = 0; }, clearEpgCache: () => { provider.epgCleared = (provider.epgCleared || 0) + 1; memory.guide = 0; } };
  const module = { exports: {} };
  vm.runInNewContext(source, { require: (id) => id === 'electron' ? electron : id === './provider.cjs' ? provider : require(id), module, console, Promise }, { filename: 'storage.cjs' });
  return { storage: module.exports, dir, electron, provider };
}

test('storage sizes report the browser cache, guide cache and title-details cache in human units', async (t) => {
  const { storage, dir } = fixture(t);
  fs.writeFileSync(path.join(dir, 'provider.json'), 'x'.repeat(1_500_000));
  fs.writeFileSync(path.join(dir, 'epg-cache.json'), 'y'.repeat(2048));
  const sizes = await storage.sizes();
  assert.equal(sizes.cache.bytes, 182 * 1024 * 1024); assert.equal(sizes.cache.label, '182 MB');
  assert.equal(sizes.guide.bytes, 2048); assert.equal(sizes.guide.label, '2 KB');
  assert.equal(sizes.metadata.bytes, 1_500_000, 'metadata is the clearable details cache, not the account file'); assert.equal(sizes.metadata.label, '1.4 MB');
});

test('clearing each kind removes only that data and reports the new sizes', async (t) => {
  const { storage, dir, provider } = fixture(t);
  provider.memory.metadata = 10; provider.memory.guide = 5;
  fs.writeFileSync(path.join(dir, 'provider.json'), 'x'.repeat(10));
  fs.writeFileSync(path.join(dir, 'epg-cache.json'), 'y'.repeat(10));
  const afterCache = await storage.clear('cache');
  assert.equal(afterCache.cache.bytes, 0); assert.equal(afterCache.guide.bytes, 15);
  const afterGuide = await storage.clear('guide');
  assert.equal(afterGuide.guide.bytes, 0); assert.equal(provider.epgCleared, 1);
  assert.equal(fs.existsSync(path.join(dir, 'provider.json')), true, 'the account is never deleted by cleanup');
  const afterMeta = await storage.clear('metadata');
  assert.equal(provider.cleared, 1);
  assert.equal(afterMeta.metadata.bytes, 0, 'derived details caches are dropped');
  assert.equal(fs.existsSync(path.join(dir, 'provider.json')), true, 'the catalog stays');
  await assert.rejects(storage.clear('everything'), /Unknown storage/);
});
