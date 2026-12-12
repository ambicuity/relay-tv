// Settings ▸ General ▸ Clean up storage: real sizes of what the app keeps on disk, and cleanup
// that never touches the connected account itself.
'use strict';
const { app, session } = require('electron');
const path = require('node:path');
const fsp = require('node:fs/promises');
const provider = require('./provider.cjs');

const KINDS = ['cache', 'guide', 'metadata'];
const userData = () => app.getPath('userData');
const guideFile = () => path.join(userData(), 'epg-cache.json');

function label(bytes) {
  if (bytes < 1024) return bytes + ' B';
  const kb = bytes / 1024;
  if (kb < 1024) return Math.round(kb) + ' KB';
  const mb = kb / 1024;
  if (mb < 1024) return (mb < 10 ? mb.toFixed(1) : String(Math.round(mb))) + ' MB';
  return (mb / 1024).toFixed(1) + ' GB';
}
async function fileSize(file) {
  try { return (await fsp.stat(file)).size; } catch (err) { if (err.code === 'ENOENT') return 0; throw err; }
}
function entry(bytes) { return { bytes, label: label(bytes) }; }

async function sizes() {
  const [cache, guide] = await Promise.all([session.defaultSession.getCacheSize(), fileSize(guideFile())]);
  const memory = provider.cacheSizes();
  return { cache: entry(cache), guide: entry(guide + memory.guide), metadata: entry(memory.metadata) };
}

async function clear(kind) {
  if (!KINDS.includes(kind)) throw new Error(`Unknown storage kind: ${String(kind)}`);
  if (kind === 'cache') await session.defaultSession.clearCache();
  if (kind === 'guide') { await fsp.rm(guideFile(), { force: true }); provider.clearEpgCache(); }
  if (kind === 'metadata') provider.clearSeriesCache(); // the catalog is the account; only derived caches go
  return sizes();
}

module.exports = { sizes, clear, label, KINDS };
