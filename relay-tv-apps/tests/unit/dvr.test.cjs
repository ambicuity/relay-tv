'use strict';
// Local DVR engine (desktop/dvr.cjs): schedule → capture → finalize, single-connection rules,
// storage limits, restart recovery, IPC validation, and a real ffmpeg capture of a local TS stream.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn, execFileSync } = require('node:child_process');
const { createDvrEngine, normalizeTimer, quotaBytesFromGb, recordingId, redact, captureArgs } = require('../../desktop/dvr.cjs');

const BREW_FFMPEG = '/opt/homebrew/bin/ffmpeg';
const BREW_FFPROBE = '/opt/homebrew/bin/ffprobe';
const FFMPEG = fs.existsSync(BREW_FFMPEG) ? BREW_FFMPEG : require('../../desktop/node_modules/ffmpeg-static');
const FFPROBE = fs.existsSync(BREW_FFPROBE) ? BREW_FFPROBE : require('../../desktop/node_modules/ffprobe-static').path;
// The engine captures with the ffmpeg the app ships; the test stream is generated with Homebrew's.
const BUNDLED_FFMPEG = require('../../desktop/node_modules/ffmpeg-static');
const MIN = 60_000;
const T0 = Date.UTC(2026, 10, 4, 18, 0, 0);
const GB = 1024 ** 3;

function scratch(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-dvr-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(predicate, timeoutMs = 20_000, label = 'condition') {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('timed out waiting for ' + label);
    await wait(25);
  }
}
const timer = (over = {}) => ({ id: '101@' + (over.start || T0), kind: 'once', channelSid: '101', channelName: 'News One', title: 'Evening News', start: T0, end: T0 + 30 * MIN, ...over });

// A capture double: the test decides when bytes arrive and when the "stream" ends.
function fakeCapture() {
  const calls = [];
  const capture = ({ url, file, onBytes, onExit }) => {
    const call = { url, file, stopped: false, killed: false, exited: false };
    call.emit = (n) => { fs.appendFileSync(file, Buffer.alloc(n, 0x47)); onBytes(n); };
    call.exit = (result = {}) => { if (call.exited) return; call.exited = true; onExit({ code: 0, error: null, stderr: '', bytes: 0, ...result }); };
    calls.push(call);
    return { stop: () => { call.stopped = true; setImmediate(() => call.exit({ code: 255 })); }, kill: () => { call.killed = true; setImmediate(() => call.exit({ code: null })); } };
  };
  return { calls, capture, live: () => calls.filter((c) => !c.exited) };
}
function engineWith(t, dir, over = {}) {
  let clock = over.start || T0 - 5 * MIN;
  const changes = [];
  const fake = over.capture ? null : fakeCapture();
  const engine = createDvrEngine({
    storeFile: path.join(dir, 'state', 'recordings.json'),
    defaultDir: path.join(dir, 'Relay TV Recordings'),
    resolveStream: async (item) => `http://provider.test/live/user/secret/${item.channelSid}.ts`,
    capture: fake && fake.capture,
    finalize: async (ts) => { const mp4 = ts.replace(/\.ts$/, '.mp4'); fs.renameSync(ts, mp4); return mp4; },
    freeBytes: async () => 500 * GB,
    now: () => clock,
    autoTick: false,
    retryDelayMs: 5,
    stopGraceMs: 200,
    onChange: (s) => changes.push(s),
    ...over,
  });
  t.after(() => engine.close());
  return { engine, fake, changes, advance: (ms) => { clock += ms; }, setClock: (ms) => { clock = ms; }, now: () => clock };
}
const item = (engine, id) => engine.list().items.find((x) => x.id === id);

// ---- validation ---------------------------------------------------------------------------------
test('normalizeTimer accepts renderer timers and rejects bad input', () => {
  assert.equal(normalizeTimer(timer()).timer.channelSid, '101');
  assert.equal(normalizeTimer({ ...timer(), kind: 'weekly' }).timer.kind, 'weekly');
  for (const bad of [null, 'x', [], { ...timer(), id: '' }, { ...timer(), kind: 'hourly' }, { ...timer(), channelSid: '../1' }, { ...timer(), channelSid: 'abc' },
    { ...timer(), channelSid: '0' }, { ...timer(), end: T0 - 1 }, { ...timer(), start: 'soon' }, { ...timer(), end: T0 + 13 * 3600 * 1000 }]) {
    assert.ok(normalizeTimer(bad).error, `should reject ${JSON.stringify(bad)}`);
  }
  const cleaned = normalizeTimer({ ...timer(), title: 'Bad\u0000Name\nhere', channelName: 'x'.repeat(500) }).timer;
  assert.equal(cleaned.title, 'Bad Name here');
  assert.equal(cleaned.channelName.length, 80);
});

test('invalid IPC input is refused with clear errors', async (t) => {
  const dir = scratch(t);
  const { engine } = engineWith(t, dir);
  assert.throws(() => engine.setTimers('nope'), /must be a list/);
  assert.throws(() => engine.setTimers({ length: 1 }), /must be a list/);
  assert.throws(() => engine.setTimers(Array.from({ length: 51 }, (_, i) => timer({ id: 't' + i }))), /Too many timers/);
  const result = engine.setTimers([timer(), { id: 'bad', channelSid: 'x' }, 42]);
  assert.equal(result.accepted, 1);
  assert.equal(result.rejected.length, 2);
  for (const bad of ['../../etc/passwd', 'r123', 42, null, {}, 'rZZZZZZZZZZZZZZZZ']) await assert.rejects(engine.remove(bad), /Unknown recording/);
  await assert.rejects(engine.remove('r0123456789abcdef'), /Unknown recording/);
  for (const bad of [-1, 0, 'abc', NaN, Infinity, true, 1e9, null]) assert.throws(() => engine.setQuota(bad), /storage limit/);
  for (const bad of ['relative/dir', '', 42, null, '/tmp/a\0b']) await assert.rejects(engine.setFolder(bad), /Choose a folder/);
  assert.equal(engine.playableFile('../x'), null);
  const res = await engine.serveRecording(new Request('app://relay/recording/x', { method: 'GET' }), '../../secret');
  assert.equal(res.status, 404);
  const post = await engine.serveRecording(new Request('app://relay/recording/x', { method: 'POST', body: 'x' }), 'r0123456789abcdef');
  assert.equal(post.status, 405);
});

test('a playlist entry that is a video file is refused instead of being appended over and over', async (t) => {
  const { engine, fake, setClock } = engineWith(t, scratch(t), { resolveStream: async () => 'http://cdn.example/film.mp4?k=1' });
  setClock(T0 + 1000);
  engine.setTimers([timer()]);
  await engine.tick();
  await new Promise((r) => setTimeout(r, 50));
  const [only] = engine.list().items;
  assert.equal(only.reason, 'video-file');
  assert.match(only.message, /video file/);
  assert.equal(fake.calls.length, 0);
});

test('quota and folder settings persist across restarts', async (t) => {
  const dir = scratch(t);
  const first = engineWith(t, dir);
  assert.equal((await first.engine.usage()).quotaBytes, 50 * GB);
  assert.equal(quotaBytesFromGb(2.5), Math.round(2.5 * GB));
  await first.engine.setQuota(120);
  const chosen = path.join(dir, 'elsewhere');
  await first.engine.setFolder(chosen);
  first.engine.close();
  const second = engineWith(t, dir);
  const usage = await second.engine.usage();
  assert.deepEqual(usage, { bytes: 0, quotaBytes: 120 * GB, freeBytes: 500 * GB });
  assert.equal(second.engine.list().folder, chosen);
});

test('credentials never reach logs, reasons or file names', () => {
  const url = 'http://host.example:8080/live/alice/hunter2/101.ts';
  const out = redact(`${url}: Server returned 406 Not Acceptable (see http://other/x/y)`, url);
  assert.ok(!out.includes('alice') && !out.includes('hunter2') && !out.includes('other'));
  assert.match(out, /<stream>: Server returned 406/);
  assert.ok(captureArgs(url).includes('-c') && captureArgs(url).includes('copy') && captureArgs(url).includes('mpegts'));
});

// ---- status model with a controlled clock ------------------------------------------------------
test('scheduled → recording → completed with pre-roll and post-roll', async (t) => {
  const dir = scratch(t);
  const logs = [];
  const { engine, fake, advance, setClock } = engineWith(t, dir, { preRollMs: MIN, postRollMs: 2 * MIN, log: (m) => logs.push(m) });
  engine.setTimers([timer({ title: 'Evening: News/Special?' })]);
  const id = recordingId('101@' + T0, T0);
  assert.equal(item(engine, id).status, 'scheduled');
  await engine.tick();
  assert.equal(fake.calls.length, 0, 'nothing before the pre-roll');
  setClock(T0 - MIN);
  await engine.tick();
  await until(() => fake.calls.length === 1, 2000, 'capture start');
  assert.equal(item(engine, id).status, 'recording');
  assert.match(path.basename(fake.calls[0].file), /^Evening News Special - News One - \d{4}-\d\d-\d\d \d{4}\.ts$/);
  assert.ok(!fake.calls[0].file.includes('secret'));
  fake.calls[0].emit(4096);
  setClock(T0 + 31 * MIN);
  await engine.tick();
  assert.equal(fake.calls[0].stopped, false, 'post-roll keeps recording');
  setClock(T0 + 32 * MIN);
  await engine.tick();
  await until(() => item(engine, id).status === 'completed', 2000, 'completed');
  const done = item(engine, id);
  assert.equal(done.bytes, 4096);
  assert.match(done.file, /\.mp4$/);
  assert.ok(fs.existsSync(done.file));
  assert.ok(!logs.join('\n').includes('secret'), 'logs carry no credentials');
  // Played through the protocol route with byte ranges.
  const res = await engine.serveRecording(new Request(`app://relay/recording/${id}`, { headers: { Range: 'bytes=0-99' } }), id);
  assert.equal(res.status, 206);
  assert.equal(res.headers.get('content-range'), 'bytes 0-99/4096');
  assert.equal((await res.arrayBuffer()).byteLength, 100);
  // Delete removes the file.
  await engine.remove(id);
  assert.equal(fs.existsSync(done.file), false);
  assert.equal(item(engine, id), undefined);
});

test('a refused open (406) is retried after the slot wait and appends to the same file', async (t) => {
  const dir = scratch(t);
  let waits = 0;
  const { engine, fake, setClock } = engineWith(t, dir, { waitForSlot: async () => { waits += 1; } });
  engine.setTimers([timer()]);
  setClock(T0);
  await engine.tick();
  await until(() => fake.calls.length === 1, 2000, 'first open');
  fake.calls[0].exit({ code: 1, stderr: '<stream>: Server returned 406 Not Acceptable' });
  await until(() => fake.calls.length === 2, 2000, 'retry');
  fake.calls[1].emit(1000);
  fake.calls[1].exit({ code: 0 }); // stream dropped mid-programme
  await until(() => fake.calls.length === 3, 2000, 'reconnect');
  fake.calls[2].emit(500);
  assert.equal(fake.calls[2].file, fake.calls[0].file);
  assert.ok(waits >= 3, 'every open waits for the connection slot');
  setClock(T0 + 40 * MIN);
  await engine.tick();
  const id = recordingId('101@' + T0, T0);
  await until(() => item(engine, id).status === 'completed', 2000);
  assert.equal(item(engine, id).bytes, 1500);
});

test('repeated refusals with no data fail as connection-busy', async (t) => {
  const dir = scratch(t);
  const { engine, fake, setClock } = engineWith(t, dir, { maxFailedOpens: 3 });
  engine.setTimers([timer()]);
  setClock(T0);
  await engine.tick();
  for (let i = 0; i < 3; i++) {
    await until(() => fake.calls.length === i + 1, 2000);
    fake.calls[i].exit({ code: 1, stderr: 'Server returned 406 Not Acceptable' });
  }
  const id = recordingId('101@' + T0, T0);
  await until(() => item(engine, id).status === 'failed', 2000);
  assert.equal(item(engine, id).reason, 'connection-busy');
  assert.ok(item(engine, id).message.length > 10);
});

test('playback on a single-connection account fails the recording instead of kicking the viewer', async (t) => {
  const dir = scratch(t);
  const { engine, fake, setClock } = engineWith(t, dir, { connection: async () => ({ maxConnections: 1, playbackActive: true }) });
  engine.setTimers([timer()]);
  setClock(T0 - 30_000); // in pre-roll: waits for the viewer to stop
  await engine.tick();
  const id = recordingId('101@' + T0, T0);
  assert.equal(item(engine, id).status, 'scheduled');
  setClock(T0);
  await engine.tick();
  assert.equal(fake.calls.length, 0);
  assert.equal(item(engine, id).status, 'failed');
  assert.equal(item(engine, id).reason, 'connection-busy');
});

test('playback on a multi-connection account records alongside the viewer', async (t) => {
  const dir = scratch(t);
  const { engine, fake, setClock } = engineWith(t, dir, { connection: async () => ({ maxConnections: 2, playbackActive: true }) });
  engine.setTimers([timer()]);
  setClock(T0);
  await engine.tick();
  await until(() => fake.calls.length === 1, 2000);
});

// ---- overlapping timers ------------------------------------------------------------------------
test('overlapping timers on one connection: the first records, the overlap fails as conflict', async (t) => {
  const dir = scratch(t);
  const { engine, fake, setClock } = engineWith(t, dir, { preRollMs: MIN, postRollMs: 0 });
  const a = timer(), b = timer({ id: '202@' + (T0 + 15 * MIN), channelSid: '202', start: T0 + 15 * MIN, end: T0 + 45 * MIN, title: 'Match' });
  engine.setTimers([a, b]);
  setClock(T0);
  await engine.tick();
  await until(() => fake.calls.length === 1, 2000);
  setClock(T0 + 14 * MIN + 30_000); // b's pre-roll: waits
  await engine.tick();
  const bId = recordingId(b.id, b.start);
  assert.equal(item(engine, bId).status, 'scheduled');
  setClock(T0 + 15 * MIN);
  await engine.tick();
  assert.equal(item(engine, bId).status, 'failed');
  assert.equal(item(engine, bId).reason, 'conflict');
  assert.equal(fake.live().length, 1, 'the first recording keeps going');
});

test('back-to-back timers hand the connection over at the next start (post-roll is cut)', async (t) => {
  const dir = scratch(t);
  const { engine, fake, setClock } = engineWith(t, dir, { preRollMs: MIN, postRollMs: 2 * MIN });
  const a = timer(), b = timer({ id: '202@' + (T0 + 30 * MIN), channelSid: '202', start: T0 + 30 * MIN, end: T0 + 60 * MIN });
  engine.setTimers([a, b]);
  setClock(T0);
  await engine.tick();
  await until(() => fake.calls.length === 1, 2000);
  fake.calls[0].emit(100);
  setClock(T0 + 30 * MIN);
  await engine.tick(); // a is in post-roll: stopped for b
  const aId = recordingId(a.id, a.start), bId = recordingId(b.id, b.start);
  await until(() => item(engine, aId).status === 'completed', 2000, 'a completed');
  await engine.tick();
  await until(() => fake.calls.length === 2, 2000, 'b started');
  assert.match(fake.calls[1].url, /\/202\.ts$/);
  assert.equal(item(engine, bId).status, 'recording');
});

test('overlapping timers with two connections record at once', async (t) => {
  const dir = scratch(t);
  const { engine, fake, setClock } = engineWith(t, dir, { connection: async () => ({ maxConnections: 2, playbackActive: false }) });
  engine.setTimers([timer(), timer({ id: '202@x', channelSid: '202', start: T0 + 5 * MIN, end: T0 + 20 * MIN })]);
  setClock(T0 + 5 * MIN);
  await engine.tick();
  await until(() => fake.calls.length === 2, 2000);
});

test('recurring timers produce one recording per airing and removed airings stay skipped', async (t) => {
  const dir = scratch(t);
  const { engine } = engineWith(t, dir);
  engine.setTimers([timer({ kind: 'daily', id: 'daily-news' })]);
  const scheduled = engine.list().items.filter((x) => x.status === 'scheduled');
  assert.equal(scheduled.length, 7);
  const first = recordingId('daily-news', T0);
  await engine.remove(first);
  engine.setTimers([timer({ kind: 'daily', id: 'daily-news' })]);
  assert.equal(item(engine, first), undefined, 'a dismissed airing is not scheduled again');
  engine.setTimers([]);
  assert.equal(engine.list().items.length, 0, 'removing the timer drops its scheduled airings');
});

// ---- storage limits -----------------------------------------------------------------------------
// An earlier finished recording that already fills most of the 1 GB limit.
function seedStore(dir, file, bytes) {
  const store = path.join(dir, 'state', 'recordings.json');
  fs.mkdirSync(path.dirname(store), { recursive: true });
  fs.writeFileSync(file, 'x');
  const old = { id: 'r00000000000000cc', timerId: 'old', title: 'Old', channelSid: '1', channelName: '', start: T0 - 24 * 60 * MIN, end: T0 - 23 * 60 * MIN, file, bytes, status: 'completed', reason: '' };
  fs.writeFileSync(store, JSON.stringify({ quotaBytes: GB, items: [old] }));
  return store;
}

test('quota exceeded while recording or before start fails with reason quota and keeps the part', async (t) => {
  const dir = scratch(t);
  seedStore(dir, path.join(dir, 'old.mp4'), GB - 5000);
  const { engine, fake, setClock } = engineWith(t, dir);
  engine.setTimers([timer(), timer({ id: 'later', start: T0 + 60 * MIN, end: T0 + 70 * MIN })]);
  setClock(T0);
  await engine.tick();
  await until(() => fake.calls.length === 1, 2000);
  const id = recordingId('101@' + T0, T0);
  fake.calls[0].emit(3000);
  assert.equal(item(engine, id).status, 'recording');
  fake.calls[0].emit(3000); // crosses the limit
  await until(() => item(engine, id).status === 'failed', 3000, 'quota stop');
  assert.equal(item(engine, id).reason, 'quota');
  assert.ok(fs.existsSync(item(engine, id).file), 'partial file kept');
  assert.deepEqual(await engine.usage(), { bytes: GB - 5000 + 6000, quotaBytes: GB, freeBytes: 500 * GB });
  // A new recording cannot start while the store is over the limit.
  setClock(T0 + 60 * MIN);
  await engine.tick();
  assert.equal(item(engine, recordingId('later', T0 + 60 * MIN)).reason, 'quota');
  // Raising the limit lets the next one through.
  await engine.setQuota(5);
  assert.equal((await engine.usage()).quotaBytes, 5 * GB);
});

test('low disk space fails before start and stops a running capture with reason disk-full', async (t) => {
  const dir = scratch(t);
  let free = 100 * 1024 * 1024;
  const { engine, fake, setClock } = engineWith(t, dir, { freeBytes: async () => free, spaceCheckMs: 0 });
  engine.setTimers([timer(), timer({ id: 'second', start: T0 + 60 * MIN, end: T0 + 70 * MIN })]);
  setClock(T0);
  await engine.tick();
  const id = recordingId('101@' + T0, T0);
  assert.equal(item(engine, id).reason, 'disk-full');
  assert.equal(fake.calls.length, 0);
  free = 50 * GB;
  setClock(T0 + 60 * MIN);
  await engine.tick();
  await until(() => fake.calls.length === 1, 2000);
  fake.calls[0].emit(2048);
  free = 10 * 1024 * 1024;
  setClock(T0 + 61 * MIN);
  await engine.tick();
  const second = recordingId('second', T0 + 60 * MIN);
  await until(() => item(engine, second).status === 'failed', 2000);
  assert.equal(item(engine, second).reason, 'disk-full');
  assert.equal(item(engine, second).bytes, 2048);
});

test('a write error of ENOSPC is reported as disk-full', async (t) => {
  const dir = scratch(t);
  const { engine, fake, setClock } = engineWith(t, dir);
  engine.setTimers([timer()]);
  setClock(T0);
  await engine.tick();
  await until(() => fake.calls.length === 1, 2000);
  fake.calls[0].emit(10);
  fake.calls[0].exit({ code: null, error: Object.assign(new Error('no space'), { code: 'ENOSPC' }) });
  const id = recordingId('101@' + T0, T0);
  await until(() => item(engine, id).status === 'failed', 2000);
  assert.equal(item(engine, id).reason, 'disk-full');
});

// ---- restart recovery -------------------------------------------------------------------------
test('a recording interrupted by quit becomes failed: interrupted and keeps a playable file', async (t) => {
  const dir = scratch(t);
  const first = engineWith(t, dir);
  first.engine.setTimers([timer()]);
  first.setClock(T0);
  await first.engine.tick();
  await until(() => first.fake.calls.length === 1, 2000);
  first.fake.calls[0].emit(3000);
  first.engine.close();
  assert.equal(first.fake.calls[0].killed, true);
  const id = recordingId('101@' + T0, T0);
  const second = engineWith(t, dir, { start: T0 + 5 * MIN });
  await second.engine.whenIdle();
  const rec = item(second.engine, id);
  assert.equal(rec.status, 'failed');
  assert.equal(rec.reason, 'interrupted');
  assert.match(rec.file, /\.mp4$/, 'the partial capture was finalized');
  assert.equal(rec.bytes, 3000);
  assert.ok(second.engine.playableFile(id));
  await second.engine.tick();
  assert.equal(second.fake.calls.length, 0, 'an interrupted airing is not recorded again');
});

test('a crash (status left as recording) and missed airings are recovered at startup', async (t) => {
  const dir = scratch(t);
  const store = path.join(dir, 'state', 'recordings.json');
  fs.mkdirSync(path.dirname(store), { recursive: true });
  const partial = path.join(dir, 'partial.ts');
  fs.writeFileSync(partial, Buffer.alloc(188 * 10, 0x47));
  const crashed = { id: 'r00000000000000aa', timerId: 'x', title: 'Crashed', channelSid: '1', channelName: '', start: T0 - 60 * MIN, end: T0 - 10 * MIN, file: partial, bytes: 0, status: 'recording', reason: '' };
  const missed = { ...crashed, id: 'r00000000000000bb', file: '', status: 'scheduled' };
  const bogus = { ...crashed, id: '../evil', status: 'recording' };
  fs.writeFileSync(store, JSON.stringify({ items: [crashed, missed, bogus], timers: [{ id: 'nope' }] }));
  const { engine } = engineWith(t, dir, { start: T0 });
  await engine.whenIdle();
  const items = engine.list().items;
  assert.equal(items.length, 2, 'invalid stored entries are dropped');
  assert.equal(item(engine, crashed.id).reason, 'interrupted');
  assert.equal(item(engine, crashed.id).bytes, 1880);
  assert.equal(item(engine, missed.id).reason, 'missed');
});

// ---- real capture with ffmpeg --------------------------------------------------------------------
// A local "provider": every GET is a live MPEG-TS stream generated in real time by ffmpeg.
function tsServer(t, { refuse = 0 } = {}) {
  const state = { requests: 0, refused: 0, children: new Set() };
  const server = http.createServer((req, res) => {
    state.requests += 1;
    if (state.refused < refuse) { state.refused += 1; res.writeHead(406, { 'content-type': 'text/plain' }); res.end('Not Acceptable'); return; }
    res.writeHead(200, { 'content-type': 'video/mp2t' });
    const child = spawn(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-re', '-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=25', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '25', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-f', 'mpegts', 'pipe:1'], { stdio: ['ignore', 'pipe', 'ignore'] });
    state.children.add(child);
    child.stdout.pipe(res);
    const stop = () => { child.kill('SIGKILL'); state.children.delete(child); };
    req.on('close', stop); res.on('close', stop);
  });
  t.after(() => { for (const c of state.children) c.kill('SIGKILL'); server.close(); });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ ...state, get requests() { return state.requests; }, url: `http://127.0.0.1:${server.address().port}` })));
}
function probe(file) {
  return JSON.parse(execFileSync(FFPROBE, ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', file], { encoding: 'utf8' }));
}
function realEngine(t, dir, server, over = {}) {
  const statuses = [];
  const engine = createDvrEngine({
    storeFile: path.join(dir, 'recordings.json'), defaultDir: path.join(dir, 'Recordings'),
    ffmpegPath: BUNDLED_FFMPEG, ffprobePath: FFPROBE,
    resolveStream: async (it) => `${server.url}/live/user/pass/${it.channelSid}.ts`,
    preRollMs: 0, postRollMs: 0, tickMs: 100, retryDelayMs: 200, stopGraceMs: 3000,
    onChange: (s) => s.items.forEach((x) => { if (statuses[statuses.length - 1] !== x.status) statuses.push(x.status); }),
    ...over,
  });
  t.after(() => engine.close());
  return { engine, statuses };
}

test('real capture: records a live MPEG-TS stream into a playable MP4', { timeout: 60_000 }, async (t) => {
  const dir = scratch(t);
  const server = await tsServer(t);
  const { engine, statuses } = realEngine(t, dir, server);
  const start = Date.now() + 300;
  engine.setTimers([timer({ id: 'real', start, end: start + 6000 })]);
  const id = recordingId('real', start);
  await until(() => ['completed', 'failed'].includes((item(engine, id) || {}).status), 30_000, 'real recording to finish');
  const rec = item(engine, id);
  assert.equal(rec.status, 'completed', rec.reason);
  assert.deepEqual(statuses, ['scheduled', 'recording', 'completed']);
  assert.match(rec.file, /\.mp4$/);
  assert.ok(rec.bytes > 10_000, `non-empty file (${rec.bytes} bytes)`);
  const info = probe(rec.file);
  assert.ok(Number(info.format.duration) >= 2, `duration ${info.format.duration}`);
  assert.ok(info.streams.some((s) => s.codec_name === 'h264'));
  assert.ok(info.streams.some((s) => s.codec_name === 'aac'));
  assert.match(info.format.format_name, /mp4/);
  const res = await engine.serveRecording(new Request(`app://relay/recording/${id}`), id);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'video/mp4');
  await res.body.cancel();
});

test('real capture: the provider refusing the first opens (406) is retried', { timeout: 60_000 }, async (t) => {
  const dir = scratch(t);
  const server = await tsServer(t, { refuse: 2 });
  const { engine } = realEngine(t, dir, server);
  const start = Date.now() + 200;
  engine.setTimers([timer({ id: 'retry', start, end: start + 7000 })]);
  const id = recordingId('retry', start);
  await until(() => ['completed', 'failed'].includes((item(engine, id) || {}).status), 30_000);
  assert.equal(item(engine, id).status, 'completed', item(engine, id).reason);
  assert.ok(server.requests >= 3, `requests ${server.requests}`);
  assert.ok(Number(probe(item(engine, id).file).format.duration) > 0.5);
});

test('real capture: hitting the quota mid-recording stops it as failed: quota with a playable part', { timeout: 60_000 }, async (t) => {
  const dir = scratch(t);
  const server = await tsServer(t);
  seedStore(dir, path.join(dir, 'old.mp4'), GB - 60_000);
  const { engine } = realEngine(t, dir, server, { storeFile: path.join(dir, 'state', 'recordings.json') });
  const start = Date.now() + 200;
  engine.setTimers([timer({ id: 'quota', start, end: start + 30_000 })]);
  const id = recordingId('quota', start);
  await until(() => (item(engine, id) || {}).status === 'failed', 30_000, 'quota stop');
  const rec = item(engine, id);
  assert.equal(rec.reason, 'quota');
  assert.ok(rec.bytes > 0 && fs.existsSync(rec.file));
  assert.match(rec.file, /\.mp4$/);
  assert.ok(Number(probe(rec.file).format.duration) > 0, 'the part is playable');
});

test('real capture: a provider that keeps refusing fails the recording as connection-busy', { timeout: 60_000 }, async (t) => {
  const dir = scratch(t);
  const server = await tsServer(t, { refuse: 1000 });
  const { engine, statuses } = realEngine(t, dir, server, { maxFailedOpens: 3 });
  const start = Date.now() + 100;
  engine.setTimers([timer({ id: 'busy', start, end: start + 20_000 })]);
  const id = recordingId('busy', start);
  await until(() => (item(engine, id) || {}).status === 'failed', 20_000, 'busy failure');
  assert.equal(item(engine, id).reason, 'connection-busy');
  assert.equal(item(engine, id).file, '', 'an empty capture leaves no file');
  assert.equal(fs.readdirSync(path.join(dir, 'Recordings')).length, 0);
  assert.equal(server.requests, 3);
  assert.deepEqual(statuses, ['scheduled', 'recording', 'failed']);
});
