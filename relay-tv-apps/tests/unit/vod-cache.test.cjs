'use strict';
// The single-connection VOD cache: every reader is served from one upstream download.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createVodCache, createRanges, parseRange } = require('../../desktop/vod-cache.cjs');

const SIZE = 3 * 1024 * 1024 + 123;
const DATA = Buffer.from(Array.from({ length: SIZE }, (_, i) => (i * 7 + (i >> 9)) & 255));

// A provider with ONE connection slot: opening while another body is still being read fails.
// releaseDelayMs: like real panels, the slot stays busy for a moment after a connection closes.
function provider({ chunk = 64 * 1024, honourRange = true, delayMs = 0, releaseDelayMs = 0 } = {}) {
  const p = { opens: [], active: 0, peak: 0, refused: 0 };
  p.open = async (url, start, signal) => {
    if (p.active > 0) { p.refused += 1; throw new Error('406 slot busy'); }
    p.opens.push(start);
    p.active += 1; p.peak = Math.max(p.peak, p.active);
    const from = honourRange ? start : 0;
    let released = false;
    const release = () => { if (released) return; released = true; if (releaseDelayMs) setTimeout(() => { p.active -= 1; }, releaseDelayMs); else p.active -= 1; };
    signal.addEventListener('abort', release, { once: true });
    async function* body() {
      try {
        for (let pos = from; pos < SIZE; pos += chunk) {
          if (signal.aborted) return;
          if (delayMs) await new Promise((r) => setTimeout(r, delayMs)); else await new Promise((r) => setImmediate(r));
          yield new Uint8Array(DATA.subarray(pos, Math.min(SIZE, pos + chunk)));
        }
      } finally { release(); }
    }
    return { status: honourRange && start > 0 ? 206 : honourRange ? 206 : 200, total: SIZE, type: 'video/mp4', body: body() };
  };
  return p;
}
const collect = async (stream) => { const parts = []; for await (const c of stream) parts.push(c); return Buffer.concat(parts); };
function cache(t, p, opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-vod-test-'));
  const c = createVodCache({ dir, open: p.open, ...opts });
  t.after(() => c.close());
  return c;
}
async function until(fn, ms = 5000) { const t = Date.now(); while (!fn()) { if (Date.now() - t > ms) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 5)); } }

test('ranges merge and report gaps', () => {
  const r = createRanges();
  r.add(10, 20); r.add(30, 40); r.add(18, 31);
  assert.equal(JSON.stringify(r.toJSON()), '[[10,40]]');
  assert.equal(r.endAt(15), 40); assert.equal(r.endAt(5), -1);
  assert.equal(r.firstMissing(0, 50), 0); assert.equal(r.firstMissing(10, 50), 40); assert.equal(r.firstMissing(10, 40), -1);
  assert.equal(JSON.stringify(parseRange('bytes=5-', 100)), '{"start":5,"end":99}');
  assert.equal(JSON.stringify(parseRange('bytes=-10', 100)), '{"start":90,"end":99}');
  assert.equal(parseRange('items=1-2', 100), null);
});

test('serves exact byte ranges and caches the whole title over one connection', async (t) => {
  const p = provider(), c = cache(t, p);
  const a = await c.respond('k', 'u', 'bytes=0-');
  assert.equal(a.status, 206);
  assert.equal(a.headers['content-range'], `bytes 0-${SIZE - 1}/${SIZE}`);
  assert.equal(a.headers['accept-ranges'], 'bytes');
  assert.ok((await collect(a.stream)).equals(DATA));
  await until(() => c.stats('k').cached === SIZE);
  const opens = p.opens.length;
  const b = await c.respond('k', 'u', 'bytes=1000-1999');
  assert.ok((await collect(b.stream)).equals(DATA.subarray(1000, 2000)));
  assert.equal(p.opens.length, opens, 'a cached range never reopens the provider');
  assert.equal(p.peak, 1, 'never more than one provider connection');
});

test('a far seek moves the single download; a near one waits for it', async (t) => {
  const p = provider({ delayMs: 2 }), c = cache(t, p, { fullCacheBytes: 0, aheadBytes: 256 * 1024, nearBytes: 128 * 1024 });
  const first = await c.respond('k', 'u', 'bytes=0-');
  await first.stream[Symbol.asyncIterator]().next();
  first.stream.destroy(); // Chromium aborts the old request when the user seeks
  const far = SIZE - 300 * 1024;
  const opensBeforeSeek = p.opens.length;
  const seek = await c.respond('k', 'u', `bytes=${far}-${far + 4095}`);
  assert.ok((await collect(seek.stream)).equals(DATA.subarray(far, far + 4096)));
  assert.equal(p.opens[opensBeforeSeek], far, 'the download restarted at the seek target');
  const opens = p.opens.length;
  const near = await c.respond('k', 'u', `bytes=${far + 4096 + 32 * 1024}-${far + 4096 + 40 * 1024}`);
  await collect(near.stream);
  assert.equal(p.opens.length, opens, 'a read just ahead of the download does not restart it');
  assert.equal(p.peak, 1);
});

test('a seek waits for the provider to free the slot after our own connection closes (no refusal)', async (t) => {
  const p = provider({ delayMs: 2, releaseDelayMs: 60 }), c = cache(t, p, { fullCacheBytes: 0, aheadBytes: 256 * 1024, nearBytes: 128 * 1024, slotSettleMs: 120 });
  const first = await c.respond('k', 'u', 'bytes=0-');
  await first.stream[Symbol.asyncIterator]().next();
  first.stream.destroy();
  const far = SIZE - 300 * 1024;
  const seek = await c.respond('k', 'u', `bytes=${far}-${far + 4095}`);
  assert.ok((await collect(seek.stream)).equals(DATA.subarray(far, far + 4096)));
  assert.equal(p.refused, 0, 'the reopen came after the slot was free');
  assert.equal(p.opens.at(-1), far);
  assert.equal(p.peak, 1);
});

test('a provider that ignores Range still works: data is filled from byte 0', async (t) => {
  const p = provider({ honourRange: false }), c = cache(t, p);
  const r = await c.respond('k', 'u', 'bytes=2000000-2000999');
  assert.equal(r.status, 206);
  assert.ok((await collect(r.stream)).equals(DATA.subarray(2000000, 2001000)));
});

test('ffmpeg-style readers use a localhost URL backed by the same entry', async (t) => {
  const p = provider(), c = cache(t, p);
  const url = await c.localUrl('k', 'u');
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/v\/[0-9a-f]{32}$/);
  const res = await fetch(url, { headers: { Range: 'bytes=100-199' } });
  assert.equal(res.status, 206);
  assert.ok(Buffer.from(await res.arrayBuffer()).equals(DATA.subarray(100, 200)));
  assert.equal((await fetch(url.replace(/[0-9a-f]{32}$/, '0'.repeat(32)))).status, 404, 'unknown tokens are refused');
  assert.equal(p.peak, 1);
});

test('background readers wait for the download instead of moving it away from playback', async (t) => {
  const p = provider({ delayMs: 2 }), c = cache(t, p);
  const play = await c.respond('k', 'u', 'bytes=0-');
  const it = play.stream[Symbol.asyncIterator]();
  await it.next();
  const opens = p.opens.length;
  const tail = SIZE - 1000;
  const probe = await c.respond('k', 'u', `bytes=${tail}-`, { background: true });
  const pending = collect(probe.stream);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(p.opens.length, opens, 'the probe did not restart the download');
  for (;;) { const { done } = await it.next(); if (done) break; } // playback reads on; the download reaches the tail
  assert.ok((await pending).equals(DATA.subarray(tail)));
});

test('release stops background downloads so another stream can take the slot', async (t) => {
  const p = provider({ delayMs: 5 }), c = cache(t, p);
  const r = await c.respond('k', 'u', 'bytes=0-1023');
  await collect(r.stream);
  assert.equal(c.stats('k').downloading, true);
  c.release();
  await until(() => p.active === 0);
  assert.equal(c.stats('k').downloading, false);
});

test('a failing provider surfaces an error instead of hanging', async (t) => {
  const c = cache(t, { open: async () => { throw new Error('offline'); } });
  await assert.rejects(c.respond('k', 'u', 'bytes=0-'), /offline/);
});
