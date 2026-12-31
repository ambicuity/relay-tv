// Plain M3U playlists (a file chosen on this computer, or an M3U link that is not an Xtream
// get.php account link) for the desktop provider. The shared parser (shell/m3u.js, staged into
// desktop/www) turns the text into the same catalog shape the Xtream import produces; channels
// keep their own stream URLs, which the stream proxy plays instead of building Xtream paths.
'use strict';
const path = require('node:path');
const fs = require('node:fs');
const { createHash } = require('node:crypto');

const MAX_BYTES = 40 * 1024 * 1024;
const KIND = 'm3u';

function sharedParserPath() {
  for (const dir of [path.join(__dirname, 'www'), path.join(__dirname, '..', 'www', 'desktop')]) {
    const file = path.join(dir, 'shell', 'm3u.js');
    if (fs.existsSync(file)) return file;
  }
  throw new Error('Relay TV: shared M3U parser not found. Run `npm run build:www` in relay-tv-apps first.');
}
let parser = null;
function shared() { parser = parser || require(sharedParserPath()); return parser; }
function parse(text, name) { return shared().parseM3u(text, name); }
function isVideoFile(url) { return shared().isVideoFile(url); }

function httpUrl(value) {
  let u;
  try { u = new URL(String(value || '').trim()); } catch { return null; }
  return (u.protocol === 'http:' || u.protocol === 'https:') && u.hostname ? u : null;
}
/** True for imports the M3U path handles: files, and M3U links without Xtream credentials. */
function isPlainM3u(input) {
  if (!input) return false;
  if (input.type === 'file') return true;
  if (input.type !== KIND) return false;
  const u = httpUrl(input.url);
  if (!u) return false;
  return !(/\/get\.php$/i.test(u.pathname) && u.searchParams.get('username') && u.searchParams.get('password')) && !(input.user && input.pass);
}
function isM3uCreds(creds) { return !!creds && creds.kind === KIND; }

/** Validated, size-limited playlist text from a file payload or a link. */
async function readSource(input, fetchText) {
  if (input.type === 'file') {
    const text = typeof input.content === 'string' ? input.content : '';
    if (!text) throw new Error('Choose an M3U playlist file.');
    if (Buffer.byteLength(text) > MAX_BYTES) throw new Error('That playlist file is too large to import.');
    return { text, source: '' };
  }
  const u = httpUrl(input.url);
  if (!u) throw new Error('The M3U link is not a valid HTTP or HTTPS URL.');
  if (u.username || u.password) throw new Error('Remove the user name and password from the link.');
  const text = await fetchText(u.href, MAX_BYTES);
  return { text, source: u.href };
}

/** { creds, catalog } for an M3U import. The library id is stable per link (or per file name). */
async function load(input, fetchText) {
  const { text, source } = await readSource(input, fetchText);
  const name = String(input.name || '').trim().slice(0, 80) || (input.fileName ? String(input.fileName).replace(/\.(m3u8?|txt)$/i, '').slice(0, 80) : 'M3U Playlist');
  const catalog = parse(text, name);
  const id = createHash('sha256').update(source || 'file:' + String(input.fileName || name)).digest('hex').slice(0, 16);
  const host = 'm3u:' + id;
  catalog.playlist = { name, host };
  catalog.account = { status: 'Active', expires: null, maxConnections: 0, formats: ['ts'], kind: KIND };
  return { creds: { kind: KIND, host, user: '', pass: '', source, name }, catalog };
}

/** The channel's own stream URL (live only — M3U playlists here carry channels). */
function upstreamUrl(catalog, kind, idWithExt) {
  const m = /^(\d+)(?:\.[a-z0-9]+)?$/i.exec(String(idWithExt || ''));
  if (!m || kind !== 'live' || !catalog || !Array.isArray(catalog.liveStreams)) return null;
  const stream = catalog.liveStreams.find((s) => s.id === Number(m[1]));
  const u = stream && httpUrl(stream.url);
  return u ? u.href : null;
}
/** The account summary the Settings ▸ Playlists page shows for an M3U playlist. */
function accountSummary(catalog) {
  return { status: 'Active', typeLabel: 'M3U', message: 'M3U playlist · ' + ((catalog && catalog.counts && catalog.counts.live) || 0) + ' channels', trial: false, expires: null, created: null, activeConnections: 0, maxConnections: 0, formats: [], server: 'M3U playlist', timezone: '' };
}

module.exports = { isPlainM3u, isM3uCreds, load, upstreamUrl, isVideoFile, accountSummary, readSource, MAX_BYTES, KIND };
