'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadUmd } = require('./load-umd.cjs');
const load = (base) => { const window = { __relayLiveProxyBase: base }; loadUmd('art-url.js', { window }); return window.__relayArtUrl; };

test('Android: only pictures from a bare http address go through the app’s own server', () => {
  const at = load('http://127.0.0.1:5000/p/s'), through = (u) => 'http://127.0.0.1:5000/p/s?u=' + encodeURIComponent(u);
  for (const u of ['http://192.168.1.10:8096/Items/1?tag=a&b=c', 'http://10.0.0.2/x.jpg', 'http://[fd00::1]:8096/x']) assert.equal(at(u), through(u));
  for (const u of ['http://tv.example.com/x.jpg', 'https://192.168.1.10/x.jpg', 'http://127.0.0.1:5000/x', 'http://1.2.3.4.example.com/x', 'data:image/png;base64,AA', '']) assert.equal(at(u), u);
});
test('everywhere else addresses stay as they are', () => {
  assert.equal(load(undefined)('http://192.168.1.10/x.jpg'), 'http://192.168.1.10/x.jpg');
  assert.equal(load(undefined)(null), '');
});
