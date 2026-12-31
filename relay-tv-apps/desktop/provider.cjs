// Relay TV provider layer (Electron main process): credential storage (OS keychain via
// safeStorage), the cached catalog and the same-origin stream proxy. The Xtream Codes API itself
// is the shared client in shell/provider-client.js, the same code the browser and mobile apps run.
'use strict';
const { app, net, safeStorage } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const media = require('./media.cjs');
const { createVodCache } = require('./vod-cache.cjs');
const { createDownloadManager } = require('./downloads.cjs');
const m3u = require('./m3u-source.cjs');
const mediaSource = require('./media-source.cjs');
const { downloadsDir } = require('./store.cjs');
const { createVault } = require('./accounts-vault.cjs');

// Some providers reset connections from generic HTTP clients; identify as a player.
const USER_AGENT = 'RelayTV/2.0 (Macintosh)';
// Complete series lists of large providers have taken over two minutes to download.
const API_TIMEOUT_MS = 300_000;

const xtream = require(sharedClientPath());
const client = xtream.createClient({
  timeout: API_TIMEOUT_MS,
  unreachable: 'Could not reach the provider.',
  fetch: (url, init = {}) => net.fetch(url, { signal: init.signal, headers: { 'User-Agent': USER_AGENT } }),
});

// Plex, Jellyfin and Emby. The sign-in address can be replaced in development only (tests).
const mediaServers = mediaSource.createMediaSource({ fetch: (url, init = {}) => net.fetch(url, { ...init, headers: { 'User-Agent': USER_AGENT, ...init.headers } }), plexAccount: app.isPackaged ? '' : process.env.RELAY_PLEX_ACCOUNT });
const userData = () => app.getPath('userData');
const credentialsFile = () => path.join(userData(), 'provider.json');
const catalogFile = () => path.join(userData(), 'catalog.json');
let vaultInstance = null;
function vault() {
  if (!vaultInstance) vaultInstance = createVault(path.join(userData(), 'accounts.json'), {
    encrypt: (text) => { if (!safeStorage.isEncryptionAvailable()) throw new Error('Secure credential storage is unavailable on this machine.'); return safeStorage.encryptString(text).toString('base64'); },
    decrypt: (b64) => safeStorage.decryptString(Buffer.from(b64, 'base64')),
  });
  return vaultInstance;
}
function rememberAccount(creds, name, content) {
  try { vault().remember(creds, name, content); } catch (err) { console.warn('[provider] saved playlists not updated:', err.message); }
}

let importInFlight = null;
let forgetInFlight = null;
let activeImport = null;

// The renderer bundle staged by scripts/build-www.mjs carries the shared client; packaged apps include it.
function sharedClientPath() {
  for (const dir of [path.join(__dirname, 'www'), path.join(__dirname, '..', 'www', 'desktop')]) {
    const file = path.join(dir, 'shell', 'provider-client.js');
    if (fs.existsSync(file)) return file;
  }
  throw new Error('Relay TV: shared provider client not found. Run `npm run build:www` in relay-tv-apps first.');
}

// ---- account file -------------------------------------------------------------------------
function saveCredentials(creds, catalog) {
  const json = JSON.stringify(creds);
  if (!safeStorage.isEncryptionAvailable()) throw new Error('Secure credential storage is unavailable on this machine.');
  // One atomic file commit keeps credentials and their catalog on the same account.
  const payload = { enc: safeStorage.encryptString(json).toString('base64'), catalog };
  const staged = credentialsFile() + '.tmp';
  try {
    fs.writeFileSync(staged, JSON.stringify(payload), { mode: 0o600 });
    fs.renameSync(staged, credentialsFile());
  } finally { fs.rmSync(staged, { force: true }); }
}

// The account file holds the whole catalog (tens of megabytes for large providers), so it is parsed
// once per on-disk version rather than on every stream request. Credentials are decrypted per use.
let loadedAccount = null;
function fileVersion(file) {
  try { const s = fs.statSync(file); return `${s.mtimeMs}:${s.size}`; } catch { return '-'; }
}
function loadAccountFile() {
  const version = `${fileVersion(credentialsFile())}|${fileVersion(catalogFile())}`;
  if (loadedAccount && loadedAccount.version === version) return loadedAccount;
  const entry = { version, payload: null, catalog: undefined };
  try { entry.payload = JSON.parse(fs.readFileSync(credentialsFile(), 'utf8')); }
  catch (err) { if (err.code !== 'ENOENT') console.warn('[provider] cannot read account:', err.message); }
  loadedAccount = entry;
  return entry;
}
// 'none' (no saved login), 'ok', 'locked' (macOS Keychain did not release the encryption key — e.g.
// access was denied, or asked while the screen was locked) or 'unreadable' (damaged account file).
let credentialState = 'none';
function loadCredentials() {
  const payload = loadAccountFile().payload;
  if (!payload) { credentialState = 'none'; return null; }
  try {
    const creds = payload.enc ? JSON.parse(safeStorage.decryptString(Buffer.from(payload.enc, 'base64')))
      : payload.plain ? JSON.parse(payload.plain) : null;
    if (creds && mediaSource.isKind(creds.kind)) { const saved = mediaSource.restore(creds); credentialState = saved ? 'ok' : 'unreadable'; return saved && { ...saved, name: typeof creds.name === 'string' ? creds.name : '' }; }
    if (creds && m3u.isM3uCreds(creds)) { credentialState = 'ok'; return { kind: m3u.KIND, host: String(creds.host), user: '', pass: '', source: typeof creds.source === 'string' ? creds.source : '', name: typeof creds.name === 'string' ? creds.name : '' }; }
    if (creds) { credentialState = 'ok'; return { ...xtream.normalizeConnection(creds), name: typeof creds.name === 'string' ? creds.name : '' }; }
    credentialState = 'unreadable';
  } catch (err) {
    credentialState = payload.enc && !safeStorage.isEncryptionAvailable() ? 'locked' : 'unreadable';
    console.warn('[provider] cannot read credentials:', err.message);
  }
  return null;
}
function storedCatalog(entry) {
  if (entry.catalog !== undefined) return entry.catalog;
  let catalog = null;
  if (Object.prototype.hasOwnProperty.call(entry.payload, 'catalog')) catalog = entry.payload.catalog;
  else {
    // Compatibility with installs that saved their catalog in a separate file.
    try { catalog = JSON.parse(fs.readFileSync(catalogFile(), 'utf8')); }
    catch (err) { if (err.code !== 'ENOENT') console.warn('[provider] cannot read catalog:', err.message); }
  }
  entry.catalog = xtream.validCatalog(catalog) ? catalog : null;
  return entry.catalog;
}
// The saved playlist's name and server (never its login) while the encrypted login cannot be opened.
function lockedPlaylist() {
  const entry = loadAccountFile();
  const catalog = entry.payload ? storedCatalog(entry) : null;
  return catalog ? { name: catalog.playlist.name, host: catalog.playlist.host } : null;
}
async function getCatalog() {
  if (importInFlight) { try { await importInFlight; } catch { /* reported to the caller of connect() */ } }
  const creds = loadCredentials();
  if (!creds) return null;
  const catalog = storedCatalog(loadAccountFile());
  return catalog && catalog.playlist.host === creds.host ? catalog : null;
}

// ---- series details -----------------------------------------------------------------------
let seriesGeneration = 0;
const seriesCache = new Map();
const seriesCachedAt = new Map();
// Series details are re-read after this long so newly released episodes show up.
const SERIES_TTL_MS = 10 * 60 * 1000;
const seriesSizes = new Map();
async function getSeries(id) {
  id = Number(id);
  const catalog = await getCatalog();
  const creds = loadCredentials();
  if (!creds || !catalog || !catalog.series.some((s) => s.id === id)) throw new Error('This series is not in the connected library.');
  const identity = JSON.stringify(creds);
  const key = identity + ':' + id;
  if (seriesCache.has(key) && Date.now() - seriesCachedAt.get(key) < SERIES_TTL_MS) return seriesCache.get(key);
  const generation = seriesGeneration;
  const request = mediaSource.isKind(creds.kind) ? mediaServers.series(creds, catalog, id).then(({ detail, refs }) => {
    // Episodes newer than the import play after a restart too.
    if (refs && generation === seriesGeneration && !importInFlight && JSON.stringify(loadCredentials()) === identity) saveCredentials(creds, { ...catalog, refs });
    return detail;
  }) : client.series(creds, id);
  const pending = request.then((result) => {
    if (generation !== seriesGeneration || JSON.stringify(loadCredentials()) !== identity) throw new Error('The connected playlist changed.');
    seriesSizes.set(key, Buffer.byteLength(JSON.stringify(result)));
    return result;
  }).catch((err) => { if (seriesCache.get(key) === pending) seriesCache.delete(key); throw err; });
  seriesCache.set(key, pending);
  seriesCachedAt.set(key, Date.now());
  return pending;
}

// ---- movie details (get_vod_info) and the live account summary ----------------------------------
const vodCache = new Map();
async function getVod(id) {
  id = Number(id);
  const catalog = await getCatalog();
  const creds = loadCredentials();
  if (!creds || !catalog || !catalog.movies.some((m) => m.id === id)) throw new Error('This movie is not in the connected library.');
  const identity = JSON.stringify(creds);
  const key = identity + ':' + id;
  if (vodCache.has(key)) return vodCache.get(key);
  const generation = seriesGeneration;
  const request = mediaSource.isKind(creds.kind) ? mediaServers.vod(creds, catalog, id) : client.vod(creds, id);
  const pending = request.then((result) => {
    if (generation !== seriesGeneration || JSON.stringify(loadCredentials()) !== identity) throw new Error('The connected playlist changed.');
    seriesSizes.set('vod:' + key, Buffer.byteLength(JSON.stringify(result)));
    return result;
  }).catch((err) => { if (vodCache.get(key) === pending) vodCache.delete(key); throw err; });
  vodCache.set(key, pending);
  return pending;
}
async function accountInfo() {
  const creds = loadCredentials();
  if (!creds) throw new Error('No playlist is connected.');
  if (mediaSource.isKind(creds.kind)) return mediaServers.accountInfo(creds, await getCatalog());
  if (m3u.isM3uCreds(creds)) return m3u.accountSummary(await getCatalog());
  return client.accountSummary(creds, undefined, 20000);
}

// ---- guide data (short EPG per channel) --------------------------------------------------------
let epgCache = null;
let epgIdentity = null;
async function getEpg(ids) {
  const creds = loadCredentials();
  if (!creds) throw new Error('No playlist is connected.');
  if (m3u.isM3uCreds(creds) || mediaSource.isKind(creds.kind)) return {}; // M3U guide data comes from XMLTV sources (tvg-id)
  const identity = JSON.stringify(creds);
  if (!epgCache || epgIdentity !== identity) {
    epgIdentity = identity;
    epgCache = xtream.createEpgCache((id, limit) => client.shortEpg(creds, id, limit));
  }
  return epgCache.get(Array.isArray(ids) ? ids : []);
}

// ---- public operations (IPC) ----------------------------------------------------------------
async function connect(input) {
  if (importInFlight || forgetInFlight) throw new Error('A playlist operation is already in progress.');
  if (m3u.isPlainM3u(input)) return connectM3u(input);
  if (mediaSource.isKind(input && input.type)) return connectMedia(input);
  const creds = xtream.normalizeConnection(input);
  const previous = loadCredentials();
  const previousCatalog = previous && storedCatalog(loadAccountFile());
  const operation = { cancelled: false, controller: new AbortController() };
  activeImport = operation;
  const run = client.importCatalog(creds, input.name, operation.controller.signal).then((catalog) => {
    if (operation.cancelled) throw new Error('Playlist import cancelled.');
    catalog.libraryId = previous && previous.host === creds.host && previous.user === creds.user && previousCatalog && previousCatalog.libraryId || randomUUID();
    catalog.replacesLibrary = !!(previous && (previous.host !== creds.host || previous.user !== creds.user) || previousCatalog && previousCatalog.replacesLibrary);
    saveCredentials({ ...creds, name: catalog.playlist.name }, catalog);
    rememberAccount(creds, catalog.playlist.name);
    seriesGeneration++; seriesCache.clear(); vodCache.clear(); seriesSizes.clear(); epgCache = null;
    return catalog;
  });
  importInFlight = run;
  try { return xtream.summary(await run); }
  finally { if (importInFlight === run) { importInFlight = null; activeImport = null; } }
}
// Plain M3U (file or link): parsed by the shared shell/m3u.js into the same catalog shape.
async function fetchText(url, maxBytes) {
  const res = await net.fetch(url, { headers: { 'User-Agent': USER_AGENT } });
  if (!res.ok) throw new Error('The playlist server answered ' + res.status + '.');
  const text = await res.text();
  if (Buffer.byteLength(text) > maxBytes) throw new Error('That playlist is too large to import.');
  return text;
}
async function connectM3u(input) {
  const previous = loadCredentials();
  const previousCatalog = previous && storedCatalog(loadAccountFile());
  const run = m3u.load(input, fetchText).then(({ creds, catalog }) => {
    catalog.libraryId = previous && previous.host === creds.host && previousCatalog && previousCatalog.libraryId || randomUUID();
    catalog.replacesLibrary = !!(previous && previous.host !== creds.host || previousCatalog && previousCatalog.replacesLibrary);
    saveCredentials(creds, catalog);
    rememberAccount(creds, catalog.playlist.name, input.type === 'file' ? input.content : '');
    seriesGeneration++; seriesCache.clear(); vodCache.clear(); seriesSizes.clear(); epgCache = null;
    return catalog;
  });
  importInFlight = run;
  try { return xtream.summary(await run); }
  finally { if (importInFlight === run) importInFlight = null; }
}
async function connectMedia(input) {
  const previous = loadCredentials();
  const previousCatalog = previous && storedCatalog(loadAccountFile());
  const operation = { cancelled: false, controller: new AbortController() };
  activeImport = operation;
  const run = mediaServers.load(input, operation.controller.signal).then(({ creds, catalog }) => {
    if (operation.cancelled) throw new Error('Playlist import cancelled.');
    const isSame = !!previous && previous.host === creds.host && previous.user === creds.user;
    const next = { ...catalog, libraryId: isSame && previousCatalog && previousCatalog.libraryId || randomUUID(), replacesLibrary: !!(previous && !isSame || previousCatalog && previousCatalog.replacesLibrary) };
    saveCredentials({ ...creds, name: next.playlist.name }, next);
    rememberAccount(creds, next.playlist.name);
    seriesGeneration++; seriesCache.clear(); vodCache.clear(); seriesSizes.clear(); epgCache = null;
    return next;
  });
  importInFlight = run;
  try { return xtream.summary(await run); }
  finally { if (importInFlight === run) { importInFlight = null; activeImport = null; } }
}
/** Why a movie or episode of a media server does not play; '' when there is nothing to add. */
async function explain(kind, id, ext) {
  const creds = loadCredentials();
  return creds && mediaSource.isKind(creds.kind) ? mediaServers.explain(creds, await getCatalog(), kind, id, ext) : '';
}
async function proxyArt(artPath) {
  const creds = loadCredentials();
  try { return creds && mediaSource.isKind(creds.kind) ? await mediaServers.artResponse(creds, artPath) : new Response('Not found', { status: 404 }); }
  catch (err) { console.warn('[provider] artwork unavailable:', err.message); return new Response('Not found', { status: 404 }); }
}
/** The library for the window: artwork through app://relay/art, without the server's file names. */
async function windowCatalog() {
  const catalog = await getCatalog();
  return catalog && mediaSource.isKind(catalog.playlist.kind) ? mediaSource.forWindow(catalog) : catalog;
}
function cancelConnect() { if (activeImport) { activeImport.cancelled = true; activeImport.controller.abort(); } }
// Re-imports the connected playlist with its stored credentials (Settings ▸ Playlists ▸ Refresh now).
async function refresh() {
  const creds = loadCredentials();
  if (!creds) throw new Error('No playlist is connected.');
  if (mediaSource.isKind(creds.kind)) return connect(mediaSource.connectionOf(creds, creds.name));
  if (m3u.isM3uCreds(creds)) {
    if (!creds.source) throw new Error('This playlist was imported from a file. Add the file again to update it.');
    return connect({ type: 'm3u', url: creds.source, name: creds.name });
  }
  return connect({ host: creds.host, user: creds.user, pass: creds.pass, name: creds.name });
}

async function status() {
  const catalog = await getCatalog();
  return { connected: !!catalog, credentials: credentialState, playlist: catalog ? catalog.playlist : null, counts: catalog ? catalog.counts : null, importedAt: catalog ? catalog.importedAt : null };
}
async function forget() {
  if (forgetInFlight) return forgetInFlight;
  const run = (async () => {
    if (importInFlight) { try { await importInFlight; } catch { /* connect reports the failure */ } }
    for (const f of [credentialsFile(), catalogFile()]) await fsp.rm(f, { force: true });
    loadedAccount = null;
    seriesGeneration++; seriesCache.clear(); vodCache.clear(); seriesSizes.clear(); epgCache = null;
    return { connected: false };
  })();
  forgetInFlight = run;
  try { return await run; }
  finally { if (forgetInFlight === run) forgetInFlight = null; }
}

// ---- media info: real tracks and duration of a title (ffprobe) ---------------------------------
async function mediaInfo(kind, id, ext) {
  const creds = loadCredentials();
  if (!creds) throw new Error('No playlist is connected.');
  const upstream = await reachableUrl(creds, kind, `${Number(id)}${ext ? '.' + xtream.extension(ext) : ''}`);
  if (!upstream) throw new Error('Bad stream reference.');
  // Prefer what the playing stream already revealed; a direct probe (its own connection) is the fallback.
  const offline = downloadedFile(kind, `${Number(id)}`);
  const source = offline || await vod().localUrl(upstream, upstream, { background: true });
  const info = await (media.cachedProbe(upstream) || media.probe(source, { key: upstream }));
  return { duration: info.duration, container: info.container, video: info.video, audio: info.audio, subtitles: info.subtitles || [], plan: media.plan(info, {}) };
}

// ---- single stream slot -------------------------------------------------------------------------
// The panel keeps counting a stream for a few seconds after it closes (and after a probe). On an
// account with one allowed connection, opening the next stream too early is refused (HTTP 406), so
// the proxy polls the account until it reports no active connection, up to SLOT_WAIT_MS.
const SLOT_WAIT_MS = 8_000;
const SLOT_POLL_MS = 400;
async function waitForStreamSlot(creds, signal, budgetMs = SLOT_WAIT_MS) {
  if (m3u.isM3uCreds(creds) || mediaSource.isKind(creds.kind)) return; // no account API: nothing to poll
  const catalog = await getCatalog();
  if (catalog && catalog.account && Number(catalog.account.maxConnections) > 1) return;
  const started = Date.now();
  while (Date.now() - started < budgetMs && !(signal && signal.aborted)) {
    try {
      const { user } = await client.account(creds, signal, SLOT_POLL_MS * 10);
      if (String(user.active_cons ?? '0') === '0') return;
    } catch (err) { return; } // the stream request itself reports a real failure
    await new Promise((r) => setTimeout(r, SLOT_POLL_MS));
  }
}

// ---- stream proxy: app://relay/stream/<kind>/<id>[.<ext>][?audio=N&t=S] -> provider ------------
// Natively playable media is passed through (byte ranges intact). A chosen audio track, an audio
// codec Chromium cannot decode, or MPEG-2 video goes through ffmpeg (remux/transcode to AAC).
// A Plex server is first found on this network, so its token never goes to another machine. A downloaded
// title plays without the server; it only needs a name of its own.
async function reachableUrl(creds, kind, idWithExt) {
  if (!mediaSource.isKind(creds.kind)) return streamUpstreamUrl(creds, kind, idWithExt);
  if (downloadedFile(kind, idWithExt)) return `http://downloaded.invalid/${kind}/${encodeURIComponent(idWithExt)}`;
  try { await mediaServers.ready(creds); } catch (err) { console.warn('[provider] media server not reached:', err.message); }
  return streamUpstreamUrl(creds, kind, idWithExt);
}
function streamUpstreamUrl(creds, kind, idWithExt) {
  if (mediaSource.isKind(creds.kind)) { const entry = loadAccountFile(); return mediaServers.upstreamUrl(creds, entry.payload ? storedCatalog(entry) : null, kind, idWithExt); }
  if (m3u.isM3uCreds(creds)) { const entry = loadAccountFile(); return m3u.upstreamUrl(entry.payload ? storedCatalog(entry) : null, kind, idWithExt); }
  const m = /^(\d+)(?:\.([a-z0-9]+))?$/i.exec(idWithExt);
  if (!m) return null;
  // Desktop live playback always uses MPEG-TS through mpegts.js.
  return xtream.streamUrl(creds, kind, m[1], kind === 'live' ? 'ts' : m[2]);
}
function streamOptions(request) {
  const url = new URL(request.url);
  const audio = url.searchParams.has('audio') ? Number(url.searchParams.get('audio')) : undefined;
  const start = Number(url.searchParams.get('t')) || 0;
  const deinterlace = url.searchParams.get('deint') === '1';
  const engine = url.searchParams.get('engine'); // the viewer's choice (shell/video-settings.js)
  return { audio: Number.isInteger(audio) && audio >= 0 ? audio : undefined, start: start > 0 ? start : 0, deinterlace, convert: engine === 'convert', direct: engine === 'direct' };
}
const PROBE_WAIT_MS = 250;
/** The promise's value if it settles within ms, else null (a rejection also gives null). */
function settledWithin(promise, ms) {
  let timer;
  return Promise.race([promise.catch(() => null), new Promise((resolve) => { timer = setTimeout(() => resolve(null), ms); })]).finally(() => clearTimeout(timer));
}
async function engineResponse(request, kind, upstream, options, creds, offline) {
  let decision;
  if (kind === 'live') {
    // Live TS plays natively through mpegts.js; probing would spend the account's only connection.
    // The player asks for ?audio=N after a native failure (or a track choice): remux blindly to AAC.
    // ?deint=1 (the user's deinterlace switch) needs decoded frames: transcode.
    if (options.audio === undefined && !options.deinterlace && !options.convert) return null;
    decision = options.deinterlace ? { mode: 'transcode', audio: options.audio || 0, reason: 'deinterlace', deinterlace: true } : { mode: options.convert ? 'transcode' : 'remux', audio: options.audio || 0, reason: 'requested' };
  } else {
    // VOD plays straight through (its first megabytes are probed on the way, see teeProbe); ffmpeg
    // is used only when the player asks for a track/offset/deinterlacing or the probe found unsupported media.
    // Never hold the first frames for a probe that is still running (ffprobe can take 10 s on an MP4
    // whose index sits at the end): play directly; if the probe later finds media that needs ffmpeg,
    // the player restarts through the remux path at the same position.
    const known = media.cachedProbe(upstream);
    const info = known ? await settledWithin(known, PROBE_WAIT_MS) : null;
    if (options.audio === undefined && !options.start && !options.deinterlace && !options.convert) {
      if (!info || options.direct) return null;
      decision = media.plan(info, {});
    } else if (info) decision = media.plan(info, { audio: options.audio, deinterlace: options.deinterlace, convert: options.convert });
    else decision = options.deinterlace ? { mode: 'transcode', audio: options.audio || 0, reason: 'deinterlace', deinterlace: true } : { mode: options.convert ? 'transcode' : 'remux', audio: options.audio || 0, reason: 'requested' };
  }
  if (decision.mode === 'direct' && !options.start) return null;
  if (decision.mode === 'direct') decision = { ...decision, mode: 'remux', reason: 'start-offset' }; // an offset needs ffmpeg
  if (kind === 'live') await waitForStreamSlot(creds, request.signal);
  if (request.method === 'HEAD') return new Response(null, { status: 200, headers: { 'content-type': kind === 'live' ? 'video/mp2t' : 'video/mp4', 'cache-control': 'no-store' } });
  const input = kind === 'live' ? upstream : offline || await vod().localUrl(upstream, upstream);
  const body = media.open(input, decision, { kind, start: options.start, signal: request.signal });
  const { Readable } = require('node:stream');
  return new Response(Readable.toWeb(body), { status: 200, headers: { 'content-type': kind === 'live' ? 'video/mp2t' : 'video/mp4', 'cache-control': 'no-store', 'x-relay-engine': decision.mode } });
}
// app://relay/subs/<kind>/<id>.<ext>?track=N -> one subtitle track as WebVTT
async function proxySubtitles(request, kind, idWithExt) {
  if (request.method !== 'GET') return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET' } });
  const creds = loadCredentials();
  if (!creds) return new Response('No playlist connected', { status: 409 });
  const upstream = await reachableUrl(creds, kind, idWithExt);
  if (!upstream) return new Response('Bad stream reference', { status: 400 });
  const track = Number(new URL(request.url).searchParams.get('track')) || 0;
  const { Readable } = require('node:stream');
  const input = await vod().localUrl(upstream, upstream, { background: true });
  return new Response(Readable.toWeb(media.openSubtitles(input, track, { signal: request.signal })), { status: 200, headers: { 'content-type': 'text/vtt; charset=utf-8', 'cache-control': 'no-store' } });
}
// A refusal right after another connection closed (seek, zap, probe) usually clears within seconds.
const REFUSAL_STATUSES = [403, 406, 429, 503];
const REFUSAL_RETRIES = 4;
const REFUSAL_DELAY_MS = 900;
async function fetchUpstreamWithRetry(upstream, init, creds) {
  let res;
  for (let attempt = 0; attempt <= REFUSAL_RETRIES; attempt += 1) {
    if (init.signal && init.signal.aborted) break;
    res = await net.fetch(upstream, init);
    if (!REFUSAL_STATUSES.includes(res.status)) return res;
    if (attempt === REFUSAL_RETRIES) break;
    await new Promise((r) => setTimeout(r, REFUSAL_DELAY_MS));
    await waitForStreamSlot(creds, init.signal, 3_000);
  }
  return res;
}
// RELAY_DEBUG_STREAM=1 traces stream requests in the main-process log (diagnostics only).
const DEBUG_STREAM = typeof process !== 'undefined' && process.env && process.env.RELAY_DEBUG_STREAM === '1';
const trace = (...args) => { if (DEBUG_STREAM) console.warn('[stream]', ...args); };
// ---- single-connection VOD cache --------------------------------------------------------------
// Every movie/episode byte (player ranges, ffmpeg remux, probe, subtitles) comes from one provider
// download per title (desktop/vod-cache.cjs), so seeking never waits for the account's only slot.
async function openUpstream(url, start, signal) {
  const creds = loadCredentials();
  if (!creds) throw new Error('No playlist is connected.');
  // Open at once: the panel's connection count lags for seconds after a stream or probe closes, so
  // polling it first delayed every start by up to 8 s. A real refusal is retried (after a slot wait)
  // by fetchUpstreamWithRetry.
  const res = await fetchUpstreamWithRetry(url, { headers: { 'User-Agent': USER_AGENT, Range: `bytes=${start}-` }, signal }, creds);
  const range = /bytes\s+(\d+)-\d+\/(\d+)/.exec(res.headers.get('content-range') || '');
  const total = range ? Number(range[2]) : res.status === 200 ? Number(res.headers.get('content-length')) || null : null;
  if (!res.body) throw new Error('The provider sent no data.');
  if (!total && res.ok) { await res.body.cancel(); throw Object.assign(new Error('The provider did not report the title size.'), { permanent: true }); }
  return { status: res.status, start: range ? Number(range[1]) : 0, total, type: res.headers.get('content-type') || 'video/mp4', body: res.body };
}
let streamCache = null;
function vod() {
  if (!streamCache) streamCache = createVodCache({ dir: path.join(app.getPath('temp'), `relay-vod-${randomUUID().slice(0, 8)}`), open: openUpstream, log: (msg) => console.warn('[vod-cache]', msg) });
  return streamCache;
}
// The player closed or a live channel needs the connection: stop background downloads.
function releaseMedia(exceptUpstream) { if (streamCache) streamCache.release(exceptUpstream); }

// ---- offline downloads (desktop/downloads.cjs) -------------------------------------------------
let downloadManager = null, downloadListener = () => {};
function downloads() {
  if (!downloadManager) {
    downloadManager = createDownloadManager({
      storeFile: path.join(userData(), 'downloads.json'),
      defaultDir: path.join(downloadsDir(app), 'Relay TV'),
      open: async (item, start, signal) => {
        const creds = loadCredentials();
        if (!creds) throw Object.assign(new Error('Connect your playlist to download.'), { permanent: true });
        const upstream = await reachableUrl(creds, item.kind === 'episode' ? 'series' : 'movie', `${item.sid}.${item.ext}`);
        return openUpstream(upstream, start, signal);
      },
      onChange: (snapshot) => downloadListener(snapshot),
      log: (msg) => console.warn('[downloads]', msg),
    });
  }
  return downloadManager;
}
function onDownloadsChange(fn) { downloadListener = typeof fn === 'function' ? fn : () => {}; }
// A finished download of the requested title: played from disk, offline, without the connection.
function downloadedFile(kind, idWithExt) {
  const m = /^(\d+)/.exec(String(idWithExt)); if (!m || kind === 'live') return null;
  return downloads().completedFile(kind === 'series' ? 'episode' : 'movie', Number(m[1]));
}
async function fileResponse(file, request) {
  const stat = await fsp.stat(file);
  const size = stat.size, header = request.headers.get('range');
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header || '').trim());
  let start = 0, end = size - 1;
  if (m && (m[1] !== '' || m[2] !== '')) {
    if (m[1] === '') start = Math.max(0, size - Number(m[2])); else { start = Number(m[1]); if (m[2] !== '') end = Math.min(Number(m[2]), size - 1); }
    if (start >= size || end < start) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } });
  }
  const ext = path.extname(file).slice(1).toLowerCase();
  const headers = { 'content-type': ext === 'mkv' ? 'video/x-matroska' : ext === 'ts' ? 'video/mp2t' : 'video/mp4', 'accept-ranges': 'bytes', 'content-length': String(end - start + 1), 'cache-control': 'no-store' };
  if (m) headers['content-range'] = `bytes ${start}-${end}/${size}`;
  const { Readable } = require('node:stream');
  const body = request.method === 'HEAD' ? null : Readable.toWeb(fs.createReadStream(file, { start, end }));
  return new Response(body, { status: m ? 206 : 200, headers });
}
// The player closed: background downloads may use the connection again.
function playerClosed() { releaseMedia(); if (downloadManager) downloadManager.releaseConnection(); }
async function downloadsOp(op, payload) {
  const d = downloads();
  switch (op) {
    case 'list': return d.list();
    case 'add': { const r = d.add(payload || {}); return { added: r.added, id: r.item.id, list: d.list() }; }
    case 'pause': return d.pause(String(payload));
    case 'resume': return d.resume(String(payload));
    case 'remove': return d.remove(String(payload));
    case 'removeAll': return d.removeAll();
    case 'setFolder': return d.setFolder(payload);
    case 'usage': return d.usage();
    default: throw new Error(`relay:downloads: unknown op ${String(op)}`);
  }
}
async function shutdown() {
  if (downloadManager) { downloadManager.close(); downloadManager = null; }
  if (streamCache) { const c = streamCache; streamCache = null; await c.close(); }
}
function shutdownSync() {
  if (downloadManager) { downloadManager.close(); downloadManager = null; }
  if (streamCache) { const c = streamCache; streamCache = null; c.closeSync(); }
}
function probeInBackground(upstream) {
  if (media.cachedProbe(upstream)) return;
  trace('probe start');
  vod().localUrl(upstream, upstream, { background: true }).then((local) => media.probe(local, { key: upstream })).then((info) => trace('probe done', info && info.duration))
    .catch((err) => console.warn('[provider] media probe failed:', err.message));
}

async function proxyStream(request, kind, idWithExt) {
  if (!['GET', 'HEAD'].includes(request.method)) return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
  const creds = loadCredentials();
  if (!creds) return new Response('No playlist connected', { status: 409 });
  const upstream = await reachableUrl(creds, kind, idWithExt);
  if (!upstream) return new Response('Bad stream reference', { status: 400 });
  const options = streamOptions(request);
  trace('request', kind, idWithExt.replace(/^\d+/, '#'), request.method, request.headers.get('range') || '-', JSON.stringify(options));
  releaseMedia(kind === 'live' ? undefined : upstream); // one connection: the current title owns it
  const offline = downloadedFile(kind, idWithExt);
  if (!offline) downloads().yieldConnection(); // playback first; downloads wait until the player closes
  const engine = await engineResponse(request, kind, upstream, options, creds, offline);
  trace('engine decided', engine ? engine.headers.get('x-relay-engine') : 'none');
  if (engine) return engine;
  if (offline) { trace('playing downloaded file'); return fileResponse(offline, request); }
  if (kind !== 'live') {
    try {
      const answer = await vod().respond(upstream, upstream, request.headers.get('range'), { signal: request.signal });
      trace('cache answered', answer.status, answer.headers['content-range'] || answer.headers['content-length']);
      probeInBackground(upstream);
      const { Readable } = require('node:stream');
      const body = request.method === 'HEAD' || !answer.stream ? null : Readable.toWeb(answer.stream);
      if (!body && answer.stream) answer.stream.destroy();
      return new Response(body, { status: answer.status, headers: answer.headers });
    } catch (err) {
      if (request.signal && request.signal.aborted) return new Response(null, { status: 499 });
      console.warn('[provider] cached stream failed, passing through:', err.message);
    }
  }
  await waitForStreamSlot(creds, request.signal);
  const headers = { 'User-Agent': USER_AGENT };
  const range = request.headers.get('range');
  if (range) headers.Range = range;
  let res;
  try { res = await fetchUpstreamWithRetry(upstream, { method: request.method, headers, signal: request.signal }, creds); }
  catch (err) { console.warn('[provider] stream unreachable:', kind, err.message); return new Response('Could not reach the stream server.', { status: 502 }); }
  if (!res.ok) console.warn('[provider] stream refused by the provider:', kind, res.status, res.headers.get('content-type') || '');
  const out = new Headers();
  for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges']) { const v = res.headers.get(h); if (v) out.set(h, v); }
  if (!out.has('content-type')) out.set('content-type', 'video/mp2t');
  out.set('cache-control', 'no-store');
  let body = request.method === 'HEAD' ? null : res.body;
  // First full read of a VOD title: learn its tracks/duration from the bytes already flowing.
  if (body && kind !== 'live' && res.ok && !request.headers.get('range')?.match(/^bytes=[1-9]/) && !media.cachedProbe(upstream)) {
    const { Readable } = require('node:stream');
    const tee = media.teeProbe(Readable.fromWeb(body), upstream);
    tee.info.catch((err) => console.warn('[provider] media probe from stream failed:', err.message));
    body = Readable.toWeb(tee.stream);
  }
  return new Response(body, { status: res.status, headers: out });
}

function clearSeriesCache() { seriesGeneration++; seriesCache.clear(); vodCache.clear(); seriesSizes.clear(); }
function clearEpgCache() { epgCache = null; }
function cacheSizes() {
  return { metadata: [...seriesSizes.values()].reduce((sum, size) => sum + size, 0), guide: epgCache ? epgCache.size() : 0 };
}

// ---- player helpers: stream URL (Copy Stream URL), OpenSubtitles hash, allow-listed HTTP ----------
// The upstream URL carries the user's own credentials; the renderer only receives it on an explicit
// "Copy Stream URL" action.
async function streamUrlFor(kind, id, ext) {
  const creds = loadCredentials();
  if (!creds) throw new Error('No playlist is connected.');
  const upstream = await reachableUrl(creds, kind, `${Number(id)}${ext ? '.' + xtream.extension(ext) : ''}`);
  if (!upstream) throw new Error('Bad stream reference.');
  return upstream;
}
// The OpenSubtitles hash needs the first and last 64 KB of the file: two ranged reads.
async function subtitleHash(kind, id, ext) {
  const creds = loadCredentials();
  if (!creds) throw new Error('No playlist is connected.');
  if (kind === 'live') throw new Error('Live channels have no file hash.');
  const upstream = await streamUrlFor(kind, id, ext);
  const subtitles = require(sharedModulePath('subtitles.js'));
  // The two 64 KB reads come straight from the VOD cache: no extra provider connection while playing.
  const HASH_READ_LIMIT = 65536;
  const request = async (req) => {
    const headers = req.headers || {};
    const answer = await vod().respond(upstream, upstream, headers.Range || headers.range || null);
    const out = {};
    Object.entries(answer.headers).forEach(([k, v]) => { out[k.toLowerCase()] = v; });
    if (answer.status !== 206 || !answer.stream) { if (answer.stream) answer.stream.destroy(); return { status: answer.status, headers: out, data: new Uint8Array() }; }
    const chunks = []; let bytes = 0;
    for await (const chunk of answer.stream) {
      bytes += chunk.length;
      if (bytes > HASH_READ_LIMIT) { answer.stream.destroy(); throw new Error('The provider returned an invalid subtitle hash range.'); }
      chunks.push(chunk);
    }
    return { status: answer.status, headers: out, data: new Uint8Array(Buffer.concat(chunks, bytes)) };
  };
  const result = await subtitles.computeHash({ request, url: upstream });
  if (!result) throw new Error('The provider does not support ranged reads, so this title cannot be hashed. Search by name instead.');
  return result;
}
// Generic HTTP for the subtitle service only (the renderer has no network access of its own).
const NET_ALLOWED_HOSTS = [/^api\.subsource\.net$/i, /^api\.opensubtitles\.com$/i, /(^|\.)opensubtitles\.com$/i, /(^|\.)opensubtitles\.org$/i];
const NET_MAX_BODY = 8 * 1024 * 1024;
const NET_TIMEOUT_MS = 30_000;
async function netRequest(req) {
  let url;
  try { url = new URL(String(req && req.url)); } catch { throw new Error('Bad request URL.'); }
  const allowed = (target) => target.protocol === 'https:' && !target.username && !target.password && NET_ALLOWED_HOSTS.some((re) => re.test(target.hostname));
  if (!allowed(url)) throw new Error('This subtitle service URL is not allowed.');
  const method = String(req.method || 'GET').toUpperCase();
  if (!['GET', 'HEAD', 'POST'].includes(method)) throw new Error('This subtitle request method is not allowed.');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), NET_TIMEOUT_MS);
  try {
    let res;
    let outgoingHeaders = { ...(req.headers || {}) };
    // Check every redirect before forwarding API keys or bearer tokens.
    for (let hop = 0; hop <= 5; hop++) {
      res = await net.fetch(url.toString(), { method, headers: outgoingHeaders, body: method === 'POST' ? req.body : undefined, signal: controller.signal, redirect: 'manual', credentials: 'omit' });
      if (![301, 302, 303, 307, 308].includes(res.status)) break;
      const location = res.headers.get('location');
      if (res.body) await res.body.cancel();
      if (hop === 5 || !location) throw new Error('The subtitle service returned too many redirects.');
      const next = new URL(location, url);
      if (!allowed(next) || (method === 'POST' && next.origin !== url.origin)) throw new Error('The subtitle service redirected to an unsupported destination.');
      if (next.origin !== url.origin) outgoingHeaders = Object.fromEntries(Object.entries(outgoingHeaders).filter(([name]) => /^(accept|user-agent)$/i.test(name)));
      url = next;
    }
    const headers = {}; res.headers.forEach((v, k) => { headers[k.toLowerCase()] = v; });
    if (Number(headers['content-length']) > NET_MAX_BODY) { controller.abort(); throw new Error('The response is too large.'); }
    const chunks = []; let length = 0;
    if (res.body) {
      const reader = res.body.getReader();
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          length += value.byteLength;
          if (length > NET_MAX_BODY) { controller.abort(); throw new Error('The response is too large.'); }
          chunks.push(Buffer.from(value));
        }
      } finally { reader.releaseLock(); }
    }
    const bytes = Buffer.concat(chunks, length);
    let data = req.responseType === 'arraybuffer' ? new Uint8Array(bytes) : bytes.toString('utf8');
    if (req.responseType === 'json') { try { data = data ? JSON.parse(data) : null; } catch { /* Return the provider text for its error message. */ } }
    return { status: res.status, headers, data };
  } finally { clearTimeout(timer); }
}
function sharedModulePath(name) {
  for (const dir of [path.join(__dirname, 'www'), path.join(__dirname, '..', 'www', 'desktop')]) {
    const file = path.join(dir, 'shell', name);
    if (fs.existsSync(file)) return file;
  }
  throw new Error(`Relay TV: shared module ${name} not found. Run \`npm run build:www\` in relay-tv-apps first.`);
}

// TV setup (desktop/pair.cjs): the connected playlist's login, sent once to a TV on the local network.
// ---- saved playlists: switching between imported playlists ------------------------------------
function savedAccounts() {
  const active = loadCredentials();
  return vault().list(active ? vault().keyOf(active) : '');
}
async function switchAccount(key) {
  const creds = vault().get(key);
  if (!creds) throw new Error('This playlist is no longer saved on this computer. Add it again.');
  if (mediaSource.isKind(creds.kind)) return connect(mediaSource.connectionOf(creds, creds.name));
  if (creds.kind === 'm3u') {
    if (creds.source) return connect({ type: 'm3u', url: creds.source, name: creds.name });
    if (!creds.content) throw new Error('This playlist file is no longer available. Add the file again.');
    return connect({ type: 'file', content: creds.content, fileName: creds.name, name: creds.name });
  }
  return connect({ host: creds.host, user: creds.user, pass: creds.pass, name: creds.name });
}
function removeSavedAccount(key) {
  const active = loadCredentials();
  if (active && vault().keyOf(active) === String(key)) throw new Error('This is the playlist you are using. Switch to another playlist first.');
  vault().remove(key);
  return savedAccounts();
}
function pairConnection() {
  const creds = loadCredentials();
  if (!creds) return null;
  if (mediaSource.isKind(creds.kind)) return mediaSource.connectionOf(creds, creds.name || 'My Playlist');
  // An M3U link travels as a link; a playlist imported from a file cannot be sent.
  if (m3u.isM3uCreds(creds)) return creds.source ? { name: creds.name || 'My Playlist', url: creds.source, user: '', pass: '', type: 'm3u' } : null;
  return { name: creds.name || 'My Playlist', url: creds.host, user: creds.user, pass: creds.pass };
}
module.exports = { windowCatalog, proxyArt, explain, plexStart: () => mediaServers.plexStart(), plexPoll: (id) => mediaServers.plexPoll(id), savedAccounts, switchAccount, removeSavedAccount, pairConnection, credentialState: () => credentialState, lockedPlaylist, releaseMedia, playerClosed, downloadsOp, onDownloadsChange, downloadedFile, shutdown, shutdownSync, getSeries, getVod, accountInfo, getEpg, mediaInfo, proxySubtitles, clearSeriesCache, clearEpgCache, cacheSizes, connect, cancelConnect, refresh, status, forget, getCatalog, proxyStream, streamUrlFor, subtitleHash, netRequest, normalizeConnection: xtream.normalizeConnection, USER_AGENT };
