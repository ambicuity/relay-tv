'use strict';
// Regression tests for the expert bug-fix pass: each assertion would have
// failed before its fix and must stay green afterwards.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

test('TV Back handles alert/pin and closes sheets directly', () => {
  const src = read('shell/tv-shell.js');
  assert.match(src, /s\.alert.*alert.*null/s, 'missing alert branch');
  assert.match(src, /s\.pin.*pin.*null/s, 'missing pin branch');
  assert.match(src, /if \(s\.sheet\)/, 'sheet should close directly');
  assert.match(src, /closeSheet/, 'should prefer closeSheet over synthetic Escape');
});

test('TV focus moves DOM focus for screen readers', () => {
  const src = read('shell/tv-shell.js');
  assert.match(src, /\.focus\(\{ preventScroll: true \}\)/, 'setFocus must move DOM focus');
  assert.match(src, /tabindex.*-1/i, 'non-focusable targets need tabindex=-1');
});

test('profile tiles keep a visible focus ring', () => {
  const css = read('shell/profiles.css');
  assert.doesNotMatch(css, /\.rpf-tile:focus-visible\s*\{\s*outline:\s*none/, 'focus ring must not be removed');
  assert.match(css, /\.rpf-tile:focus-visible\s*\{[^}]*outline:\s*3px/, 'visible ring required');
});

test('dropdown search and dialog inputs keep visible focus', () => {
  const css = read('shell/dropdown.css');
  assert.match(css, /\.rd-search:focus-visible/, 'search needs focus-visible ring');
  assert.match(css, /\.rd-form-field input:focus-visible/, 'dialog input needs focus-visible ring');
});

test('profile name input has an accessible label', () => {
  const src = read('shell/profiles-ui.js');
  assert.match(src, /aria-label.*Profile name/, 'placeholder-only input needs aria-label');
});

test('onboarding has no dead secondary branch', () => {
  const src = read('shell/onboarding.js');
  assert.doesNotMatch(src, /c\.secondary/, 'COPY has no secondary copy; branches must go');
  assert.doesNotMatch(src, /function skip\(\)/, 'unused skip() must go with the dead branches');
});

test('theme renderVals wrapper is idempotent', () => {
  const src = read('shell/theme.js');
  assert.match(src, /__relayThemeWrapped/, 'double-wrap guard required');
});

test('xmltv guide loader guards SSRF', () => {
  const src = read('desktop/xmltv.cjs');
  assert.match(src, /assertPublicHost/, 'must validate guide host');
  assert.match(src, /169\.254/, 'must block link-local/metadata');
  assert.match(src, /literalPrivate/, 'must block private literals');
});
