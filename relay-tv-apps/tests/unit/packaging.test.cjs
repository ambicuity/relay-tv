'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const { createHash } = require('node:crypto');
const root = path.join(__dirname, '../..');
const desktop = path.join(root, 'desktop');
const desktopRequire = createRequire(path.join(desktop, 'package.json'));

test('packaging includes the main process local dependency graph and preload', () => {
  const config = desktopRequire('js-yaml').load(fs.readFileSync(path.join(desktop, 'electron-builder.yml'), 'utf8'));
  const { FileMatcher } = desktopRequire('app-builder-lib/out/fileMatcher.js');
  const filter = new FileMatcher(desktop, '/tmp/relay-package-check', (s) => s, config.files).createFilter();
  // vpn-profiles are read from disk (not required), so they are listed explicitly.
  const queue = ['main.cjs', 'preload.cjs', 'package.json', 'www/index.html', 'vpn-profiles/fastestvpn.ovpn'];
  const checked = new Set();
  while (queue.length) {
    const file = path.resolve(desktop, queue.pop());
    if (checked.has(file)) continue;
    checked.add(file);
    assert.ok(filter(file, fs.statSync(file)), `runtime dependency excluded from packaging: ${file}`);
    if (!file.endsWith('.cjs')) continue;
    const source = fs.readFileSync(file, 'utf8');
    for (const match of source.matchAll(/require\(['"](\.\/[^'"]+)['"]\)/g)) queue.push(path.relative(desktop, path.resolve(path.dirname(file), match[1])));
  }
});

test('build manifest and staged desktop/mobile bundles agree with source', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'www/build-manifest.json'), 'utf8'));
  const hash = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  assert.equal(hash(path.join(root, '../support.js')), manifest.support.sha256);
  for (const [name, target] of Object.entries(manifest.targets)) {
    assert.equal(hash(path.join(root, '..', target.source.file)), target.source.sha256);
    const built = path.join(root, `www/${name}`);
    const staged = path.join(root, target.stagedTo);
    assert.equal(hash(path.join(built, 'index.html')), target.output.sha256);
    assert.equal(hash(path.join(staged, 'index.html')), target.output.sha256);
    assert.equal(hash(path.join(staged, 'support.js')), manifest.support.sha256);
    // Recursive: shell/ also carries asset folders (shell/vpn-logos).
    for (const file of fs.readdirSync(path.join(built, 'shell'), { recursive: true })) {
      if (fs.statSync(path.join(built, 'shell', file)).isDirectory()) continue;
      const expected = hash(path.join(root, 'shell', file));
      assert.equal(hash(path.join(built, 'shell', file)), expected);
      assert.equal(hash(path.join(staged, 'shell', file)), expected);
    }
  }
});
