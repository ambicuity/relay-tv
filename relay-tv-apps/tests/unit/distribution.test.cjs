'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

async function verifier() {
  const file = path.join(__dirname, '../../scripts/verify-desktop-bundle.mjs');
  assert.ok(fs.existsSync(file), 'Distribution verification must exist to reject stale or incomplete apps');
  return (await import(pathToFileURL(file).href)).verifyDesktopBundle;
}
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-distribution-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const source = path.join(dir, 'source'), bundle = path.join(dir, 'bundle');
  const files = {
    // The packaging config names the main-process modules the verifier must compare.
    'electron-builder.yml': 'files:\n  - main.cjs\n  - preload.cjs\n  - provider.cjs\n  - www/**/*\n',
    'main.cjs': "require('./provider.cjs');",
    'preload.cjs': "// provider bridge",
    'provider.cjs': "// real provider importer",
    'www/index.html': '<script src="./shell/import-hook.js"></script>',
    'www/shell/import-hook.js': '// real import hook',
    'www/vendor/react.js': '// vendored runtime',
  };
  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(source, file)), { recursive: true });
    fs.writeFileSync(path.join(source, file), content);
  }
  fs.cpSync(source, bundle, { recursive: true });
  return { source, bundle };
}

test('distribution verification accepts a complete current app', async (t) => {
  const verify = await verifier();
  const { source, bundle } = fixture(t);
  const result = await verify(bundle, source);
  assert.equal(result.filesChecked, 6);
});

test('distribution verification rejects an app without the provider module', async (t) => {
  const verify = await verifier();
  const { source, bundle } = fixture(t);
  fs.rmSync(path.join(bundle, 'provider.cjs'));
  await assert.rejects(verify(bundle, source), /missing.*provider\.cjs/i);
});

test('distribution verification rejects an app containing the old simulated import hook', async (t) => {
  const verify = await verifier();
  const { source, bundle } = fixture(t);
  fs.writeFileSync(path.join(bundle, 'www/shell/import-hook.js'), '// old simulated importer');
  await assert.rejects(verify(bundle, source), /stale.*import-hook\.js/i);
});
