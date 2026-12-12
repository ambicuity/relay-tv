'use strict';
// app://relay/logo?u=<url>: provider channel logos served from the app's own origin. Logo hosts send
// no CORS headers, so the renderer could draw a remote logo but never read its pixels; through this
// route it can measure a logo's brightness and pick a badge colour that keeps it visible.
const { net } = require('electron');

const MAX_BYTES = 512 * 1024;
const TIMEOUT_MS = 10_000;
const CACHE_ENTRIES = 600;
const USER_AGENT = 'RelayTV/2.0';

const cache = new Map(); // url -> { type, body } (insertion order = least recently used first)
const pending = new Map(); // url -> Promise<{ type, body } | null>

function remember(url, entry) {
  cache.delete(url);
  cache.set(url, entry);
  while (cache.size > CACHE_ENTRIES) cache.delete(cache.keys().next().value);
}

async function download(url) {
  const res = await net.fetch(url, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  const type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!res.ok || !type.startsWith('image/')) return null;
  const declared = Number(res.headers.get('content-length'));
  if (declared > MAX_BYTES) return null;
  const body = Buffer.from(await res.arrayBuffer());
  return body.length > MAX_BYTES ? null : { type, body };
}

function logo(url) {
  if (cache.has(url)) { const hit = cache.get(url); remember(url, hit); return Promise.resolve(hit); }
  if (!pending.has(url)) {
    const run = download(url).catch(() => null).then((entry) => { pending.delete(url); if (entry) remember(url, entry); return entry; });
    pending.set(url, run);
  }
  return pending.get(url);
}

async function proxyLogo(request) {
  let target;
  try { target = new URL(new URL(request.url).searchParams.get('u') || ''); } catch { return new Response('Bad logo URL', { status: 400 }); }
  if (target.protocol !== 'https:' && target.protocol !== 'http:') return new Response('Bad logo URL', { status: 400 });
  const entry = await logo(target.href);
  if (!entry) return new Response('Logo unavailable', { status: 404 });
  return new Response(entry.body, { status: 200, headers: { 'content-type': entry.type, 'cache-control': 'max-age=86400' } });
}

module.exports = { proxyLogo };
