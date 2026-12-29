'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function fixture(extraWindow, { saved = [], findRoot, started = true } = {}) {
  const intervals = new Map(), events = {}, storage = new Map(saved), rootClasses = new Set();
  let timer = 0;
  const document = { readyState: 'loading', baseURI: 'https://relay.test/', addEventListener: (name, fn) => { events[name] = fn; }, querySelector: () => null };
  function element(tag) {
    return {
      tag, tagName: tag.toUpperCase(), children: [], attrs: {}, listeners: {}, style: { setProperty() {} }, classList: { add() {}, remove() {} },
      setAttribute(k, v) { this.attrs[k] = String(v); }, addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); },
      click() { (this.listeners.click || []).forEach((fn) => fn({})); },
      appendChild(child) { this.children.push(child); },
      focus() { document.activeElement = this; }, remove() {},
      set innerHTML(value) { this.children = []; },
      contains(node) { return node === this || this.children.some((child) => child.contains(node)); },
      querySelectorAll() { return this.children.flatMap((child) => [...(child.tag === 'button' ? [child] : []), ...child.querySelectorAll()]); },
    };
  }
  document.createElement = element;
  document.body = element('body');
  document.documentElement = { classList: { add: (c) => rootClasses.add(c), remove: (c) => rootClasses.delete(c) } };
  const root = { state: { pl: 0, add: null, alert: null }, openAdd() { this.state.add = { f: {} }; } };
  const window = {
    relayShell: {}, __relayDesign: { findRoot: findRoot || (() => root), isMobile: () => false }, ...(extraWindow || {}),
    addEventListener: (name, fn) => { events[name] = fn; }, removeEventListener: (name) => { delete events[name]; },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../../shell/onboarding.js'), 'utf8'), {
    window, document, console, URL, innerWidth: 1440, innerHeight: 900,
    setInterval: (fn) => { intervals.set(++timer, fn); return timer; }, clearInterval: (id) => intervals.delete(id),
    localStorage: { getItem: (key) => storage.get(key), setItem: (key, value) => storage.set(key, value), removeItem: (key) => storage.delete(key) },
  });
  const tick = () => { for (const fn of [...intervals.values()]) fn(); };
  if (started) { events.DOMContentLoaded(); tick(); }
  const covered = () => rootClasses.has('relay-first-run-pending');
  return { window, document, events, root, tick, intervals, covered };
}

test('finishing onboarding clears pending alert polling without a later null-overlay crash', () => {
  const { window, events, root, tick, intervals } = fixture();
  const enter = () => events.keydown({ key: 'Enter', preventDefault() {}, stopImmediatePropagation() {} });
  enter(); enter();
  root.state.add = null; root.state.alert = {}; tick();
  window.__relayOnboarding.complete('test');
  root.state.alert = null;
  assert.doesNotThrow(tick);
  assert.equal(intervals.size, 0);
});

test('Tab and Shift+Tab remain within the visible onboarding dialog', () => {
  const { document, events } = fixture();
  const button = document.activeElement;
  for (const shiftKey of [false, true]) {
    let prevented = false;
    events.keydown({ key: 'Tab', shiftKey, preventDefault() { prevented = true; }, stopImmediatePropagation() {} });
    assert.equal(prevented, true);
    assert.equal(document.activeElement, button);
  }
});

const { loadUmd } = require('./load-umd.cjs');
const allNodes = (n) => [n, ...n.children.flatMap(allNodes)];

test('Hebrew: the overlay is right-to-left and translated; the welcome step offers every language', () => {
  const i18n = loadUmd('i18n.js', { Intl }).createI18n({ languages: ['he-IL'] });
  const { document } = fixture({ __relayI18n: i18n });
  const overlay = document.body.children[0];
  assert.equal(overlay.attrs.dir, 'rtl');
  assert.equal(overlay.attrs.lang, 'he');
  assert.equal(overlay.attrs['aria-label'], 'ברוכים הבאים ל-Relay TV');
  const langs = allNodes(overlay).filter((n) => n.className === 'ob-lang' || n.className === 'ob-lang on');
  assert.deepEqual(langs.map((b) => b.attrs.lang), ['en', 'es', 'fr', 'de', 'pt', 'ar', 'he']);
  assert.equal(langs.find((b) => b.attrs.lang === 'he').attrs['aria-pressed'], 'true');
});

test('picking a language re-renders the step in place, keeps focus on it, and Enter there does not advance', () => {
  const i18n = loadUmd('i18n.js', { Intl }).createI18n({ languages: ['en'] });
  const { window, document, events } = fixture({ __relayI18n: i18n });
  const overlay = document.body.children[0];
  const button = (code) => allNodes(overlay).find((n) => n.attrs && n.attrs.lang === code && n.tag === 'button');
  button('es').click();
  assert.equal(i18n.locale(), 'es');
  assert.equal(overlay.attrs.dir, 'ltr');
  assert.ok(allNodes(overlay).some((n) => n.textContent === 'Empezar'), 'primary button translated');
  assert.equal(document.activeElement, button('es'), 'focus stays on the chosen language');
  events.keydown({ key: 'Enter', preventDefault() {}, stopImmediatePropagation() {} }); // presses the focused language again
  assert.equal(window.__relayOnboarding.step(), 'welcome');
  button('ar').click();
  assert.equal(overlay.attrs.dir, 'rtl');
});

test('a first run hides the app from the very start, until Welcome covers it', () => {
  const { events, tick, covered, window } = fixture(null, { started: false });
  assert.equal(covered(), true, 'hidden before the page has even loaded');
  events.DOMContentLoaded();
  assert.equal(covered(), true);
  tick();
  assert.equal(window.__relayOnboarding.isActive(), true);
  assert.equal(covered(), false, 'Welcome is up, so the app underneath is drawn again');
});

test('later launches never hide the app', () => {
  const { events, covered } = fixture(null, { started: false, saved: [['relay.onboarding.v1', 'done']] });
  assert.equal(covered(), false);
  events.DOMContentLoaded();
  assert.equal(covered(), false);
});

test('the app is shown again when onboarding cannot start or is completed early', () => {
  const stuck = fixture(null, { findRoot: () => null });
  assert.equal(stuck.covered(), true);
  for (let i = 0; i < 201; i += 1) stuck.tick();
  assert.equal(stuck.covered(), false);

  const early = fixture(null, { started: false });
  early.window.__relayOnboarding.complete('test');
  assert.equal(early.covered(), false);
});

test('removing the playlist brings the first run back, so the sample content is never shown', () => {
  const { window, events, covered } = fixture(null, { saved: [['relay.onboarding.v1', 'done']] });
  assert.equal(window.__relayOnboarding.isActive(), false);
  window.__relayOnboarding.replayOnNextLaunch();
  events.DOMContentLoaded(); // the page reloads after a removal
  assert.equal(covered(), false);
  assert.equal(window.__relayOnboarding.isActive(), false, 'nothing changes until the reload');
  assert.match(require('node:fs').readFileSync(require('node:path').join(__dirname, '../../shell/catalog-ui.js'), 'utf8'), /function forget\(c\) \{[\s\S]{0,400}replayOnNextLaunch\(\)[\s\S]{0,60}location\.reload/);
});
