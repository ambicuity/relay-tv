'use strict';
// Loads a shell/*.js UMD module in Node (the package is "type": "module", so a plain require would
// parse the file as ESM and the UMD `module.exports` branch would never run).
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
function loadUmd(name, globals) {
  const m = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../../shell', name), 'utf8'), { module: m, require, URL, setTimeout, clearTimeout, console, ...(globals || {}) }, { filename: name });
  return m.exports;
}
/** The Plex, Jellyfin and Emby client with its parts (shell/media-*.js). */
function loadMediaServer() {
  const web = { AbortController, crypto: globalThis.crypto };
  const load = (name, parts) => loadUmd(name, { ...web, require: (id) => parts[id] });
  const common = load('media-common.js', {}), jellyfin = load('media-jellyfin.js', { './media-common.js': common }), plex = load('media-plex.js', { './media-common.js': common });
  return { server: load('media-server.js', { './media-common.js': common, './media-jellyfin.js': jellyfin, './media-plex.js': plex }), jellyfin };
}
module.exports = { loadUmd, loadMediaServer };
