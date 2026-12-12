'use strict';
// Phone-as-remote protocol (shell/remote.js): command validation, address parsing, applying commands
// on the TV as remote keys, and the phone-side client (pairing, token handling, unpairing).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadUmd } = require('./load-umd.cjs');

const R = loadUmd('remote.js');
const plain = (v) => JSON.parse(JSON.stringify(v));

test('commands: only allow-listed keys and short, control-free text', () => {
  assert.deepEqual(plain(R.validateCommand({ type: 'key', key: 'Up' })), { type: 'key', key: 'Up' });
  assert.throws(() => R.validateCommand({ type: 'key', key: 'Power' }), /Unknown key/);
  assert.throws(() => R.validateCommand({ type: 'eval', js: 'x' }), /Unknown command/);
  assert.throws(() => R.validateCommand(null), /No command/);
  const t = R.validateCommand({ type: 'text', text: 'news\u0000\n' + 'x'.repeat(200) });
  assert.equal(t.text.length, 100);
  assert.ok(!/[\u0000\n]/.test(t.text));
});

test('address: local network or loopback with a port; the QR code carries the code', () => {
  assert.deepEqual(plain(R.parseAddress('http://192.168.1.20:47820/remote?code=123456')), { host: '192.168.1.20', port: 47820, code: '123456' });
  assert.deepEqual(plain(R.parseAddress('10.0.2.15:47820')), { host: '10.0.2.15', port: 47820 });
  assert.equal(R.parseAddress('127.0.0.1:47820').host, '127.0.0.1');
  assert.throws(() => R.parseAddress('8.8.8.8:47820'), /local network/);
  assert.throws(() => R.parseAddress('192.168.1.20'), /address/);
  assert.throws(() => R.parseAddress('192.168.1.300:1'), /not valid/);
});

test('apply: keys become the remote keys the TV shell handles; Back/Home/text use the TV hooks', () => {
  const log = [];
  const env = { dispatchKey: (k, c, n) => log.push(['key', k, n]), back: () => log.push(['back']), home: () => log.push(['home']), typeText: (t) => log.push(['text', t]) };
  R.apply({ type: 'key', key: 'Up' }, env);
  R.apply({ type: 'key', key: 'Enter' }, env);
  R.apply({ type: 'key', key: 'ChannelUp' }, env);
  R.apply({ type: 'key', key: 'PlayPause' }, env);
  R.apply({ type: 'key', key: 'Digit7' }, env);
  R.apply({ type: 'key', key: 'Back' }, env);
  R.apply({ type: 'key', key: 'Home' }, env);
  R.apply({ type: 'text', text: 'match' }, env);
  assert.deepEqual(plain(log), [['key', 'ArrowUp', 38], ['key', 'Enter', 13], ['key', 'ChannelUp', 427], ['key', 'MediaPlayPause', 179], ['key', '7', 55], ['back'], ['home'], ['text', 'match']]);
  assert.throws(() => R.apply({ type: 'key', key: 'Power' }, env), /Unknown key/);
});

function harness(responses) {
  const calls = []; let saved = null;
  const client = R.createClient({
    post: async (url, body) => { calls.push({ url, body: JSON.parse(body) }); const r = responses.shift(); if (r instanceof Error) throw r; return r; },
    store: { load: () => saved, save: (v) => { saved = v; } },
  });
  return { client, calls, saved: () => saved };
}

test('client: pairs with code, stores the token, sends commands with it', async () => {
  const token = 'a'.repeat(64);
  const h = harness([{ status: 200, data: { ok: true, token, tv: 'Living Room' } }, { status: 200, data: { ok: true } }, { status: 200, data: { ok: true, state: { title: 'News', playing: true } } }]);
  await assert.rejects(h.client.send({ type: 'key', key: 'Up' }), /Pair with a TV first/);
  const entry = await h.client.pair('http://192.168.1.20:47820/remote?code=654321', '', 'Pixel');
  assert.equal(entry.tv, 'Living Room');
  assert.deepEqual(h.calls[0], { url: 'http://192.168.1.20:47820/remote/pair', body: { code: '654321', name: 'Pixel' } });
  await h.client.send({ type: 'key', key: 'Down' });
  assert.deepEqual(h.calls[1].body, { token, cmd: { type: 'key', key: 'Down' } });
  assert.equal((await h.client.state()).title, 'News');
  await assert.rejects(h.client.send({ type: 'key', key: 'Nope' }), /Unknown key/);
});

test('client: wrong code, unreachable TV and a revoked phone give clear errors; 401 unpairs', async () => {
  const h = harness([{ status: 403, data: { ok: false, error: 'That code does not match the one on the TV.' } }, { status: 200, data: { ok: true, token: 'b'.repeat(64), tv: 'TV' } }, new Error('ECONNREFUSED'), { status: 401, data: { ok: false } }]);
  await assert.rejects(h.client.pair('192.168.1.5:47820', '000000', 'P'), /does not match/);
  await assert.rejects(h.client.pair('192.168.1.5:47820', '12', 'P'), /6-digit/);
  await h.client.pair('192.168.1.5:47820', '111111', 'P');
  await assert.rejects(h.client.send({ type: 'key', key: 'Up' }), /could not be reached/);
  assert.ok(h.saved());
  await assert.rejects(h.client.send({ type: 'key', key: 'Up' }), /Pair it again/);
  assert.equal(h.saved(), null);
});

test('client: a TV reply without a proper token is refused', async () => {
  const h = harness([{ status: 200, data: { ok: true, token: 'short' } }]);
  await assert.rejects(h.client.pair('192.168.1.5:47820', '111111', 'P'), /did not accept/);
  assert.equal(h.saved(), null);
});
