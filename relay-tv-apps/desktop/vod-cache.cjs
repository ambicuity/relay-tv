// Single-connection VOD cache (Electron main process). Many provider accounts allow ONE stream at a
// time and keep a closed connection "active" for seconds, so every seek that opened a new provider
// request stalled. Here each title has one upstream download that fills a sparse temp file; every
// reader (Chromium's ranged requests, ffmpeg remux/probe/subtitles through a localhost URL) is served
// from that file. Seeks inside downloaded data are instant; a seek elsewhere moves the one download.
'use strict';
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const { EventEmitter } = require('node:events');

const CHUNK_BYTES = 256 * 1024;
// A reader this close ahead of the download waits for it instead of restarting the connection
// (a restart costs the provider's slot release, often several seconds).
const NEAR_BYTES = 8 * 1024 * 1024;
// Files up to this size are cached whole in the background (instant scrubbing anywhere); larger
// ones are only read this far ahead of the furthest reader.
const FULL_CACHE_BYTES = 6 * 1024 ** 3;
const AHEAD_BYTES = 1024 ** 3;
const KEEP_ENTRIES = 2;
const MAX_FAILURES = 3;
// Single-connection panels keep the slot busy for a moment after a stream closes: a new download waits
// this long after our own previous connection closed, instead of being refused and retried (slower).
const SLOT_SETTLE_MS = 700;
const WAIT_MS = 1000;

// Sorted, merged list of downloaded [start, end) byte intervals.
function createRanges() {
  let list = [];
  return {
    add(start, end) {
      if (end <= start) return;
      const next = [];
      let s = start, e = end, placed = false;
      for (const [a, b] of list) {
        if (b < s) next.push([a, b]);
        else if (a > e) { if (!placed) { next.push([s, e]); placed = true; } next.push([a, b]); }
        else { s = Math.min(s, a); e = Math.max(e, b); }
      }
      if (!placed) next.push([s, e]);
      list = next;
    },
    // End of the downloaded run containing `pos`, or -1 when `pos` is not downloaded.
    endAt(pos) { for (const [a, b] of list) { if (a <= pos && pos < b) return b; if (a > pos) break; } return -1; },
    firstMissing(from, limit) {
      let p = from;
      for (const [a, b] of list) { if (b <= p) continue; if (a > p) break; p = b; }
      return p < limit ? p : -1;
    },
    bytes() { return list.reduce((n, [a, b]) => n + b - a, 0); },
    toJSON() { return list.map((r) => r.slice()); },
  };
}

function parseRange(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header || '').trim());
  if (!m || (m[1] === '' && m[2] === '')) return null;
  if (m[1] === '') { const n = Number(m[2]); return { start: Math.max(0, size - n), end: size - 1 }; }
  const start = Number(m[1]);
  const end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  return { start, end };
}

/**
 * @param {{ dir: string, open: (url: string, start: number, signal: AbortSignal) => Promise<{status: number, start?: number, total: number|null, type: string, body: AsyncIterable<Uint8Array>}>,
 *   fullCacheBytes?: number, aheadBytes?: number, nearBytes?: number, slotSettleMs?: number, log?: (msg: string) => void }} options
 */
function createVodCache(options) {
  const { dir, open } = options;
  const fullCacheBytes = options.fullCacheBytes ?? FULL_CACHE_BYTES;
  const aheadBytes = options.aheadBytes ?? AHEAD_BYTES;
  const nearBytes = options.nearBytes ?? NEAR_BYTES;
  const log = options.log || (() => {});
  const entries = new Map();
  let server = null, serverReady = null;
  let lastClose = 0; // when our last provider connection closed (see SLOT_SETTLE_MS)
  const settleMs = options.slotSettleMs ?? SLOT_SETTLE_MS;
  const tokens = new Map(); // localhost token -> { key, url }

  function entryFor(key, url) {
    let e = entries.get(key);
    if (e) { e.lastUse = Date.now(); return e; }
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, crypto.randomBytes(8).toString('hex') + '.part');
    e = { key, url, file, fh: fs.openSync(file, 'w+'), size: null, type: 'application/octet-stream', ranges: createRanges(), dl: null, readers: new Set(), events: new EventEmitter(), error: null, failures: 0, seq: 0, closed: false, lastUse: Date.now() };
    e.events.setMaxListeners(0);
    entries.set(key, e);
    evict(key);
    return e;
  }
  function evict(keep) {
    const others = [...entries.values()].filter((e) => e.key !== keep).sort((a, b) => b.lastUse - a.lastUse);
    others.slice(KEEP_ENTRIES - 1).forEach(drop);
  }
  function drop(e) {
    e.closed = true;
    if (e.dl) { e.dl.abort.abort(); lastClose = Date.now(); }
    e.dl = null;
    e.events.emit('data');
    entries.delete(e.key);
    try { fs.closeSync(e.fh); } catch { /* already closed */ }
    fs.rm(e.file, { force: true }, () => {});
  }
  const wholeFile = (e) => e.size != null && e.size <= fullCacheBytes;
  function aheadOfReaders(e, cursor) {
    if (wholeFile(e)) return false;
    let far = -1;
    for (const r of e.readers) far = Math.max(far, r.pos);
    return far >= 0 ? cursor - far > aheadBytes : true;
  }
  function wait(e, ms = WAIT_MS) {
    return new Promise((resolve) => {
      const done = () => { clearTimeout(t); e.events.off('data', done); e.events.off('advance', done); resolve(); };
      const t = setTimeout(done, ms);
      e.events.once('data', done); e.events.once('advance', done);
    });
  }

  // Moves (or starts) the entry's single upstream download to `start`.
  function download(e, start) {
    if (e.closed) return;
    if (e.dl) { e.dl.abort.abort(); lastClose = Date.now(); }
    const dl = { start, cursor: start, gained: 0, abort: new AbortController() };
    e.dl = dl;
    (async () => {
      try {
        const settle = settleMs - (Date.now() - lastClose);
        if (settle > 0) await new Promise((r) => setTimeout(r, settle));
        if (e.dl !== dl || dl.abort.signal.aborted) return;
        const res = await open(e.url, start, dl.abort.signal);
        dl.opened = true;
        if (e.dl !== dl) return;
        if (res.status !== 200 && res.status !== 206) throw new Error('The provider answered HTTP ' + res.status + '.');
        // The body starts where the provider says (Content-Range), not where we asked; 200 = byte 0.
        dl.cursor = res.status === 200 ? 0 : Number.isFinite(res.start) ? res.start : start;
        if (res.total) e.size = res.total;
        if (res.type) e.type = res.type;
        e.events.emit('data');
        for await (const chunk of res.body) {
          if (e.dl !== dl || e.closed) break;
          const buf = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
          fs.writeSync(e.fh, buf, 0, buf.length, dl.cursor);
          const before = e.ranges.bytes();
          e.ranges.add(dl.cursor, dl.cursor + buf.length);
          dl.gained += e.ranges.bytes() - before;
          dl.cursor += buf.length;
          if (dl.gained > 0) { e.failures = 0; e.error = null; }
          e.events.emit('data');
          while (e.dl === dl && !e.closed && aheadOfReaders(e, dl.cursor)) await wait(e);
        }
        if (e.dl === dl && e.size == null) e.size = dl.cursor; // no length header: EOF tells
        // A response that added nothing new counts as a failure (prevents refetch loops).
        if (e.dl === dl && dl.gained === 0) { e.failures += 1; e.error = new Error('The provider sent no new data for this title.'); }
      } catch (err) {
        // `permanent` errors (e.g. no size reported) will not improve on retry: give up at once.
        if (!dl.abort.signal.aborted) { e.error = err; e.failures = err && err.permanent ? MAX_FAILURES : e.failures + 1; log('download failed: ' + err.message); }
      } finally {
        if (dl.opened) lastClose = Date.now();
        if (e.dl === dl) { e.dl = null; e.events.emit('data'); setImmediate(() => fill(e)); }
      }
    })();
  }
  // After a download ends: serve waiting readers first (newest wins), then complete the file.
  function fill(e) {
    if (e.closed || e.dl || e.failures >= MAX_FAILURES || e.size == null) return;
    // Playback readers first (newest wins), then background ones (probe, subtitles).
    const waiting = [...e.readers].filter((r) => e.ranges.endAt(r.pos) < 0 && r.pos < e.size).sort((a, b) => (a.background - b.background) || (b.seq - a.seq));
    if (waiting.length) return download(e, waiting[0].pos);
    if (!wholeFile(e)) return;
    const gap = e.ranges.firstMissing(0, e.size);
    if (gap >= 0) download(e, gap);
  }
  function need(e, r) {
    const dl = e.dl;
    if (dl && r.pos >= dl.cursor && r.pos <= dl.cursor + nearBytes) return; // arriving shortly
    if (dl && r.background) return; // background readers wait for the download to come to them
    if (dl) { // only the most recent playback reader may move the one connection
      const newest = Math.max(...[...e.readers].filter((x) => !x.background).map((x) => x.seq));
      if (r.seq !== newest) return;
    }
    if (e.failures >= MAX_FAILURES) return;
    download(e, r.pos);
  }

  function read(e, start, end, background) {
    const r = { pos: start, end, seq: ++e.seq, background: background ? 1 : 0 };
    e.readers.add(r);
    async function* chunks() {
      try {
        while (r.pos <= r.end) {
          if (e.closed) throw new Error('The stream was closed.');
          const avail = e.ranges.endAt(r.pos);
          if (avail > r.pos) {
            const len = Math.min(CHUNK_BYTES, avail - r.pos, r.end - r.pos + 1);
            const buf = Buffer.allocUnsafe(len);
            const n = fs.readSync(e.fh, buf, 0, len, r.pos);
            r.pos += n; e.lastUse = Date.now();
            e.events.emit('advance');
            yield buf.subarray(0, n);
            continue;
          }
          if (!e.dl && e.failures >= MAX_FAILURES) throw e.error || new Error('The provider stopped sending this title.');
          need(e, r);
          await wait(e);
        }
      } finally { e.readers.delete(r); e.events.emit('advance'); }
    }
    return Readable.from(chunks(), { objectMode: false });
  }

  // HTTP-style answer for a byte-range request; waits until the title's size is known.
  async function respond(key, url, rangeHeader, { signal, background } = {}) {
    const e = entryFor(key, url);
    if (e.size == null) {
      const wanted = /^bytes=(\d+)-/.exec(String(rangeHeader || ''));
      if (!e.dl) download(e, wanted ? Number(wanted[1]) : 0);
      while (e.size == null && !e.closed && !(signal && signal.aborted)) {
        if (!e.dl && e.failures >= MAX_FAILURES) throw e.error || new Error('The provider did not send this title.');
        if (!e.dl) download(e, 0);
        await wait(e);
      }
      if (e.size == null) throw new Error('The request was cancelled.');
    }
    const range = rangeHeader ? parseRange(rangeHeader, e.size) : null;
    if (range && (range.start >= e.size || range.end < range.start)) return { status: 416, headers: { 'content-range': `bytes */${e.size}` }, stream: null };
    const start = range ? range.start : 0, end = range ? range.end : e.size - 1;
    const headers = { 'content-type': e.type, 'accept-ranges': 'bytes', 'content-length': String(end - start + 1), 'cache-control': 'no-store' };
    if (range) headers['content-range'] = `bytes ${start}-${end}/${e.size}`;
    const stream = read(e, start, end, background);
    if (signal) signal.addEventListener('abort', () => stream.destroy(), { once: true });
    return { status: range ? 206 : 200, headers, stream };
  }

  // A localhost URL ffmpeg/ffprobe can read (with seeks) through the same cache entry. Background
  // readers (probe, subtitle extraction) never move the download away from playback.
  async function localUrl(key, url, { background = false } = {}) {
    if (!server) {
      server = http.createServer(async (req, res) => {
        const target = tokens.get(String(req.url).slice(3));
        if (!req.url.startsWith('/v/') || !target) { res.writeHead(404); return res.end(); }
        const controller = new AbortController();
        res.on('close', () => controller.abort());
        try {
          const answer = await respond(target.key, target.url, req.headers.range, { signal: controller.signal, background: target.background });
          res.writeHead(answer.status, answer.headers);
          if (!answer.stream || req.method === 'HEAD') { if (answer.stream) answer.stream.destroy(); return res.end(); }
          answer.stream.on('error', () => res.destroy());
          answer.stream.pipe(res);
        } catch (err) { if (!res.headersSent) res.writeHead(502); res.end(); }
      });
      serverReady = new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    }
    await serverReady;
    let token = [...tokens.entries()].find(([, t]) => t.key === key && t.background === background)?.[0];
    if (!token) { token = crypto.randomBytes(16).toString('hex'); tokens.set(token, { key, url, background }); }
    return `http://127.0.0.1:${server.address().port}/v/${token}`;
  }

  // Stops background downloads (another stream needs the account's connection); cached data stays.
  function release(exceptKey) {
    for (const e of entries.values()) if (e.key !== exceptKey && e.dl) { e.dl.abort.abort(); lastClose = Date.now(); e.dl = null; e.events.emit('data'); }
  }
  function stats(key) {
    const e = entries.get(key);
    return e ? { size: e.size, cached: e.ranges.bytes(), ranges: e.ranges.toJSON(), downloading: !!e.dl, readers: e.readers.size } : null;
  }
  async function close() {
    [...entries.values()].forEach(drop);
    tokens.clear();
    if (server) await new Promise((resolve) => server.close(() => resolve()));
    server = null;
    await fsp.rm(dir, { recursive: true, force: true });
  }
  function closeSync() {
    [...entries.values()].forEach(drop);
    tokens.clear();
    if (server) { server.close(); server.closeAllConnections?.(); server = null; }
    fs.rmSync(dir, { recursive: true, force: true });
  }
  return { respond, localUrl, release, stats, close, closeSync };
}

module.exports = { createVodCache, createRanges, parseRange };
