// Offline downloads (Electron main process). One title at a time over the provider's single
// connection, resumable `.part` files, a queue that survives restarts, and a user-chosen folder
// (default ~/Downloads/Relay TV). Playback of a non-downloaded title takes priority: downloads
// yield the connection while the player streams and continue when it closes.
'use strict';
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

const MAX_ATTEMPTS = 4;
const RETRY_MS = [2_000, 6_000, 15_000];
const SPACE_MARGIN_BYTES = 512 * 1024 * 1024;
const SAVE_EVERY_MS = 2_000;
const NOTIFY_EVERY_MS = 400;
const STATES = ['queued', 'downloading', 'paused', 'done', 'failed'];

// File-system safe name (macOS/Windows): no separators, reserved characters or trailing dots.
function safeName(text, fallback) {
  const s = String(text || '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '').slice(0, 120);
  return s || fallback;
}
function extOf(ext) { return /^[a-z0-9]{1,8}$/i.test(String(ext || '')) ? String(ext).toLowerCase() : 'mp4'; }
function pad(n) { return String(Math.max(0, Number(n) || 0)).padStart(2, '0'); }
// Where a title lands inside the download folder.
function relativePath(item) {
  const ext = extOf(item.ext);
  if (item.kind === 'episode') {
    const show = safeName(item.series, 'Series');
    const name = safeName(`S${pad(item.season)}E${pad(item.episode)}${item.episodeTitle ? ' - ' + item.episodeTitle : ''}`, 'Episode ' + item.sid);
    return path.join(show, `${name}.${ext}`);
  }
  return `${safeName(item.title + (item.year ? ` (${item.year})` : ''), 'Movie ' + item.sid)}.${ext}`;
}
function keyOf(kind, sid) { return `${kind === 'episode' || kind === 'series' ? 'episode' : 'movie'}:${Number(sid)}`; }

/**
 * @param {{ storeFile: string, defaultDir: string,
 *   open: (item: object, start: number, signal: AbortSignal) => Promise<{status: number, start?: number, total: number|null, body: AsyncIterable<Uint8Array>}>,
 *   freeBytes?: (dir: string) => Promise<number>, onChange?: (snapshot: object) => void, log?: (msg: string) => void, retryMs?: number[] }} options
 */
function createDownloadManager(options) {
  const { storeFile, defaultDir, open } = options;
  const log = options.log || (() => {});
  const retryMs = options.retryMs || RETRY_MS;
  const freeBytes = options.freeBytes || (async (dir) => { try { const s = await fsp.statfs(dir); return Number(s.bavail) * Number(s.bsize); } catch { return Infinity; } });
  let folder = defaultDir, items = [], active = null, blocked = 0, saveTimer = null, notifyTimer = null, closed = false;

  // ---- persistence (no credentials: stream URLs are resolved when a download starts) ----
  function load() {
    try {
      const data = JSON.parse(fs.readFileSync(storeFile, 'utf8'));
      if (typeof data.folder === 'string' && path.isAbsolute(data.folder)) folder = data.folder;
      items = (Array.isArray(data.items) ? data.items : []).filter((x) => x && typeof x.id === 'string' && STATES.includes(x.state)).map((x) => ({ ...x, state: x.state === 'downloading' ? 'queued' : x.state, speed: 0 }));
      // A finished file that was deleted outside the app is no longer a download.
      items = items.filter((x) => x.state !== 'done' || fs.existsSync(x.file));
    } catch (err) { if (err.code !== 'ENOENT') log('downloads list unreadable: ' + err.message); }
  }
  function save() {
    clearTimeout(saveTimer); saveTimer = null;
    const data = { folder, items: items.map(({ speed, ...rest }) => rest) };
    fs.mkdirSync(path.dirname(storeFile), { recursive: true });
    const tmp = storeFile + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data));
    fs.renameSync(tmp, storeFile);
  }
  function saveSoon() { if (!saveTimer) saveTimer = setTimeout(save, SAVE_EVERY_MS); }
  function snapshot() {
    return { folder, defaultFolder: defaultDir, paused: blocked > 0, items: items.map((x) => ({ id: x.id, kind: x.kind, sid: x.sid, seriesId: x.seriesId, title: x.title, sub: x.sub, art: x.art, size: x.size, received: x.received, state: x.state, error: x.error || '', speed: x.speed || 0, file: x.state === 'done' ? x.file : '', addedAt: x.addedAt, waiting: x.state === 'queued' && blocked > 0 })) };
  }
  function notify(now) {
    if (!options.onChange) return;
    if (now) { clearTimeout(notifyTimer); notifyTimer = null; options.onChange(snapshot()); return; }
    if (!notifyTimer) notifyTimer = setTimeout(() => { notifyTimer = null; options.onChange(snapshot()); }, NOTIFY_EVERY_MS);
  }
  const find = (id) => items.find((x) => x.id === id);
  function update(id, patch) { items = items.map((x) => (x.id === id ? { ...x, ...patch } : x)); return find(id); }

  // ---- the single worker ----
  function pump() {
    if (closed || active || blocked > 0) return;
    const now = Date.now();
    const next = items.find((x) => x.state === 'queued' && !(x.notBefore > now));
    if (next) return run(next.id);
    const later = items.filter((x) => x.state === 'queued' && x.notBefore > now).map((x) => x.notBefore);
    if (later.length) setTimeout(pump, Math.min(...later) - now + 10);
  }
  async function run(id) {
    const controller = new AbortController();
    const mine = { id, controller };
    active = mine; // ownership is per run: a paused-then-resumed title has a new run
    let item = update(id, { state: 'downloading', error: '' });
    notify(true);
    try {
      await fsp.mkdir(path.dirname(item.file), { recursive: true });
      const part = item.file + '.part';
      let received = 0;
      try { received = (await fsp.stat(part)).size; } catch { received = 0; }
      if (item.size && received >= item.size) received = 0; // stale part: start over
      const space = await freeBytes(path.dirname(item.file));
      if (item.size && space < item.size - received + SPACE_MARGIN_BYTES) throw Object.assign(new Error(`Not enough free space in “${path.dirname(item.file)}”.`), { permanent: true });
      const res = await open(item, received, controller.signal);
      if (res.status !== 200 && res.status !== 206) throw new Error('The provider answered HTTP ' + res.status + '.');
      const startAt = res.status === 200 ? 0 : Number.isFinite(res.start) ? res.start : received;
      if (startAt !== received) received = startAt; // the server decides where its bytes start
      const fh = await fsp.open(part, received === 0 ? 'w' : 'r+');
      let window = { at: Date.now(), bytes: received };
      try {
        item = update(id, { size: res.total || item.size, received });
        for await (const chunk of res.body) {
          if (controller.signal.aborted) break;
          await fh.write(chunk, 0, chunk.byteLength, received);
          received += chunk.byteLength;
          const now = Date.now();
          if (now - window.at >= 1000) { item = update(id, { speed: Math.round((received - window.bytes) * 1000 / (now - window.at)) }); window = { at: now, bytes: received }; }
          item = update(id, { received, attempts: 0 });
          notify(); saveSoon();
        }
      } finally { await fh.close(); }
      if (controller.signal.aborted) return;
      if (item.size && received < item.size) throw new Error('The connection ended before the download finished.');
      await fsp.rename(part, item.file);
      update(id, { state: 'done', received, size: item.size || received, speed: 0, completedAt: Date.now() });
      log('download finished: ' + path.basename(item.file));
    } catch (err) {
      if (controller.signal.aborted) return;
      const current = find(id); if (!current) return;
      const attempts = (current.attempts || 0) + 1;
      if (err.permanent || attempts >= MAX_ATTEMPTS) update(id, { state: 'failed', error: err.message, attempts, speed: 0 });
      else update(id, { state: 'queued', error: err.message, attempts, speed: 0, notBefore: Date.now() + retryMs[Math.min(attempts - 1, retryMs.length - 1)] });
    } finally {
      if (active === mine) {
        active = null;
        if (find(id) && find(id).state === 'downloading') update(id, { state: 'queued', speed: 0 });
        save(); notify(true);
        if (!closed) setImmediate(pump);
      }
    }
  }
  function stopActive() { if (active) { active.controller.abort(); active = null; } }

  // ---- public operations ----
  function add(spec) {
    const kind = spec.kind === 'episode' ? 'episode' : 'movie';
    const sid = Number(spec.sid);
    if (!Number.isSafeInteger(sid) || sid <= 0) throw new Error('This title cannot be downloaded.');
    const id = keyOf(kind, sid);
    const existing = find(id);
    if (existing) return { added: false, item: existing };
    const item = { id, kind, sid, seriesId: Number(spec.seriesId) || null, ext: extOf(spec.ext), title: String(spec.title || 'Untitled').slice(0, 200), sub: String(spec.sub || '').slice(0, 200), year: String(spec.year || '').slice(0, 4), series: String(spec.series || spec.title || '').slice(0, 200), season: Number(spec.season) || 0, episode: Number(spec.episode) || 0, episodeTitle: String(spec.episodeTitle || '').slice(0, 200), art: /^(https?|app):\/\//i.test(String(spec.art || '')) ? String(spec.art) : '', size: Number(spec.size) || 0, received: 0, state: 'queued', addedAt: Date.now() };
    item.file = uniqueFile(path.join(folder, relativePath(item)));
    items = items.concat([item]);
    save(); notify(true); pump();
    return { added: true, item };
  }
  // Never overwrite another download or an unrelated file with the same name.
  function uniqueFile(file) {
    const taken = (f) => fs.existsSync(f) || fs.existsSync(f + '.part') || items.some((x) => x.file === f);
    if (!taken(file)) return file;
    const { dir, name, ext } = path.parse(file);
    for (let i = 2; i < 1000; i++) { const f = path.join(dir, `${name} (${i})${ext}`); if (!taken(f)) return f; }
    return path.join(dir, `${name} (${Date.now()})${ext}`);
  }
  function pause(id) {
    const item = find(id); if (!item || !['queued', 'downloading'].includes(item.state)) return snapshot();
    if (active && active.id === id) stopActive();
    update(id, { state: 'paused', speed: 0 }); save(); notify(true); pump();
    return snapshot();
  }
  function resume(id) {
    const item = find(id); if (!item || !['paused', 'failed'].includes(item.state)) return snapshot();
    update(id, { state: 'queued', error: '', attempts: 0, notBefore: 0 }); save(); notify(true); pump();
    return snapshot();
  }
  async function remove(id) {
    const item = find(id); if (!item) return snapshot();
    if (active && active.id === id) stopActive();
    items = items.filter((x) => x.id !== id);
    save(); notify(true);
    await Promise.all([fsp.rm(item.file + '.part', { force: true }), item.state === 'done' ? fsp.rm(item.file, { force: true }) : null]);
    await removeEmptyDir(path.dirname(item.file));
    pump();
    return snapshot();
  }
  async function removeEmptyDir(dir) {
    if (path.resolve(dir) === path.resolve(folder)) return;
    try { if (!(await fsp.readdir(dir)).length) await fsp.rmdir(dir); } catch { /* not empty or already gone */ }
  }
  async function removeAll() { for (const item of items.slice()) await remove(item.id); return snapshot(); }
  // New downloads go to `dir`; finished files stay where they are.
  async function setFolder(dir) {
    if (typeof dir !== 'string' || !path.isAbsolute(dir)) throw new Error('Choose a folder on this computer.');
    await fsp.mkdir(dir, { recursive: true });
    const probe = path.join(dir, `.relay-write-test-${process.pid}`);
    try { await fsp.writeFile(probe, ''); await fsp.rm(probe, { force: true }); } catch { throw new Error(`Relay can’t save files in “${dir}”. Choose another folder.`); }
    folder = dir;
    // Queued downloads that have not started yet follow the new folder.
    items = items.map((x) => (x.state === 'queued' && !x.received && !(active && active.id === x.id) ? { ...x, file: uniqueFile(path.join(folder, relativePath(x))) } : x));
    save(); notify(true);
    return snapshot();
  }
  // Playback of a non-downloaded title needs the connection: hold the queue until it is released.
  function yieldConnection() { blocked = 1; if (active) { const id = active.id; stopActive(); update(id, { state: 'queued', speed: 0 }); } notify(true); }
  function releaseConnection() { if (!blocked) return; blocked = 0; notify(true); pump(); }
  // A finished download of this title (served to the player from disk, offline).
  function completedFile(kind, sid) {
    const item = find(keyOf(kind, sid));
    return item && item.state === 'done' && fs.existsSync(item.file) ? item.file : null;
  }
  async function usage() {
    const used = items.reduce((n, x) => n + (x.state === 'done' ? x.size || 0 : x.received || 0), 0);
    // Measure the folder's disk without creating it (it is created by the first download).
    let probe = folder;
    while (!fs.existsSync(probe) && path.dirname(probe) !== probe) probe = path.dirname(probe);
    let free = Infinity;
    try { free = await freeBytes(probe); } catch { /* unknown */ }
    return { used, free: Number.isFinite(free) ? free : null, folder };
  }
  function close() { closed = true; stopActive(); clearTimeout(notifyTimer); if (saveTimer) save(); }

  load();
  setImmediate(pump);
  return { add, pause, resume, remove, removeAll, setFolder, yieldConnection, releaseConnection, completedFile, usage, list: snapshot, close, get folder() { return folder; } };
}

module.exports = { createDownloadManager, relativePath, safeName, keyOf };
