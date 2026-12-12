'use strict';
// Custom XMLTV guide sources on desktop (Settings ▸ TV Guide): downloaded and parsed in the main process
// — no CORS limits, and a 70 MB guide never enters the renderer — keeping only programmes for channels of
// the connected playlist (matched by guide id, else by name; shell/xmltv.js).
const { net } = require('electron');
const dns = require('node:dns').promises;
const fs = require('node:fs');
const { isIP } = require('node:net');
const path = require('node:path');
const provider = require('./provider.cjs');

// SSRF guard: user-supplied guide URLs are fetched by the main process, so a
// malicious playlist/guide server (or DNS rebinding) must not reach private
// hosts, loopback, link-local, or cloud metadata endpoints.
function ipv4Private(parts) {
  const [a, b] = parts;
  return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || a === 0;
}
function literalPrivate(host) {
  const v = isIP(host);
  if (v === 4) return ipv4Private(host.split('.').map(Number));
  if (v === 6) {
    const h = host.toLowerCase();
    return h === '::1' || h === '::' || h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80') || h.startsWith('ff02') || h.includes('169.254.');
  }
  const h = host.toLowerCase();
  return h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal');
}
async function assertPublicHost(hostname) {
  if (literalPrivate(hostname)) throw new Error('Guide URLs must not point to private or local addresses.');
  let records = [];
  try {
    records = await dns.lookup(hostname, { all: true });
  } catch {
    throw new Error('The guide host could not be resolved.');
  }
  if (records.some((r) => literalPrivate(r.address))) throw new Error('Guide URLs must not resolve to private or local addresses.');
}

const MAX_BYTES = 400 * 1024 * 1024;
const TIMEOUT_MS = 180_000;
const PAST_S = 6 * 3600, AHEAD_S = 48 * 3600;
const PER_CHANNEL = 200;

function lib() {
  for (const dir of [path.join(__dirname, 'www'), path.join(__dirname, '..', 'www', 'desktop')]) {
    const file = path.join(dir, 'shell', 'xmltv.js');
    if (fs.existsSync(file)) return require(file);
  }
  throw new Error('Relay TV: shell/xmltv.js not found. Run `npm run build:www` in relay-tv-apps first.');
}
// Counts bytes and stops a download that grows past MAX_BYTES.
function capped(stream) {
  let total = 0;
  return stream.pipeThrough(new TransformStream({
    transform(chunk, ctl) {
      total += chunk.byteLength;
      if (total > MAX_BYTES) ctl.error(new Error('The guide file is larger than 400 MB.'));
      else ctl.enqueue(chunk);
    },
  }));
}

async function load(url) {
  let target;
  try { target = new URL(String(url)); } catch { throw new Error('That is not a valid guide URL.'); }
  if (target.protocol !== 'https:' && target.protocol !== 'http:') throw new Error('Guide URLs must start with http:// or https://.');
  await assertPublicHost(target.hostname);
  const catalog = await provider.getCatalog();
  if (!catalog) throw new Error('Connect a playlist first: guide sources fill in its channels.');
  const X = lib();
  const channels = catalog.liveStreams.filter((s) => !String(s.name || '').includes('✦●✦')).map((s) => ({ sid: s.id, name: s.name, epg: s.epg }));
  const epgIds = new Set(channels.filter((c) => c.epg).map((c) => String(c.epg).toLowerCase()));
  const nameKeys = new Set(channels.map((c) => X.nameKey(c.name)).filter(Boolean));
  const wanted = (id, ch) => epgIds.has(String(id).toLowerCase()) || !!(ch && ch.names.some((n) => nameKeys.has(X.nameKey(n))));
  const res = await net.fetch(target.toString(), { headers: { 'User-Agent': 'RelayTV/2.0' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok || !res.body) throw new Error(`The guide server answered ${res.status}.`);
  try {
    if (res.url) {
      const finalUrl = new URL(res.url);
      if (finalUrl.hostname !== target.hostname) await assertPublicHost(finalUrl.hostname);
    }
  } catch (err) {
    if (err && /private or local|resolved/.test(err.message)) throw err;
  }
  const now = Math.floor(Date.now() / 1000);
  const result = await X.loadFromStream(capped(res.body), { wanted, from: now - PAST_S, to: now + AHEAD_S, maxProgrammesPerChannel: PER_CHANNEL });
  const map = X.matchChannels(channels, result.channels);
  const listings = {};
  let programmes = 0;
  for (const sid of Object.keys(map)) {
    const list = result.listings[map[sid]];
    if (list && list.length) { listings[sid] = list; programmes += list.length; }
  }
  return { listings, stats: { channels: Object.keys(result.channels).length, matched: Object.keys(listings).length, programmes } };
}

module.exports = { load, __private: { literalPrivate, ipv4Private } };
