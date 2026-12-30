'use strict';
// The refresh rate on computers (desktop/display-rate.cjs) and the engine rows (shell/video-settings.js).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createDisplayRate, commandFor, parseModes } = require('../../desktop/display-rate.cjs');
const media = require('../../desktop/media.cjs');
const { loadUmd } = require('./load-umd.cjs');
const V = loadUmd('video-settings.js', { Object });
const plain = (x) => JSON.parse(JSON.stringify(x));

function fakeChild() { const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stdin = Object.assign(new EventEmitter(), { ended: false, end() { this.ended = true; } }); c.kill = () => { c.killed = true; }; return c; }
function setup(platform = 'darwin') { const children = [], calls = []; return { children, calls, rate: createDisplayRate({ platform, run: (cmd, args, options) => { calls.push([cmd, args, options]); children.push(fakeChild()); return children.at(-1); }, warn() {} }) }; }

test('modes are read from the system script; Windows whole numbers become real rates', async () => {
  const s = setup(), p = s.rate.modes({ id: 1, x: 0, y: 0 });
  s.children[0].stdout.emit('data', '{"current":{"id":-1,"width":1,"height":2,"rate":60},"modes":[{"id":0,"width":1,"height":2,"rate":0},{"id":1,"width":1,"height":2,"rate":50}]}'); s.children[0].emit('close');
  assert.deepEqual((await p).modes, [{ id: 1, width: 1, height: 2, rate: 50 }]);
  assert.deepEqual(parseModes('{"current":{"id":60,"width":1,"height":1,"rate":60},"modes":{"id":23,"width":1,"height":1,"rate":23}}', 'win32').modes[0].rate, 23.976);
  const bad = setup(), q = bad.rate.modes({ id: 1 }); bad.children[0].emit('close'); await assert.rejects(q, /could not be read/);
});

test('a mode is held by a process, and given back by ending it', async () => {
  const s = setup(), p = s.rate.hold({ id: 7 }, 3);
  assert.deepEqual(s.calls[0][1].slice(-3), ['hold', '7', '3']);
  s.children[0].stdout.emit('data', '{"code":0}\n'); await p; assert.equal(s.rate.isHeld(), true);
  const next = s.rate.hold({ id: 7 }, 4); assert.equal(s.children[0].stdin.ended, true, 'one at a time');
  s.children[1].stdout.emit('data', '{"code":1001}\n'); await assert.rejects(next, /did not change/); assert.equal(s.rate.isHeld(), false);
  await assert.rejects(s.rate.hold({ id: 7 }, NaN), /Unknown/); s.rate.release();
});

test('on Windows the holder outlives the app, so it can put the mode back; a failed one is not cut short', async () => {
  const s = setup('win32'), p = s.rate.hold({ x: 1, y: 1 }, 24); assert.equal(s.calls[0][2].detached, true);
  s.children[0].stdout.emit('data', '{"code":-2}\n'); await assert.rejects(p, /did not change/); assert.equal(s.children[0].stdin.ended, true); assert.equal(s.children[0].killed, undefined); s.children[0].emit('close');
  s.rate.modes({ x: 1, y: 1 }).catch(() => {}); assert.equal(s.calls[1][2].detached, false); s.children[1].emit('close');
});

test('other systems offer nothing', async () => {
  assert.equal(commandFor('linux', 'list', { id: 1 }), null);
  assert.deepEqual(await setup('linux').rate.modes({ id: 1 }), { current: null, modes: [] });
  assert.match(commandFor('win32', 'hold', { x: 5, y: 6 }, 24)[1].slice(-4).join(' '), /^hold 5 6 24$/);
});

test('FFmpeg engine: every video is converted, chosen audio kept', () => {
  const info = { video: { codec: 'h264' }, audio: [{ codec: 'aac' }, { codec: 'aac' }] };
  assert.equal(media.plan(info, {}).mode, 'direct');
  assert.deepEqual(media.plan(info, { audio: 1, convert: true }), { mode: 'transcode', audio: 1, reason: 'requested' });
  assert.equal(media.plan(info, { deinterlace: true, convert: true }).deinterlace, true);
});

function win(extra, prefs = {}) { const state = { engine: 'auto', matchRate: false, ...prefs }; return { state, __relayPlayerPrefs: { get: () => state, set: (p) => Object.assign(state, p) }, ...extra }; }
const make = { radio: (r) => r, toggle: (r) => r };
test('each device lists the engines it has; the choice is stored', () => {
  assert.deepEqual(plain(V.engines({})), []);
  assert.deepEqual(plain(V.engines({ relayShell: { kind: 'electron' } }).map((e) => e.id)), ['auto', 'direct', 'convert']);
  const w = win({ __relayNativeVideo: { available: () => true, name: 'Media3' } }), g = V.groups(w, make, () => {});
  assert.deepEqual(plain(g[0].rows.map((r) => [r.label, r.isOn])), [['Automatic', true], ['System player', false], ['Media3', false]]); assert.equal(g.length, 1);
  g[0].rows[2].click(); assert.equal(w.state.engine, 'native');
});
test('a choice from another device counts as Automatic; the rate switch appears where it works', () => {
  const w = win({ relayShell: { kind: 'electron' }, __relayFrameRate: { available: () => true } }, { engine: 'native' }), g = V.groups(w, make, () => {});
  assert.equal(g[0].rows[0].isOn, true); assert.equal(g[1].rows[0].isOn, false); g[1].rows[0].click(); assert.equal(w.state.matchRate, true);
});
