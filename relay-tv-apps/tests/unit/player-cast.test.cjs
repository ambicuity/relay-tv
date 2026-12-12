'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createCast, detect } = require('./load-umd.cjs').loadUmd('player-cast.js');

test('cast reports honestly: nothing on a plain element, AirPlay on WebKit, Remote Playback on Chromium', async () => {
  assert.equal(detect({}), null);
  const plain = createCast({ video: { setAttribute() {} } });
  assert.equal(plain.available(), null);
  await assert.rejects(plain.prompt(), /not available/);

  let picked = 0;
  const webkit = { setAttribute() {}, addEventListener() {}, webkitShowPlaybackTargetPicker() { picked++; } };
  const airplay = createCast({ video: webkit });
  assert.equal(airplay.available().kind, 'airplay'); assert.equal(airplay.available().label, 'AirPlay');
  assert.equal(await airplay.prompt(), 'airplay'); assert.equal(picked, 1);

  const seen = [];
  let availabilityCb;
  const remoteVideo = { setAttribute() {}, remote: { state: 'disconnected', prompt: async () => {}, watchAvailability: async (cb) => { availabilityCb = cb; return 7; }, cancelWatchAvailability(id) { seen.push('cancel:' + id); } } };
  const cast = createCast({ video: remoteVideo });
  cast.subscribe((s) => seen.push(s.devices + ':' + s.state));
  await new Promise((r) => setImmediate(r));
  availabilityCb(true);
  assert.equal(seen.at(-1), 'true:disconnected');
  remoteVideo.remote.onconnect();
  assert.equal(seen.at(-1), 'true:connected');
  assert.equal(await cast.prompt(), 'remote');
  cast.detach();
  assert.ok(seen.includes('cancel:7'), 'availability watching stops with the element');
});

test('Remote Playback errors are translated for the user', async () => {
  const fail = (name) => createCast({ video: { setAttribute() {}, remote: { prompt: async () => { const e = new Error('x'); e.name = name; throw e; }, watchAvailability: async () => 1, cancelWatchAvailability() {} } } });
  await assert.rejects(fail('NotFoundError').prompt(), /No AirPlay or Cast devices/);
  await assert.rejects(fail('NotSupportedError').prompt(), /not available/);
  await assert.rejects(fail('NotAllowedError').prompt(), /tap/);
  assert.equal(await fail('InvalidStateError').prompt(), 'remote');
});
