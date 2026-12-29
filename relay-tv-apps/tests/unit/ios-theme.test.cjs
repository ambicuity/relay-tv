'use strict';
// The iPhone front end wears Relay TV's own theme: the design's orange on charcoal, and its tab icons.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadUmd } = require('./load-umd.cjs');
const root = path.join(__dirname, '../..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const css = read('shell/ios-ui.css');
const token = (name) => new RegExp('--ix-' + name + ':\\s*(#[0-9a-f]{6})').exec(css)?.[1];
const design = Object.fromEntries([.../(\w+): '(#[0-9a-f]{6})'/g[Symbol.matchAll](/const SYS = \{([^}]+)\}/.exec(read('../Relay TV Mobile.dc.html'))[1])].map((m) => [m[1], m[2]]));
const luminance = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (a, b) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

test('the accent is the design’s orange, and no colour of the earlier look is left', () => {
  assert.equal(token('accent'), design.Orange);
  for (const f of ['shell/ios-ui.css', 'shell/ios-ui.js', 'shell/ios-data.js', 'shell/ios-settings.js', 'shell/ios-accounts.js', 'scripts/ios-templates.mjs'])
    assert.doesNotMatch(read(f), /#e2452b|226,\s*69,\s*43|#f0c0c2|#f3d9dc|#9327c4|#a5c63b/i, f);
});

test('text and symbols in theme colours are readable', () => {
  assert.ok(contrast(token('ink'), token('accent')) >= 7, 'button text on orange');
  assert.ok(contrast(token('accent'), token('tile')) >= 4.5, 'orange symbols on charcoal tiles');
  assert.ok(contrast(token('link'), '#ffffff') >= 4.5, 'orange text on white');
  assert.ok(contrast('#6e6e73', token('now-past')) >= 3.5, 'channel name over the elapsed part of a programme');
});

test('playlists are told apart with the design’s own colours, orange first', () => {
  const colors = loadUmd('ios-accounts.js', {}).LOOKS.map((l) => l.color);
  assert.equal(colors[0], design.Orange);
  assert.equal(new Set(colors).size, colors.length);
  for (const c of Object.values(design)) assert.ok(colors.includes(c), c);
});
