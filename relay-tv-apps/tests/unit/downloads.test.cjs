'use strict';
// Offline downloads: one title at a time over the single provider connection, resumable, persistent.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createDownloadManager, relativePath } = require('../../desktop/downloads.cjs');

const SIZE = 1024 * 1024 + 77;
const DATA = Buffer.from(Array.from({ length: SIZE }, (_, i) => (i * 13 + (i >> 8)) & 255));

function provider({ delayMs = 0, chunk = 64 * 1024, failTimes = 0 } = {}) {
  const p = { opens: [], active: 0, peak: 0, fail: failTimes };
  p.open = async (item, start, signal) => {
    p.opens.push({ id: item.id, start });
    if (p.fail > 0) { p.fail -= 1; throw new Error('HTTP 406'); }
    p.active += 1; p.peak = Math.max(p.peak, p.active);
    let released = false;
    const release = () => { if (!released) { released = true; p.active -= 1; } };
    signal.addEventListener('abort', release, { once: true }); // a closed connection frees the slot at once
    async function* body() {
      try {
        for (let pos = start; pos < SIZE; pos += chunk) {
          if (signal.aborted) return;
          await new Promise((r) => (delayMs ? setTimeout(r, delayMs) : setImmediate(r)));
          yield new Uint8Array(DATA.subarray(pos, Math.min(SIZE, pos + chunk)));
        }
      } finally { release(); }
    }
    return { status: start ? 206 : 200, start, total: SIZE, body: body() };
  };
  return p;
}
function setup(t, p, extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-dl-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const make = (more = {}) => createDownloadManager({ storeFile: path.join(dir, 'state', 'downloads.json'), defaultDir: path.join(dir, 'Relay TV'), open: p.open, retryMs: [20, 20, 20], ...extra, ...more });
  return { dir, make };
}
async function until(fn, ms = 5000) { const t = Date.now(); while (!(await fn())) { if (Date.now() - t > ms) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 5)); } }
const movie = { kind: 'movie', sid: 22, title: 'Fixture: Movie?', year: '2023', ext: 'mp4' };

test('file names are safe and episodes are grouped by series', () => {
  assert.equal(relativePath({ kind: 'movie', sid: 1, title: 'A/B: C?', year: '2023', ext: 'mkv' }), 'A B C (2023).mkv');
  assert.equal(relativePath({ kind: 'episode', sid: 9, series: 'Phony', season: 1, episode: 2, episodeTitle: 'Pilot', ext: 'mp4' }), path.join('Phony', 'S01E02 - Pilot.mp4'));
});

test('downloads into the default Relay TV folder with exact bytes, one connection', async (t) => {
  const p = provider(), { dir, make } = setup(t, p);
  const m = make(t);
  const { added, item } = m.add(movie);
  assert.equal(added, true);
  assert.equal(m.add(movie).added, false, 'the same title is only queued once');
  assert.equal(path.dirname(item.file), path.join(dir, 'Relay TV'));
  await until(() => m.list().items[0].state === 'done');
  const done = m.list().items[0];
  assert.ok(fs.readFileSync(done.file).equals(DATA));
  assert.equal(fs.existsSync(done.file + '.part'), false);
  assert.equal(m.completedFile('movie', 22), done.file);
  assert.equal(p.peak, 1);
  const usage = await m.usage();
  assert.equal(usage.used, SIZE);
  m.close();
});

test('pause keeps the partial file; resume continues with a byte range', async (t) => {
  const p = provider({ delayMs: 3 }), { make } = setup(t, p);
  const m = make();
  m.add(movie);
  await until(() => m.list().items[0].received > 200_000);
  m.pause('movie:22');
  assert.equal(m.list().items[0].state, 'paused');
  const part = m.list().items[0].received;
  m.resume('movie:22');
  await until(() => m.list().items[0].state === 'done');
  const resumedAt = p.opens.at(-1).start;
  assert.ok(resumedAt > 0 && resumedAt <= part + 64 * 1024, 'resumed from the partial file, not from zero');
  assert.equal(p.opens.length, 2, 'one run before the pause, exactly one after the resume');
  assert.equal(p.peak, 1);
  assert.ok(fs.readFileSync(m.list().items[0].file).equals(DATA));
  m.close();
});

test('the queue survives a restart and continues an interrupted download', async (t) => {
  const p = provider({ delayMs: 3 }), { make } = setup(t, p);
  const first = make();
  first.add(movie);
  first.add({ kind: 'episode', sid: 5, series: 'Phony', season: 1, episode: 1, episodeTitle: 'Pilot', ext: 'mkv' });
  await until(() => first.list().items[0].received > 100_000);
  first.close();
  const second = make();
  assert.equal(second.list().items.length, 2);
  await until(() => second.list().items.every((x) => x.state === 'done'), 10_000);
  assert.ok(second.list().items.every((x) => fs.readFileSync(x.file).equals(DATA)));
  assert.equal(p.peak, 1, 'never two downloads at once');
  second.close();
});

test('playback takes the connection: the queue waits and resumes afterwards', async (t) => {
  const p = provider({ delayMs: 3 }), { make } = setup(t, p);
  const m = make();
  m.add(movie);
  await until(() => m.list().items[0].received > 50_000);
  m.yieldConnection();
  await until(() => p.active === 0);
  assert.equal(m.list().items[0].waiting, true);
  const opens = p.opens.length;
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(p.opens.length, opens, 'nothing downloads while the player streams');
  m.releaseConnection();
  await until(() => m.list().items[0].state === 'done');
  m.close();
});

test('provider refusals are retried, then reported; a full disk is reported at once', async (t) => {
  const flaky = provider({ failTimes: 2 }), a = setup(t, flaky).make();
  a.add(movie);
  await until(() => a.list().items[0].state === 'done');
  a.close();
  const broken = provider({ failTimes: 99 }), b = setup(t, broken).make();
  b.add(movie);
  await until(() => b.list().items[0].state === 'failed');
  assert.match(b.list().items[0].error, /406/);
  b.close();
  const full = setup(t, provider(), { freeBytes: async () => 1000 }).make();
  full.add({ ...movie, size: SIZE });
  await until(() => full.list().items[0].state === 'failed');
  assert.match(full.list().items[0].error, /Not enough free space/);
  full.close();
});

test('remove deletes the file; the folder can change; a deleted file drops out', async (t) => {
  const p = provider(), { dir, make } = setup(t, p);
  const m = make();
  const other = path.join(dir, 'Elsewhere');
  await m.setFolder(other);
  m.add(movie);
  await until(() => m.list().items[0].state === 'done');
  const file = m.list().items[0].file;
  assert.equal(path.dirname(file), other, 'new downloads go to the chosen folder');
  await assert.rejects(m.setFolder('relative/path'), /Choose a folder/);
  await m.remove('movie:22');
  assert.equal(fs.existsSync(file), false);
  assert.equal(m.list().items.length, 0);
  m.add({ ...movie, sid: 23 });
  await until(() => m.list().items[0].state === 'done');
  fs.rmSync(m.list().items[0].file);
  m.close();
  const reopened = make();
  assert.equal(reopened.list().items.length, 0, 'a finished file deleted in Finder is no longer listed');
  assert.equal(reopened.folder, other, 'the chosen folder is remembered');
  reopened.close();
});
