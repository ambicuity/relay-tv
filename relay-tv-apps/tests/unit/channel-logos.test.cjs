'use strict';
// Channel badge logos (shell/channel-logos.js): a logo is used only after it has loaded; failures keep
// the initials; light logos get a dark chip; URLs with spaces stay valid inside CSS.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SOURCE = fs.readFileSync(path.join(__dirname, '../../shell/channel-logos.js'), 'utf8');
const settle = () => new Promise((resolve) => setImmediate(resolve));

/** pixels: RGBA of every sampled pixel (one value repeated), used by the fake canvas. */
function load({ shell, capacitor, pixels = [0, 0, 0, 255] } = {}) {
  const images = [];
  const renders = [];
  const timers = [];
  class FakeImage { constructor() { images.push(this); this.naturalWidth = 0; } }
  const canvas = { getContext: () => ({ drawImage() {}, getImageData: (x, y, w, h) => ({ data: Uint8ClampedArray.from({ length: w * h * 4 }, (_, i) => pixels[i % 4]) }) }) };
  const root = { state: { win: {} }, setState: (patch) => renders.push(patch) };
  const window = { __relayDesign: { findRoot: (match) => (match(root) ? root : null) }, relayShell: shell, Capacitor: capacitor };
  const blobs = [];
  const URLs = { createObjectURL: (blob) => { blobs.push(blob); return 'blob:app/' + blobs.length; } };
  vm.runInNewContext(SOURCE, { window, document: { createElement: () => canvas }, Image: FakeImage, Promise, setTimeout: (fn) => { timers.push(fn); return timers.length; }, String, Object, encodeURIComponent, atob, Uint8Array, Blob, URL: URLs });
  const loaded = async (i, width = 220) => { await settle(); images[i].naturalWidth = width; images[i].onload(); };
  return { logos: window.__relayLogos, images, renders, blobs, loaded, flush: () => timers.splice(0).forEach((fn) => fn()) };
}

test('shows initials while a logo loads, the logo once it has loaded, and re-renders the design once', async () => {
  const { logos, images, renders, loaded, flush } = load();
  const url = 'https://lo1.in/stplay1/ufcfeed.png';
  assert.equal(logos.style(url), '');
  assert.equal(logos.style(url), '', 'a pending logo is not requested twice');
  await loaded(0);
  assert.equal(images.length, 1);
  assert.equal(images[0].src, url);
  flush();
  assert.equal(renders.length, 1);
  assert.match(logos.style(url), /^background:#f4f4f6 url\("https:\/\/lo1\.in\/stplay1\/ufcfeed\.png"\) center\/contain no-repeat content-box;.*color:transparent;$/);
  assert.equal(logos.art(url), 'url("https://lo1.in/stplay1/ufcfeed.png")');
});

test('a logo that fails to load keeps the initials and is not retried on every render', async () => {
  const { logos, images } = load();
  logos.style('https://lo1.in/missing.png');
  await settle();
  images[0].onerror();
  assert.equal(logos.style('https://lo1.in/missing.png'), '');
  assert.equal(logos.art('https://lo1.in/missing.png'), '');
  assert.equal(images.length, 1);
});

test('white logos on transparency get a dark chip; dark logos and solid tiles keep the light chip', async () => {
  const white = load({ pixels: [255, 255, 255, 255 * 0.5] });
  white.logos.chip('https://lo1.in/itv1.png'); await white.loaded(0);
  assert.equal(white.logos.chip('https://lo1.in/itv1.png'), '#2c2c2e');
  assert.match(white.logos.style('https://lo1.in/itv1.png'), /^background:#2c2c2e url/);
  const black = load({ pixels: [10, 10, 10, 255 * 0.5] });
  black.logos.chip('https://lo1.in/bbc.png'); await black.loaded(0);
  assert.equal(black.logos.chip('https://lo1.in/bbc.png'), '#f4f4f6');
  const solidWhiteTile = load({ pixels: [250, 250, 250, 255] });
  solidWhiteTile.logos.chip('https://lo1.in/tile.png'); await solidWhiteTile.loaded(0);
  assert.equal(solidWhiteTile.logos.chip('https://lo1.in/tile.png'), '#f4f4f6');
});

test('pixels come from a same-origin copy: app://relay/logo on desktop, a blob: URL from native HTTP on phones', async () => {
  const desktop = load({ shell: { kind: 'electron' } });
  desktop.logos.art('https://lo1.in/nor/CNBC NO.png'); await settle();
  assert.equal(desktop.images[0].src, 'app://relay/logo?u=' + encodeURIComponent('https://lo1.in/nor/CNBC NO.png'));
  const requests = [];
  const http = { request: async (req) => { requests.push(req); return { status: 200, headers: { 'Content-Type': 'image/png' }, data: 'iVBORw0K' }; } };
  const phone = load({ capacitor: { isNativePlatform: () => true, Plugins: { CapacitorHttp: http } } });
  phone.logos.art('https://lo1.in/ufc.png'); await phone.loaded(0);
  assert.deepEqual({ ...requests[0] }, { method: 'GET', url: 'https://lo1.in/ufc.png', responseType: 'blob' });
  assert.equal(phone.images[0].src, 'blob:app/1');
  assert.equal(phone.blobs[0].type, 'image/png');
  assert.deepEqual([...new Uint8Array(await phone.blobs[0].arrayBuffer())], [...Buffer.from('iVBORw0K', 'base64')]);
  // No ";" in the CSS value: the design splits style strings on semicolons.
  assert.equal(phone.logos.art('https://lo1.in/ufc.png'), 'url("blob:app/1")');
});

test('a phone logo request that fails or is not an image keeps the initials', async () => {
  const http = { request: async () => ({ status: 200, headers: { 'Content-Type': 'text/html' }, data: '<html>' }) };
  const phone = load({ capacitor: { isNativePlatform: () => true, Plugins: { CapacitorHttp: http } } });
  phone.logos.art('https://lo1.in/x.png'); await settle(); await settle();
  assert.equal(phone.images.length, 0);
  assert.equal(phone.logos.art('https://lo1.in/x.png'), '');
});

test('logo paths with spaces or quotes are escaped; non-http icons are ignored', async () => {
  const { logos, images, loaded } = load();
  logos.style('https://lo1.in/nor/CNBC NO.png');
  await loaded(0, 10);
  assert.equal(images[0].src, 'https://lo1.in/nor/CNBC%20NO.png');
  assert.equal(logos.art('https://lo1.in/nor/CNBC NO.png'), 'url("https://lo1.in/nor/CNBC%20NO.png")');
  assert.equal(logos.style('javascript:alert(1)'), '');
  assert.equal(logos.style(''), '');
  assert.equal(images.length, 1);
});

test('attach adds live getters that object spreads pick up at render time', async () => {
  const { logos, loaded } = load();
  const channel = logos.attach({ code: 'UFC' }, 'https://lo1.in/u.png');
  assert.equal({ ...channel }.logoStyle, '');
  await loaded(0, 5);
  assert.match({ ...channel }.logoStyle, /url\("https:\/\/lo1\.in\/u\.png"\)/);
  assert.equal({ ...channel }.logoChip, '#f4f4f6');
});

test('at most eight logos load at once; the rest wait their turn', async () => {
  const { logos, images } = load();
  for (let i = 0; i < 12; i++) logos.style(`https://lo1.in/${i}.png`);
  await settle();
  assert.equal(images.length, 8);
  images[0].onerror();
  await settle();
  assert.equal(images.length, 9);
});
