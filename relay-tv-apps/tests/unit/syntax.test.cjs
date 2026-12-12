'use strict';
// Every renderer/main-process script parses: a syntax error in one shell module silently disables
// its feature in the app (the page keeps running without it).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

for (const dir of ['shell', 'desktop']) {
  const base = path.join(__dirname, '../..', dir);
  for (const file of fs.readdirSync(base).filter((f) => /\.(c?js)$/.test(f))) {
    test(`${dir}/${file} parses`, () => {
      const source = fs.readFileSync(path.join(base, file), 'utf8');
      assert.doesNotThrow(() => new vm.Script(file.endsWith('.cjs') ? `(function (require, module, exports, __dirname, __filename) {${source}\n})` : source, { filename: file }));
    });
  }
}
