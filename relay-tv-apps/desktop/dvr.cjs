// Local DVR capture engine (Electron main process). The renderer's timer schedule
// (shell/dvr-timers.js) is pushed here; at each airing (minus a pre-roll, plus a post-roll) the
// channel's live stream is captured with the bundled ffmpeg (`-c copy`) into an appendable MPEG-TS
// file, then remuxed to a faststart MP4 the player can seek. Single-connection accounts are
// respected: a recording never takes the connection from the viewer, and a refused open (HTTP 406)
// is retried after the account's connection slot clears. Free space and a user quota are checked
// before and during each capture. State (folder, quota, timers, recordings) persists as JSON.
'use strict';
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { Readable } = require('node:stream');
const media = require('./media.cjs');
const { spawnTool } = require('./tool-process.cjs');
const { isStoreBuild } = require('./store.cjs');
const { safeName } = require('./downloads.cjs');
const { isVideoFile } = require('./m3u-source.cjs');

const GB = 1024 ** 3;
const DEFAULTS = Object.freeze({
  preRollMs: 60_000,
  postRollMs: 120_000,
  quotaBytes: 50 * GB,
  minFreeBytes: 512 * 1024 * 1024,
  tickMs: 1_000,
  spaceCheckMs: 5_000,
  retryDelayMs: 900,
  maxFailedOpens: 5,
  stopGraceMs: 5_000,
  horizonMs: 7 * 24 * 3600 * 1000,
});
const NOTIFY_EVERY_MS = 400;
const MAX_TIMERS = 50;
const MAX_ITEMS = 500;
const MAX_DURATION_MS = 12 * 3600 * 1000;
const QUOTA_GB_LIMITS = Object.freeze({ min: 1, max: 100_000 });
const KINDS = ['once', 'daily', 'weekly'];
const STEP_MS = { once: 0, daily: 24 * 3600 * 1000, weekly: 7 * 24 * 3600 * 1000 };
const STATUSES = ['scheduled', 'recording', 'completed', 'failed'];
const ID_PATTERN = /^r[0-9a-f]{16}$/;
// ffmpeg reports a 406/429 as "4XX Client Error"; 403 and 5xx have their own wording.
const REFUSAL_PATTERN = /\b(40[136]|429|503)\b|4XX Client Error|5XX Server Error|Forbidden|Not Acceptable|Too Many Requests|Service Unavailable/i;
const REASONS = Object.freeze({
  interrupted: 'Relay TV quit while this was recording. The part recorded so far was kept.',
  'disk-full': 'The disk is almost full, so the recording stopped.',
  quota: 'The recordings storage limit was reached.',
  'connection-busy': 'Your playlist allows one stream at a time and it is in use (playback or another app).',
  conflict: 'Another recording is using the playlist’s only connection.',
  'stream-error': 'The channel’s stream could not be recorded.',
  'no-playlist': 'Connect your playlist to record.',
  'video-file': 'This entry is a video file, not a broadcast, so it cannot be recorded.',
  missed: 'Relay TV was not running when this was scheduled.',
  'write-error': 'The recording could not be written to the folder.',
});

// ---- validation (everything that crosses IPC) -----------------------------------------------
function fail(message) { throw new Error(message); }
function cleanText(value, max) { return String(value === undefined || value === null ? '' : value).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max); }
function validId(id) {
  if (typeof id !== 'string' || !ID_PATTERN.test(id)) fail('Unknown recording.');
  return id;
}
function validTime(value) {
  const t = Number(value);
  return Number.isSafeInteger(Math.round(t)) && t > 0 ? Math.round(t) : null;
}
/** One renderer timer → a clean timer, or an error message. */
function normalizeTimer(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { error: 'A timer must be an object.' };
  const id = cleanText(input.id, 160);
  if (!id) return { error: 'A timer needs an id.' };
  const kind = KINDS.includes(input.kind) ? input.kind : input.kind === undefined ? 'once' : null;
  if (!kind) return { id, error: 'Unknown timer kind.' };
  const channelSid = String(input.channelSid === undefined ? '' : input.channelSid).trim();
  if (!/^\d{1,12}$/.test(channelSid) || Number(channelSid) <= 0) return { id, error: 'A timer needs a live channel id.' };
  const start = validTime(input.start), end = validTime(input.end);
  if (!start || !end || end <= start) return { id, error: 'A timer needs a valid time range.' };
  if (end - start > MAX_DURATION_MS) return { id, error: 'A recording cannot be longer than 12 hours.' };
  const title = cleanText(input.title, 200) || 'Recording';
  return { timer: { id, kind, channelSid, channelName: cleanText(input.channelName, 80), title, seriesId: Number.isSafeInteger(Number(input.seriesId)) ? Number(input.seriesId) : 0, start, end } };
}
function quotaBytesFromGb(gb) {
  const n = Number(gb);
  if (typeof gb === 'boolean' || !Number.isFinite(n) || n < QUOTA_GB_LIMITS.min || n > QUOTA_GB_LIMITS.max) fail(`The storage limit must be between ${QUOTA_GB_LIMITS.min} and ${QUOTA_GB_LIMITS.max} GB.`);
  return Math.round(n * GB);
}
const recordingId = (timerId, start) => 'r' + createHash('sha1').update(`${timerId}|${start}`).digest('hex').slice(0, 16);
// Stream URLs carry the account login: never let one reach a log line or a stored reason.
function redact(text, url) {
  let s = String(text || '');
  if (url) s = s.split(url).join('<stream>');
  return s.replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, '<stream>').slice(-300);
}
function stamp(ms) {
  const d = new Date(ms), p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}${p(d.getMinutes())}`;
}
function baseName(item) {
  return safeName([item.title, item.channelName, stamp(item.start)].filter(Boolean).join(' - '), 'Recording ' + item.id);
}
async function sizeOf(file) { try { return (await fsp.stat(file)).size; } catch { return 0; } }
async function defaultFreeBytes(dir) {
  let probe = dir;
  while (!fs.existsSync(probe) && path.dirname(probe) !== probe) probe = path.dirname(probe);
  const s = await fsp.statfs(probe);
  return Number(s.bavail) * Number(s.bsize);
}

// ---- ffmpeg capture and finalize ---------------------------------------------------------------
function captureArgs(url) {
  // ffmpeg rides out brief drops itself; a refusal (HTTP 406) exits at once and the engine reopens
  // after the connection slot clears, appending to the same file.
  return ['-hide_banner', '-loglevel', 'error', '-user_agent', media.USER_AGENT, '-rw_timeout', '20000000',
    '-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '5',
    // Output starts once the streams are known: 3 s of analysis instead of ffmpeg's 5 s default.
    '-analyzeduration', '3000000', '-i', url, '-map', '0:v?', '-map', '0:a?', '-map', '0:s?', '-c', 'copy', '-f', 'mpegts', 'pipe:1'];
}
/**
 * Default capture: ffmpeg copies the stream to stdout, which is appended to `file` (MPEG-TS
 * concatenates, so a reconnect continues the same file). Calls onBytes(n) per chunk and
 * onExit({ code, error, stderr, bytes }) once.
 */
function ffmpegCapture(ffmpegPath) {
  return ({ url, file, onBytes, onExit }) => {
    const child = spawnTool(ffmpegPath, captureArgs(url));
    const out = fs.createWriteStream(file, { flags: 'a' });
    const errors = [];
    let bytes = 0, writeError = null, exited = false, closed = false;
    const finish = (code) => {
      if (exited || !closed) return;
      exited = true;
      onExit({ code, error: writeError, stderr: redact(errors.join(''), url), bytes });
    };
    let exitCode = null;
    child.stdout.on('data', (chunk) => { bytes += chunk.length; onBytes(chunk.length); });
    child.stdout.pipe(out);
    child.stderr.on('data', (d) => { errors.push(String(d)); if (errors.length > 20) errors.shift(); });
    out.on('error', (err) => { writeError = err; child.kill('SIGKILL'); });
    out.on('close', () => { closed = true; finish(exitCode); });
    child.on('error', (err) => { writeError = writeError || err; out.end(); });
    child.on('close', (code) => { exitCode = code; if (!out.writableEnded) out.end(); if (closed) finish(code); });
    return {
      stop: () => { if (child.exitCode === null && !child.killed) child.kill('SIGINT'); },
      kill: () => { if (child.exitCode === null) child.kill('SIGKILL'); },
    };
  };
}
function runTool(bin, args, timeoutMs, options) {
  return new Promise((resolve, reject) => {
    const child = spawnTool(bin, args, options);
    const out = [], err = [];
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.stdout.on('data', (d) => out.push(d));
    child.stderr.on('data', (d) => { err.push(d); if (err.length > 50) err.shift(); });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(Buffer.concat(out).toString('utf8'));
      else reject(new Error(`${path.basename(bin)} failed (${code}): ${redact(Buffer.concat(err).toString('utf8').trim().split('\n').pop())}`));
    });
  });
}
/** Default finalize: MPEG-TS → faststart MP4 (audio to AAC only when Chromium cannot decode it). */
function ffmpegFinalize(ffmpegPath, ffprobePath) {
  return async (tsFile) => {
    let audio = ['-c:a', 'copy'];
    try {
      const info = media.parseProbe(await runTool(ffprobePath, ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', tsFile], 60_000));
      if (!info.video && !info.audio.length) throw new Error('The recording holds no audio or video.');
      if (info.audio.some((a) => !media.NATIVE_AUDIO.includes(a.codec))) audio = ['-c:a', 'aac', '-b:a', '192k'];
    } catch (err) {
      if (/no audio or video/.test(err.message)) throw err;
    }
    const mp4 = tsFile.replace(/\.ts$/i, '') + '.mp4';
    const part = mp4 + '.part';
    // Moving the index to the front opens the file a second time, by name: not possible for a handed-over file.
    const faststart = isStoreBuild ? [] : ['-movflags', '+faststart'];
    await runTool(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-y', '-fflags', '+genpts', '-i', tsFile, '-map', '0:v?', '-map', '0:a?', '-c:v', 'copy', ...audio, ...faststart, '-f', 'mp4', part], 30 * 60_000, { hasOutput: true });
    await fsp.rename(part, mp4);
    await fsp.rm(tsFile, { force: true });
    return mp4;
  };
}

// ---- the engine --------------------------------------------------------------------------------
/**
 * @param {{ storeFile: string, defaultDir: string, ffmpegPath?: string, ffprobePath?: string,
 *   resolveStream: (item: object) => Promise<string>,
 *   connection?: () => Promise<{ maxConnections: number, playbackActive: boolean }>,
 *   waitForSlot?: (signal: AbortSignal) => Promise<void>,
 *   capture?: Function, finalize?: (tsFile: string) => Promise<string>,
 *   freeBytes?: (dir: string) => Promise<number>, now?: () => number, autoTick?: boolean,
 *   onChange?: (snapshot: object) => void, log?: (msg: string) => void }} options
 */
function createDvrEngine(options) {
  const cfg = { ...DEFAULTS, ...pick(options, Object.keys(DEFAULTS)) };
  const { storeFile, defaultDir } = options;
  if (!storeFile || !defaultDir || typeof options.resolveStream !== 'function') fail('createDvrEngine needs storeFile, defaultDir and resolveStream.');
  const now = options.now || Date.now;
  const log = options.log || (() => {});
  const connection = options.connection || (async () => ({ maxConnections: 1, playbackActive: false }));
  const waitForSlot = options.waitForSlot || (async () => {});
  const freeBytes = options.freeBytes || defaultFreeBytes;
  const capture = options.capture || ffmpegCapture(options.ffmpegPath || media.ffmpegPath);
  const finalize = options.finalize || ffmpegFinalize(options.ffmpegPath || media.ffmpegPath, options.ffprobePath || media.ffprobePath);
  let folder = defaultDir, quotaBytes = cfg.quotaBytes, timers = [], items = [], dismissed = [];
  let closed = false, ticking = false, notifyTimer = null, interval = null;
  const active = new Map(); // id -> { handle, stopping, reason, lastSpaceCheck }
  const pending = new Set();

  // ---- persistence ----
  function load() {
    let data;
    try { data = JSON.parse(fs.readFileSync(storeFile, 'utf8')); } catch (err) { if (err.code !== 'ENOENT') log('recordings list unreadable: ' + err.message); return; }
    if (typeof data.folder === 'string' && path.isAbsolute(data.folder)) folder = data.folder;
    if (Number.isSafeInteger(data.quotaBytes) && data.quotaBytes >= GB) quotaBytes = data.quotaBytes;
    timers = (Array.isArray(data.timers) ? data.timers : []).map(normalizeTimer).filter((r) => r.timer).map((r) => r.timer).slice(0, MAX_TIMERS);
    dismissed = (Array.isArray(data.dismissed) ? data.dismissed : []).filter((id) => typeof id === 'string' && ID_PATTERN.test(id)).slice(-MAX_ITEMS);
    items = (Array.isArray(data.items) ? data.items : []).filter((x) => x && typeof x.id === 'string' && ID_PATTERN.test(x.id) && STATUSES.includes(x.status)).slice(-MAX_ITEMS);
  }
  function save() {
    const data = { folder, quotaBytes, timers, dismissed, items };
    fs.mkdirSync(path.dirname(storeFile), { recursive: true });
    const tmp = storeFile + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
    fs.renameSync(tmp, storeFile);
  }
  function snapshot() {
    const used = usedBytes();
    return {
      folder, defaultFolder: defaultDir, quotaBytes, usedBytes: used, recordingNow: active.size,
      items: items.map((x) => ({ ...x, message: x.reason ? REASONS[x.reason] || '' : '' })).sort((a, b) => b.start - a.start),
    };
  }
  function notify(immediate) {
    if (!options.onChange || closed) return;
    if (immediate) { clearTimeout(notifyTimer); notifyTimer = null; options.onChange(snapshot()); return; }
    if (!notifyTimer) notifyTimer = setTimeout(() => { notifyTimer = null; if (!closed) options.onChange(snapshot()); }, NOTIFY_EVERY_MS);
  }
  const find = (id) => items.find((x) => x.id === id);
  function update(id, patch) { items = items.map((x) => (x.id === id ? { ...x, ...patch } : x)); return find(id); }
  function track(promise) { pending.add(promise); promise.finally(() => pending.delete(promise)); return promise; }
  const usedBytes = () => items.reduce((n, x) => n + (Number(x.bytes) || 0), 0);

  // ---- schedule: timers → concrete airings ----
  function airingsOf(timer, from, until) {
    const step = STEP_MS[timer.kind];
    const duration = timer.end - timer.start;
    if (!step) return timer.end + cfg.postRollMs > from && timer.start - cfg.preRollMs < until ? [timer.start] : [];
    let first = timer.start;
    if (first + duration + cfg.postRollMs <= from) first += Math.ceil((from - cfg.postRollMs - duration - first) / step) * step;
    const out = [];
    for (let s = first; s - cfg.preRollMs < until && out.length < 14; s += step) if (s + duration + cfg.postRollMs > from) out.push(s);
    return out;
  }
  function materialize() {
    const t = now();
    const wanted = new Map();
    for (const timer of timers) {
      for (const start of airingsOf(timer, t, t + cfg.horizonMs)) {
        const id = recordingId(timer.id, start);
        if (!dismissed.includes(id)) wanted.set(id, { timer, start, end: start + (timer.end - timer.start) });
      }
    }
    // Scheduled airings whose timer is gone are dropped; anything that started is kept.
    items = items.filter((x) => x.status !== 'scheduled' || wanted.has(x.id));
    const fresh = [...wanted].filter(([id]) => !find(id)).map(([id, w]) => ({
      id, timerId: w.timer.id, title: w.timer.title, channelSid: w.timer.channelSid, channelName: w.timer.channelName,
      start: w.start, end: w.end, file: '', bytes: 0, status: 'scheduled', reason: '', startedAt: 0, endedAt: 0,
    }));
    items = items.concat(fresh).slice(-MAX_ITEMS);
  }

  // ---- public: timers, folder, quota ----
  function setTimers(list) {
    if (!Array.isArray(list)) fail('Timers must be a list.');
    if (list.length > MAX_TIMERS) fail(`Too many timers (up to ${MAX_TIMERS}).`);
    const results = list.map(normalizeTimer);
    const seen = new Set();
    timers = results.filter((r) => r.timer && !seen.has(r.timer.id) && seen.add(r.timer.id)).map((r) => r.timer);
    materialize(); save(); notify(true);
    setImmediate(tick);
    return { accepted: timers.length, rejected: results.filter((r) => r.error).map((r) => ({ id: r.id || '', error: r.error })), list: snapshot() };
  }
  async function setFolder(dir) {
    if (typeof dir !== 'string' || dir.length > 1024 || !path.isAbsolute(dir) || dir.includes('\0')) fail('Choose a folder on this computer.');
    const resolved = path.resolve(dir);
    await fsp.mkdir(resolved, { recursive: true });
    const probe = path.join(resolved, `.relay-write-test-${process.pid}`);
    try { await fsp.writeFile(probe, ''); await fsp.rm(probe, { force: true }); } catch { fail(`Relay can’t save recordings in “${resolved}”. Choose another folder.`); }
    folder = resolved; // new recordings only; finished files stay where they are
    save(); notify(true);
    return snapshot();
  }
  function setQuota(gb) { quotaBytes = quotaBytesFromGb(gb); save(); notify(true); setImmediate(tick); return usage(); }
  async function usage() {
    let free = null;
    try { free = await freeBytes(folder); } catch { free = null; }
    return { bytes: usedBytes(), quotaBytes, freeBytes: Number.isFinite(free) ? free : null };
  }

  // ---- recording lifecycle ----
  function failItem(id, reason, detail) {
    const item = update(id, { status: 'failed', reason, endedAt: now() });
    log(`recording ${id} failed: ${reason}${detail ? ' (' + redact(detail) + ')' : ''}`);
    save(); notify(true);
    return item;
  }
  function uniqueFile(file) {
    const taken = (f) => fs.existsSync(f) || fs.existsSync(f.replace(/\.ts$/, '.mp4')) || items.some((x) => x.file === f);
    if (!taken(file)) return file;
    const { dir, name, ext } = path.parse(file);
    for (let i = 2; i < 1000; i++) { const f = path.join(dir, `${name} (${i})${ext}`); if (!taken(f)) return f; }
    return path.join(dir, `${name} (${now()})${ext}`);
  }
  async function spaceProblem(extraBytes = 0) {
    if (usedBytes() + extraBytes >= quotaBytes) return 'quota';
    let free;
    try { free = await freeBytes(folder); } catch { return null; }
    return Number.isFinite(free) && free < cfg.minFreeBytes ? 'disk-full' : null;
  }
  // Can a new recording take a connection right now? null = yes, else a reason (or 'wait').
  async function slotProblem(item, t) {
    let info;
    try { info = await connection(); } catch { info = { maxConnections: 1, playbackActive: false }; }
    const max = Math.max(1, Number(info.maxConnections) || 1);
    const inUse = active.size + (info.playbackActive ? 1 : 0);
    if (inUse < max) return null;
    if (t < item.start) return 'wait'; // still in pre-roll: the blocker may finish first
    // A capture that is already ending frees its connection within seconds.
    if ([...active.values()].some((rec) => rec.stopping)) return 'wait';
    // A recording in its post-roll hands the connection to the next one at its start.
    const handover = [...active.keys()].find((id) => find(id) && find(id).end <= t);
    if (handover) { stopRecording(handover, null); return 'wait'; }
    return info.playbackActive ? 'connection-busy' : 'conflict';
  }
  async function startRecording(item) {
    const problem = await spaceProblem();
    if (problem) return failItem(item.id, problem);
    let url;
    try { url = await options.resolveStream(item); } catch (err) { return failItem(item.id, 'no-playlist', err.message); }
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return failItem(item.id, 'no-playlist');
    // A file downloads at full speed and ends early: the engine would reopen and append it again and again.
    if (isVideoFile(url)) return failItem(item.id, 'video-file');
    let file;
    try {
      await fsp.mkdir(folder, { recursive: true });
      file = uniqueFile(path.join(folder, baseName(item) + '.ts'));
      await fsp.writeFile(file, '', { flag: 'a' });
    } catch (err) { return failItem(item.id, 'write-error', err.message); }
    const controller = new AbortController();
    const rec = { url, file, controller, handle: null, stopping: false, finalReason: null, failedOpens: 0, lastSpaceCheck: now(), lastRefusal: false };
    active.set(item.id, rec);
    update(item.id, { status: 'recording', file, startedAt: now(), reason: '', bytes: 0 });
    save(); notify(true);
    log(`recording ${item.id} started`);
    openCapture(item.id, rec);
    return find(item.id);
  }
  async function openCapture(id, rec) {
    try { await waitForSlot(rec.controller.signal); } catch { /* the open itself reports refusals */ }
    if (rec.stopping || closed) return endRecording(id, rec);
    let attemptBytes = 0;
    rec.handle = capture({
      url: rec.url, file: rec.file,
      onBytes: (n) => {
        attemptBytes += n;
        rec.failedOpens = 0;
        const item = find(id);
        if (item) { update(id, { bytes: (item.bytes || 0) + n }); notify(); }
        if (usedBytes() >= quotaBytes && !rec.stopping) stopRecording(id, 'quota');
      },
      onExit: (result) => onCaptureExit(id, rec, result, attemptBytes),
    });
  }
  function onCaptureExit(id, rec, result, attemptBytes) {
    rec.handle = null;
    if (result.error) {
      const reason = result.error.code === 'ENOSPC' ? 'disk-full' : result.error.code === 'ENOENT' && !attemptBytes ? 'stream-error' : 'write-error';
      if (!rec.stopping) { rec.stopping = true; rec.finalReason = reason; }
      log(`recording ${id} capture error: ${redact(result.error.message, rec.url)}`);
    }
    if (rec.stopping || closed) return endRecording(id, rec);
    const item = find(id);
    if (!item) return endRecording(id, rec);
    if (now() >= item.end + cfg.postRollMs) return endRecording(id, rec);
    // The stream ended or was refused early: reconnect (after the slot clears) and keep appending.
    if (!attemptBytes) rec.failedOpens += 1;
    rec.lastRefusal = REFUSAL_PATTERN.test(result.stderr || '');
    if (rec.failedOpens >= cfg.maxFailedOpens) {
      rec.stopping = true;
      rec.finalReason = item.bytes > 0 ? 'stream-error' : rec.lastRefusal ? 'connection-busy' : 'stream-error';
      log(`recording ${id} gave up: ${result.stderr || 'exit ' + result.code}`);
      return endRecording(id, rec);
    }
    setTimeout(() => { if (!rec.stopping && !closed) openCapture(id, rec); else endRecording(id, rec); }, cfg.retryDelayMs);
  }
  /** Ask a recording to end; reason null = completed normally. */
  function stopRecording(id, reason) {
    const rec = active.get(id);
    if (!rec || rec.stopping) return;
    rec.stopping = true;
    rec.finalReason = reason;
    rec.controller.abort();
    if (rec.handle) {
      rec.handle.stop();
      const handle = rec.handle;
      setTimeout(() => { if (rec.handle === handle) handle.kill(); }, cfg.stopGraceMs).unref();
    } else if (!rec.ending) endRecording(id, rec);
  }
  function endRecording(id, rec) {
    if (rec.ending) return;
    rec.ending = true;
    active.delete(id);
    const item = find(id);
    if (!item || rec.discard) return;
    if (rec.finalReason === 'interrupted') return; // quitting: close() records the state synchronously
    track(finishFile(id, rec.file, rec.finalReason));
  }
  async function finishFile(id, file, reason) {
    const bytes = await sizeOf(file);
    let finalFile = file;
    if (bytes > 0) {
      try { finalFile = await finalize(file); } catch (err) { log(`recording ${id} kept as MPEG-TS: ${redact(err.message)}`); }
    }
    if (!find(id)) return; // removed meanwhile
    const status = reason ? 'failed' : bytes > 0 ? 'completed' : 'failed';
    update(id, { status, reason: reason || (bytes > 0 ? '' : 'stream-error'), file: bytes > 0 ? finalFile : '', bytes: await sizeOf(finalFile), endedAt: now() });
    if (!bytes) await fsp.rm(file, { force: true });
    log(`recording ${id} ${status}${reason ? ': ' + reason : ''}`);
    save(); notify(true);
  }
  async function checkSpace(id, rec, t) {
    if (t - rec.lastSpaceCheck < cfg.spaceCheckMs) return;
    rec.lastSpaceCheck = t;
    const problem = await spaceProblem();
    if (problem) stopRecording(id, problem);
  }

  // ---- the scheduler ----
  async function tick() {
    if (closed || ticking) return;
    ticking = true;
    try {
      const t = now();
      materialize();
      for (const [id, rec] of active) {
        const item = find(id);
        if (!item) continue;
        if (t >= item.end + cfg.postRollMs) stopRecording(id, null);
        else await checkSpace(id, rec, t);
      }
      const due = items.filter((x) => x.status === 'scheduled' && t >= x.start - cfg.preRollMs).sort((a, b) => a.start - b.start);
      for (const item of due) {
        if (t >= item.end) { failItem(item.id, 'missed'); continue; }
        const problem = await slotProblem(item, t);
        if (problem === 'wait') continue;
        if (problem) { failItem(item.id, problem); continue; }
        await startRecording(item);
      }
    } catch (err) {
      log('dvr tick failed: ' + redact(err.message));
    } finally { ticking = false; }
  }

  // ---- public: list, remove, playback ----
  async function remove(id) {
    validId(id);
    const item = find(id);
    if (!item) fail('Unknown recording.');
    const rec = active.get(id);
    if (rec) { rec.discard = true; stopRecording(id, null); }
    if (item.status === 'scheduled') dismissed = dismissed.concat([id]).slice(-MAX_ITEMS);
    items = items.filter((x) => x.id !== id);
    save(); notify(true);
    if (item.file) {
      const stem = item.file.replace(/\.(ts|mp4)$/i, '');
      // The capture may still be closing its file: remove after it exits.
      if (rec) await waitFor(() => !rec.handle, cfg.stopGraceMs + 1000);
      await Promise.all([stem + '.ts', stem + '.mp4', stem + '.mp4.part'].map((f) => fsp.rm(f, { force: true })));
    }
    return snapshot();
  }
  /** The file of a finished (or partially kept) recording, else null. */
  function playableFile(id) {
    if (typeof id !== 'string' || !ID_PATTERN.test(id)) return null;
    const item = find(id);
    if (!item || !['completed', 'failed'].includes(item.status) || !item.file || !/\.(mp4|ts)$/i.test(item.file)) return null;
    return fs.existsSync(item.file) ? item.file : null;
  }
  async function serveRecording(request, id) {
    if (!['GET', 'HEAD'].includes(request.method)) return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
    const file = playableFile(id);
    if (!file) return new Response('Not found', { status: 404 });
    return rangeResponse(file, request);
  }

  // ---- startup recovery and shutdown ----
  function recover() {
    const interrupted = items.filter((x) => x.status === 'recording');
    for (const x of interrupted) {
      const bytes = x.file && fs.existsSync(x.file) ? fs.statSync(x.file).size : 0;
      update(x.id, { status: 'failed', reason: 'interrupted', bytes, endedAt: x.endedAt || now(), file: bytes ? x.file : '' });
    }
    // Keep each partial capture (crash or quit) and make it seekable in the player.
    const partials = items.filter((x) => x.status === 'failed' && x.reason === 'interrupted' && /\.ts$/i.test(x.file || '') && fs.existsSync(x.file));
    for (const x of partials) {
      track(finalize(x.file).then(async (mp4) => { if (find(x.id)) { update(x.id, { file: mp4, bytes: await sizeOf(mp4) }); save(); notify(true); } })
        .catch((err) => log(`interrupted recording ${x.id} kept as MPEG-TS: ${redact(err.message)}`)));
    }
    const t = now();
    for (const x of items.filter((i) => i.status === 'scheduled' && i.end <= t)) update(x.id, { status: 'failed', reason: 'missed', endedAt: t });
  }
  /** Quit: stop every capture and record it as interrupted (synchronously; partial files stay). */
  function close() {
    if (closed) return;
    for (const [id, rec] of active) {
      rec.stopping = true; rec.finalReason = 'interrupted';
      if (rec.handle) rec.handle.kill();
      const item = find(id);
      if (item) update(id, { status: 'failed', reason: 'interrupted', endedAt: now(), bytes: fs.existsSync(rec.file) ? fs.statSync(rec.file).size : item.bytes });
    }
    closed = true;
    clearInterval(interval); clearTimeout(notifyTimer);
    try { save(); } catch (err) { log('recordings list not saved: ' + err.message); }
  }
  async function whenIdle() { while (pending.size || [...active.values()].some((r) => r.handle)) await Promise.allSettled([...pending, new Promise((r) => setTimeout(r, 20))]); }

  load();
  recover();
  materialize();
  try { save(); } catch (err) { log('recordings list not saved: ' + err.message); }
  if (options.autoTick !== false) { interval = setInterval(tick, cfg.tickMs); if (interval.unref) interval.unref(); setImmediate(tick); }
  return {
    setTimers, list: snapshot, remove, setFolder, setQuota, usage, tick, close, whenIdle, serveRecording, playableFile,
    get folder() { return folder; }, isRecording: () => active.size > 0,
  };
}

function pick(source, keys) {
  return Object.fromEntries(keys.filter((k) => Number.isFinite(source[k]) && source[k] >= 0).map((k) => [k, source[k]]));
}
function waitFor(predicate, timeoutMs) {
  const started = Date.now();
  return new Promise((resolve) => {
    const check = () => (predicate() || Date.now() - started > timeoutMs ? resolve() : setTimeout(check, 20));
    check();
  });
}
async function rangeResponse(file, request) {
  const size = (await fsp.stat(file)).size;
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(request.headers.get('range') || '').trim());
  let start = 0, end = size - 1;
  if (m && (m[1] !== '' || m[2] !== '')) {
    if (m[1] === '') start = Math.max(0, size - Number(m[2])); else { start = Number(m[1]); if (m[2] !== '') end = Math.min(Number(m[2]), size - 1); }
    if (start >= size || end < start) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } });
  }
  const headers = { 'content-type': /\.ts$/i.test(file) ? 'video/mp2t' : 'video/mp4', 'accept-ranges': 'bytes', 'content-length': String(end - start + 1), 'cache-control': 'no-store' };
  if (m) headers['content-range'] = `bytes ${start}-${end}/${size}`;
  const body = request.method === 'HEAD' ? null : Readable.toWeb(fs.createReadStream(file, { start, end }));
  return new Response(body, { status: m ? 206 : 200, headers });
}

// ---- Electron wiring (main.cjs): the connected provider, its single connection, and app paths ----
const SLOT_WAIT_MS = 8_000;
const SLOT_POLL_MS = 400;
/**
 * The engine bound to the app: live stream URLs from desktop/provider.cjs, the account's connection
 * limit from the cached catalog, and the same "wait until the panel shows no active connection"
 * polling the stream proxy uses before opening a live stream on a single-connection account.
 * @param {{ userData: string, defaultDir: string, provider: object, isPlaybackActive: () => boolean,
 *   onChange?: Function, log?: Function }} deps
 */
function createAppDvr(deps) {
  const { provider } = deps;
  const maxConnections = async () => {
    const catalog = await provider.getCatalog();
    return Math.max(1, Number(catalog && catalog.account && catalog.account.maxConnections) || 1);
  };
  async function waitForSlot(signal) {
    if (await maxConnections() > 1) return;
    provider.releaseMedia(); // background VOD-cache reads stop; the viewer is not playing
    const started = Date.now();
    while (Date.now() - started < SLOT_WAIT_MS && !signal.aborted) {
      try { if (Number((await provider.accountInfo()).activeConnections) === 0) return; } catch { return; }
      await new Promise((r) => setTimeout(r, SLOT_POLL_MS));
    }
  }
  return createDvrEngine({
    storeFile: path.join(deps.userData, 'recordings.json'),
    defaultDir: deps.defaultDir,
    resolveStream: (item) => provider.streamUrlFor('live', Number(item.channelSid), 'ts'),
    connection: async () => ({ maxConnections: await maxConnections(), playbackActive: !!deps.isPlaybackActive() }),
    waitForSlot,
    onChange: deps.onChange,
    log: deps.log,
  });
}

module.exports = { createAppDvr, createDvrEngine, normalizeTimer, quotaBytesFromGb, recordingId, redact, captureArgs, validId, REASONS, DEFAULTS };
