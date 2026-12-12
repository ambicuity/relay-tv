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
module.exports = { loadUmd };
