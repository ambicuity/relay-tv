'use strict';
// Player overlay (shell/player-ui.js) in a minimal fake DOM: the Sleep tab drives
// window.__relaySleepTimer, updates in place (a TV remote keeps focus on the chip it pressed), shows
// a live countdown pill in the cluster, and the overlay follows the interface language and direction
// while the portrait scrubber stays left-to-right.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { loadUmd } = require('./load-umd.cjs');

// ---- tiny DOM: enough for el(), classList, attributes, simple selectors and click dispatch ----------
function makeDom() {
  class Node {
    constructor(tag) { this.tagName = String(tag).toUpperCase(); this.children = []; this.attrs = {}; this.listeners = {}; this.parentElement = null; this._text = ''; this.style = { setProperty() {} }; const self = this; this.classList = { add(...c) { const s = new Set(self.className.split(' ').filter(Boolean)); c.forEach((x) => s.add(x)); self.className = [...s].join(' '); }, remove(...c) { self.className = self.className.split(' ').filter((x) => x && !c.includes(x)).join(' '); }, toggle(c, on) { const has = this.contains(c); const want = on === undefined ? !has : !!on; if (want) this.add(c); else this.remove(c); return want; }, contains(c) { return self.className.split(' ').includes(c); } }; this.className = ''; }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
    hasAttribute(k) { return k in this.attrs; }
    addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
    removeEventListener() {}
    appendChild(c) { c.parentElement = this; this.children.push(c); return c; }
    removeChild(c) { this.children = this.children.filter((x) => x !== c); c.parentElement = null; return c; }
    remove() { if (this.parentElement) this.parentElement.removeChild(this); }
    get firstChild() { return this.children[0] || null; }
    get isConnected() { let n = this; while (n.parentElement) n = n.parentElement; return n === body; }
    set textContent(v) { this.children = []; this._text = String(v); }
    get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
    click() { (this.listeners.click || []).forEach((fn) => fn({ stopPropagation() {}, preventDefault() {}, target: this })); }
    focus() {}
    setPointerCapture() {} releasePointerCapture() {}
    getBoundingClientRect() { return { left: 0, top: 0, width: 1000, height: 500, right: 1000, bottom: 500 }; }
    matches(sel) {
      return sel.split(',').some((one) => {
        const m = one.trim().match(/^([a-z]+)?((?:\.[\w-]+)*)(?:\[([\w-]+)(?:="([^"]*)")?\])?$/i);
        if (!m) throw new Error('unsupported selector ' + one);
        if (m[1] && this.tagName !== m[1].toUpperCase()) return false;
        if (m[2] && !m[2].split('.').filter(Boolean).every((c) => this.classList.contains(c))) return false;
        if (m[3] && !(m[3] in this.attrs)) return false;
        if (m[4] !== undefined && this.attrs[m[3]] !== m[4]) return false;
        return true;
      });
    }
    querySelectorAll(sel) { const out = []; const walk = (n) => n.children.forEach((c) => { if (c instanceof Node) { if (c.matches(sel)) out.push(c); walk(c); } }); walk(this); return out; }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  }
  class Text { constructor(t) { this.textContent = t; } }
  const body = new Node('body');
  const head = new Node('head');
  const document = { readyState: 'complete', baseURI: 'https://relay.test/', body, head, documentElement: new Node('html'), createElement: (t) => new Node(t), createTextNode: (t) => new Text(t), addEventListener() {}, elementFromPoint: () => null };
  return { document, body, Node };
}

function setup(options) {
  const opts = options || {};
  const { document, body } = makeDom();
  const host = document.createElement('div'); body.appendChild(host);
  const scope = document.createElement('div'); scope.appendChild(host); body.appendChild(scope);
  let now = 1_000_000;
  const sleepLib = loadUmd('sleep-timer.js', {});
  const timer = sleepLib.createSleepTimer({ now: () => now });
  const listeners = {};
  const design = { state: { player: { live: !!opts.live, title: 'Film' } }, setState() {}, flash(m) { toasts.push(m); } };
  const toasts = [];
  const player = {
    design: () => design, host: () => host, hostKind: () => opts.kind || 'desktop', locked: () => false, setLocked() {}, isLive: () => !!opts.live,
    isBuffering: () => false, rate: () => 1, on: (e, fn) => { (listeners[e] = listeners[e] || []).push(fn); }, prefs: () => ({ subtitleSize: 22, subtitleLang: 'auto' }),
    position: () => 0, duration: () => 100, tracks: () => ({ audio: [], subtitles: [] }),
  };
  const intervals = [];
  const window = { __relayPlayer: player, __relaySleepTimer: timer, matchMedia: () => ({ matches: false }), addEventListener() {} };
  if (opts.locale) {
    const lib = loadUmd('i18n.js', { Intl });
    window.__relayI18n = lib.createI18n({ languages: [opts.locale] });
  }
  const ctx = { window, document, console: { warn() {}, info() {} }, URL, Date, Math, Number, String, Object, Array, JSON, MouseEvent: function () {}, setInterval: (fn) => { intervals.push(fn); return intervals.length; }, clearInterval() {}, setTimeout: () => 0, clearTimeout() {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../../shell/player-ui.js'), 'utf8'), ctx, { filename: 'player-ui.js' });
  const tick = () => intervals.forEach((fn) => fn());
  tick(); // ensure() mounts the overlay on the design's player host
  return { window, document, host, timer, tick, toasts, ui: window.__relayPlayerUI, advance: (ms) => { now += ms; }, i18n: window.__relayI18n };
}
const panel = (env) => env.host.querySelector('.rp-panel');
const cluster = (env) => env.host.querySelector('.rp-cluster');
const chip = (env, id) => panel(env).querySelector(`[data-sleep="${id}"]`);

test('Sleep tab lists off, the presets and end of episode, and sets the shared timer', () => {
  const env = setup();
  env.ui.open('sleep');
  assert.equal(env.ui.state().panel, 'sleep');
  const ids = panel(env).querySelectorAll('[data-sleep]').map((n) => n.getAttribute('data-sleep'));
  assert.deepEqual(ids, ['off', '15', '30', '45', '60', '90', '120', 'eoe']);
  assert.equal(chip(env, 'off').classList.contains('rp-on'), true);
  assert.equal(chip(env, '15').hasAttribute('data-tv-focus'), true, 'chips are reachable with a TV remote');
  const pressed = chip(env, '15');
  pressed.click();
  assert.equal(env.timer.snapshot().minutes, 15);
  assert.equal(chip(env, '15'), pressed, 'updated in place, so remote focus stays on the chip');
  assert.equal(pressed.classList.contains('rp-on'), true);
  assert.equal(chip(env, 'off').classList.contains('rp-on'), false);
  assert.equal(panel(env).querySelector('.rp-sleep-status').textContent, 'Playback stops in 15:00');
  assert.match(env.toasts.at(-1), /Sleep timer: 15 min/);
});

test('cluster pill counts down while a timer runs and disappears when it is cancelled', () => {
  const env = setup({ kind: 'landscape' });
  assert.equal(cluster(env).querySelector('.rp-sleep-ind'), null);
  env.timer.set(30);
  const pill = cluster(env).querySelector('.rp-sleep-ind');
  assert.ok(pill, 'pill shown as soon as the timer starts');
  assert.equal(pill.getAttribute('title'), 'Sleep timer: 30:00 left');
  env.advance(61_000); env.tick();
  assert.equal(cluster(env).querySelector('.rp-sleep-ind'), pill, 'ticks update the same node');
  assert.equal(pill.querySelector('span').textContent, '28:59');
  assert.equal(pill.querySelector('span').getAttribute('dir'), 'ltr');
  pill.click();
  assert.equal(env.ui.state().panel, 'sleep', 'the pill opens the Sleep tab');
  chip(env, 'off').click();
  assert.equal(env.timer.snapshot().active, false);
  assert.equal(cluster(env).querySelector('.rp-sleep-ind'), null);
  assert.equal(panel(env).querySelector('.rp-sleep-status').textContent, 'Playback keeps going until you stop it.');
});

test('end of episode shows a moon-only pill and is not offered for live TV', () => {
  const vod = setup();
  vod.ui.open('sleep');
  chip(vod, 'eoe').click();
  assert.equal(vod.timer.snapshot().endOfEpisode, true);
  const pill = cluster(vod).querySelector('.rp-sleep-ind');
  assert.equal(pill.querySelector('span'), null);
  assert.equal(pill.getAttribute('aria-label'), 'Sleep timer: stops when this title ends');
  const live = setup({ live: true, kind: 'portrait' });
  live.ui.open('sleep');
  assert.equal(chip(live, 'eoe'), null);
  assert.match(panel(live).textContent, /End of episode is available for movies and series/);
});

test('Arabic: overlay and lock are right-to-left and translated; the portrait scrubber stays left-to-right', () => {
  const env = setup({ locale: 'ar', kind: 'portrait' });
  const wrap = env.host.querySelector('.rp-root');
  assert.equal(wrap.getAttribute('dir'), 'rtl');
  assert.equal(wrap.getAttribute('lang'), 'ar');
  assert.equal(env.document.body.querySelector('.rp-lock').getAttribute('dir'), 'rtl');
  assert.equal(env.host.querySelector('.rp-scrub').getAttribute('dir'), 'ltr');
  assert.equal(env.ui.state().dir, 'rtl');
  env.ui.open('sleep');
  const tab = panel(env).querySelector('[data-tab="sleep"]');
  assert.equal(tab.textContent, 'المؤقّت');
  assert.equal(chip(env, '15').textContent, '15 د');
  assert.equal(cluster(env).querySelector('[title="إعدادات المشغّل"]') !== null, true);
});

test('switching the language re-renders the open panel and flips direction live', () => {
  const env = setup({ locale: 'en' });
  env.ui.open('sleep');
  assert.equal(panel(env).querySelector('[data-tab="sleep"]').textContent, 'Sleep');
  env.i18n.setLocale('es');
  assert.equal(panel(env).querySelector('[data-tab="sleep"]').textContent, 'Temporizador');
  assert.equal(env.host.querySelector('.rp-root').getAttribute('dir'), 'ltr');
  env.i18n.setLocale('he');
  assert.equal(env.host.querySelector('.rp-root').getAttribute('dir'), 'rtl');
  assert.equal(panel(env).querySelector('.rp-sleep-status').textContent, 'הניגון ממשיך עד שתעצרו אותו.');
});

test('without shell/i18n.js loaded the overlay keeps its English labels', () => {
  const env = setup();
  assert.ok(cluster(env).querySelector('[title="Lock Controls (L)"]'));
  assert.ok(cluster(env).querySelector('[title="Player Settings"]'));
  assert.equal(env.host.querySelector('.rp-root').getAttribute('dir'), null);
});
