'use strict';
// Matching the screen's refresh rate to the video (shell/frame-rate.js).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadUmd } = require('./load-umd.cjs');
const R = loadUmd('frame-rate.js', { Math, Number, Array, Object, setTimeout, setInterval, clearInterval, console });
const times = (fps, n, jitter = 0) => Array.from({ length: n }, (_, i) => i / fps + (i % 2 ? jitter : 0));
const modes = (...rates) => rates.map((rate, i) => ({ id: i + 1, width: 3840, height: 2160, rate }));

test('the frame rate is measured from frame times and snapped to a real one', () => {
  for (const fps of [23.976, 24, 25, 29.97, 30, 50, 59.94, 60]) assert.equal(R.estimate(times(fps, 97)), fps);
  assert.equal(R.estimate(times(25, 60, 0.004)), 25, 'uneven delivery');
});

test('dropped frames, seeks and too few frames do not give a wrong rate', () => {
  const dropped = times(24, 120).filter((_, i) => i % 9 !== 4);
  assert.equal(R.estimate(dropped), 24);
  assert.equal(R.estimate(times(25, 60).map((t, i) => (i > 30 ? t + 300 : t))), 25);
  assert.equal(R.estimate(times(25, 10)), 0);
  assert.equal(R.estimate(times(13, 97)), 0, 'not a rate video uses');
});

test('the mode is the lowest one that shows every frame equally long, at the same resolution', () => {
  const tv = modes(60, 59.94, 50, 30, 25, 24, 23.976);
  const at60 = tv[0];
  assert.equal(R.pick(23.976, tv, at60).rate, 23.976); assert.equal(R.pick(24, tv, at60).rate, 24);
  assert.equal(R.pick(25, tv, at60).rate, 50, 'TV menus stay smooth: 50 rather than 25');
  assert.equal(R.pick(50, tv, at60).rate, 50); assert.equal(R.pick(29.97, tv, at60).rate, 59.94);
  assert.equal(R.pick(30, tv, at60), null, '60 already shows 30 evenly');
  assert.equal(R.pick(24, modes(60, 120), modes(60, 120)[0]).rate, 120);
  assert.equal(R.pick(24, modes(60, 50), modes(60, 50)[0]), null, 'nothing better: no black screen for nothing');
  const small = { id: 9, width: 1920, height: 1080, rate: 24 };
  assert.equal(R.pick(24, [at60, small], at60), null, 'never changes the resolution');
});

test('a 23.976 film uses 24 when the screen has nothing closer, and wrong input is ignored', () => {
  const list = modes(60, 24); assert.equal(R.pick(23.976, list, list[0]).rate, 24);
  assert.equal(R.pick(0, list, list[0]), null); assert.equal(R.pick(24, null, null), null);
});

test('changing another setting while measuring does not disturb it; turning the switch on later still measures', async () => {
  const video = () => { const q = []; return { q, requestVideoFrameCallback: (fn) => q.push(fn), addEventListener() {} }; };
  let state = { matchRate: true }, tell, source, set = 0; const wait = (ms) => new Promise((r) => setTimeout(r, ms)), list = modes(60, 24);
  const win = { addEventListener() {}, relayShell: { platform: 'darwin', display: { modes: async () => ({ modes: list, current: list[0] }), set: async () => { set++; }, reset: async () => {} } },
    __relayPlayerPrefs: { get: () => state, subscribe: (fn) => { tell = fn; } }, __relayPlayer: { on: (_, fn) => { source = fn; }, video: () => null } };
  const api = R.install(win); await wait(80);
  const play = (v, from) => { for (let i = 0; i < 97; i++) v.q.splice(0).forEach((fn) => fn(0, { mediaTime: from + i / 24 })); };
  const a = video(); source(a); tell(); tell(); assert.equal(a.q.length, 1, 'one listener'); play(a, 0); await wait(5); assert.equal(set, 1); assert.equal(api.state().fps, 24);
  state = { matchRate: false }; tell(); const b = { isRelayNative: true, frameTimes: times(24, 97), addEventListener() {} }; source(b); await wait(5); assert.equal(set, 1);
  state = { matchRate: true }; tell(); await wait(5); assert.equal(set, 2, 'the engine had measured already');
});
