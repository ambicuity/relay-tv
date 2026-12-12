'use strict';
// Trakt client (shell/trakt.js) against a fake API: device-code sign-in (pending, slow-down, expiry,
// denial, cancel), token refresh (before expiry, shared between concurrent calls, on 401, invalid_grant),
// scrobble bodies and throttling, resume points, history and sign-out.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadUmd } = require('./load-umd.cjs');

const T = loadUmd('trakt.js', { Promise, Date, JSON });
const plain = (x) => JSON.parse(JSON.stringify(x));
const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.UTC(2026, 9, 22, 12);
const TOKENS = { access_token: 'acc-1', refresh_token: 'ref-1', expires_at: T0 + 6 * DAY, username: 'sam' };

/**
 * A fake Trakt: `routes` maps 'METHOD /path' to a response or a function (req, body, n) -> response;
 * an array is consumed one entry per call (the last one repeats).
 */
function harness({ routes = {}, saved = null, clock = T0 } = {}) {
  const calls = [], saves = [], sleeps = [];
  const counts = {};
  let time = clock;
  const request = async (req) => {
    const path = req.url.replace('https://api.trakt.tv', '');
    const key = `${req.method} ${path}`;
    const body = req.body ? JSON.parse(req.body) : undefined;
    calls.push({ key, headers: { ...req.headers }, body });
    counts[key] = (counts[key] || 0) + 1;
    let r = routes[key];
    if (r === undefined) return { status: 404, data: '' };
    if (Array.isArray(r)) r = r[Math.min(counts[key] - 1, r.length - 1)];
    if (typeof r === 'function') r = await r(req, body, counts[key]);
    if (r instanceof Error) throw r;
    return r;
  };
  let stored = saved;
  const store = { load: async () => stored, save: async (t) => { stored = t; saves.push(t === null ? null : plain(t)); } };
  const trakt = T.createTrakt({
    request, clientId: 'cid', store,
    now: () => time,
    sleep: async (ms) => { sleeps.push(ms); time += ms; },
  });
  return { trakt, calls, saves, sleeps, store, get stored() { return stored; }, advance: (ms) => { time += ms; }, keys: () => calls.map((c) => c.key) };
}
const DEVICE = { status: 200, data: { device_code: 'dev-1', user_code: 'ABCD1234', verification_url: 'https://auth.trakt.tv/activate', expires_in: 600, interval: 6 } };
const GRANT = { status: 200, data: { access_token: 'acc-new', refresh_token: 'ref-new', expires_in: 604800, created_at: T0 / 1000, token_type: 'bearer', scope: 'public' } };
const SETTINGS = { status: 200, data: { user: { username: 'sam', name: 'Sam' } } };

test('configured() reflects the client id', () => {
  assert.equal(harness().trakt.configured(), true);
  assert.equal(T.createTrakt({ request: async () => ({}), clientId: ' ', store: {} }).configured(), false);
});

test('device flow: pending twice then authorised; tokens saved and username fetched', async () => {
  const h = harness({ routes: {
    'POST /oauth/device/code': DEVICE,
    'POST /oauth/device/token': [{ status: 400, data: '' }, { status: 400, data: '' }, GRANT],
    'GET /users/settings': SETTINGS,
  } });
  assert.deepEqual(plain(await h.trakt.status()), { signedIn: false, username: '', expiresAt: 0 });
  const begin = await h.trakt.beginSignIn();
  assert.deepEqual(plain(begin), { userCode: 'ABCD1234', verificationUrl: 'https://auth.trakt.tv/activate', expiresAt: T0 + 600000, interval: 6 });
  const ticks = [];
  const result = await h.trakt.waitForSignIn({ onTick: (t) => ticks.push(t) });
  assert.deepEqual(plain(result), { ok: true, username: 'sam' });
  assert.deepEqual(h.sleeps, [6000, 6000, 6000]);
  assert.equal(ticks.length, 3);
  assert.deepEqual(h.calls[0].body, { client_id: 'cid' });
  assert.deepEqual(h.calls[1].body, { code: 'dev-1', client_id: 'cid' });
  assert.ok(!('client_secret' in h.calls[1].body));
  const last = h.saves[h.saves.length - 1];
  assert.equal(last.access_token, 'acc-new');
  assert.equal(last.refresh_token, 'ref-new');
  assert.equal(last.username, 'sam');
  assert.equal(last.expires_at, T0 + 18000 + 604800000);
  const st = plain(await h.trakt.status());
  assert.deepEqual(st, { signedIn: true, username: 'sam', expiresAt: last.expires_at });
  assert.equal(h.keys().filter((k) => k === 'GET /users/settings').length, 1, 'username fetched once');
  assert.equal(h.calls.find((c) => c.key === 'GET /users/settings').headers.Authorization, 'Bearer acc-new');
});

test('device flow: 429 slows polling down by 5 s', async () => {
  const h = harness({ routes: {
    'POST /oauth/device/code': DEVICE,
    'POST /oauth/device/token': [{ status: 429, data: '' }, { status: 400, data: '' }, GRANT],
    'GET /users/settings': SETTINGS,
  } });
  await h.trakt.beginSignIn();
  const r = await h.trakt.waitForSignIn();
  assert.equal(r.ok, true);
  assert.deepEqual(h.sleeps, [6000, 11000, 11000]);
});

test('device flow: 410 expired and 418 denied', async () => {
  for (const [status, reason] of [[410, 'expired'], [418, 'denied'], [404, 'invalid'], [409, 'invalid']]) {
    const h = harness({ routes: { 'POST /oauth/device/code': DEVICE, 'POST /oauth/device/token': [{ status: 400 }, { status }] } });
    await h.trakt.beginSignIn();
    const r = plain(await h.trakt.waitForSignIn());
    assert.equal(r.ok, false);
    assert.equal(r.reason, reason);
    assert.ok(r.message.length > 5);
    assert.deepEqual(h.saves, []);
  }
});

test('device flow: expires locally once expires_in passes', async () => {
  const h = harness({ routes: { 'POST /oauth/device/code': { status: 200, data: { ...DEVICE.data, expires_in: 12 } }, 'POST /oauth/device/token': { status: 400 } } });
  await h.trakt.beginSignIn();
  assert.equal((await h.trakt.waitForSignIn()).reason, 'expired');
  assert.equal(h.keys().filter((k) => k === 'POST /oauth/device/token').length, 2);
});

test('device flow: network failures give up after three in a row', async () => {
  const h = harness({ routes: { 'POST /oauth/device/code': DEVICE, 'POST /oauth/device/token': new Error('offline') } });
  await h.trakt.beginSignIn();
  const r = await h.trakt.waitForSignIn();
  assert.equal(r.reason, 'network');
  assert.equal(h.keys().filter((k) => k === 'POST /oauth/device/token').length, 3);
});

test('device flow: cancelSignIn stops polling', async () => {
  let release;
  const h = harness();
  // A sleep that never finishes on its own: only cancel can end the wait.
  const calls = [];
  const blocking = T.createTrakt({
    clientId: 'cid', store: h.store, now: () => T0,
    request: async (req) => { calls.push(req.url); return req.url.endsWith('/device/code') ? DEVICE : { status: 400 }; },
    sleep: () => new Promise((r) => { release = r; }),
  });
  await blocking.beginSignIn();
  const waiting = blocking.waitForSignIn();
  await new Promise((r) => setImmediate(r));
  blocking.cancelSignIn();
  const r = plain(await waiting);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'cancelled');
  assert.equal(calls.filter((u) => u.endsWith('/device/token')).length, 0);
  release();
  assert.equal((await blocking.waitForSignIn()).reason, 'invalid', 'session is gone after cancel');
});

test('status() with saved tokens fetches the username lazily when missing, and never throws', async () => {
  const h = harness({ saved: { ...TOKENS, username: '' }, routes: { 'GET /users/settings': SETTINGS } });
  assert.deepEqual(plain(await h.trakt.status()), { signedIn: true, username: 'sam', expiresAt: TOKENS.expires_at });
  await h.trakt.status();
  assert.equal(h.keys().length, 1);
  const broken = harness({ saved: { ...TOKENS, username: '' }, routes: { 'GET /users/settings': new Error('offline') } });
  assert.deepEqual(plain(await broken.trakt.status()), { signedIn: true, username: '', expiresAt: TOKENS.expires_at });
});

test('refreshes before expiry once for concurrent calls and saves both new tokens', async () => {
  let resolveRefresh;
  const h = harness({ saved: { ...TOKENS, expires_at: T0 + 2 * 60 * 60 * 1000 }, routes: {
    'POST /oauth/token': () => new Promise((r) => { resolveRefresh = () => r(GRANT); }),
    'GET /sync/playback/movies': { status: 200, data: [] },
    'GET /sync/playback/episodes': { status: 200, data: [] },
    'POST /scrobble/start': { status: 201, data: {} },
  } });
  const a = h.trakt.playbackProgress();
  const b = h.trakt.scrobble('start', { kind: 'movie', tmdbId: 1 }, 1);
  while (!resolveRefresh) await new Promise((r) => setImmediate(r));
  resolveRefresh();
  await Promise.all([a, b]);
  const refreshes = h.calls.filter((c) => c.key === 'POST /oauth/token');
  assert.equal(refreshes.length, 1);
  assert.deepEqual(refreshes[0].body, { refresh_token: 'ref-1', client_id: 'cid', grant_type: 'refresh_token' });
  for (const c of h.calls.filter((c) => c.key !== 'POST /oauth/token')) assert.equal(c.headers.Authorization, 'Bearer acc-new');
  assert.equal(h.saves.length, 1);
  assert.equal(h.saves[0].access_token, 'acc-new');
  assert.equal(h.saves[0].refresh_token, 'ref-new');
  assert.equal(h.saves[0].username, 'sam', 'username kept across refresh');
});

test('401 refreshes once and retries once', async () => {
  const h = harness({ saved: TOKENS, routes: {
    'POST /oauth/token': GRANT,
    'POST /scrobble/pause': (req) => (req.headers.Authorization === 'Bearer acc-1' ? { status: 401, data: '' } : { status: 201, data: {} }),
  } });
  const r = await h.trakt.scrobble('pause', { kind: 'movie', tmdbId: 5 }, 40);
  assert.deepEqual(plain(r), { ok: true, action: 'pause' });
  assert.deepEqual(h.keys(), ['POST /scrobble/pause', 'POST /oauth/token', 'POST /scrobble/pause']);
});

test('a second 401 after refresh surfaces an error without looping', async () => {
  const h = harness({ saved: TOKENS, routes: { 'POST /oauth/token': GRANT, 'POST /sync/history': { status: 401 } } });
  await assert.rejects(h.trakt.markWatched({ kind: 'movie', tmdbId: 5 }, T0), /Trakt refused/);
  assert.equal(h.keys().length, 3);
});

test('invalid_grant on refresh signs out and clears the store', async () => {
  const h = harness({ saved: { ...TOKENS, expires_at: T0 + 1000 }, routes: { 'POST /oauth/token': { status: 400, data: { error: 'invalid_grant', error_description: 'ref-1 is bad' } } } });
  const r = await h.trakt.scrobble('start', { kind: 'movie', tmdbId: 1 }, 0);
  assert.deepEqual(plain(r), { skipped: 'signed-out' });
  assert.deepEqual(h.saves, [null]);
  assert.equal(h.stored, null);
  assert.deepEqual(plain(await h.trakt.status()), { signedIn: false, username: '', expiresAt: 0 });
  assert.deepEqual(plain(await h.trakt.playbackProgress()), []);
});

test('errors never include tokens', async () => {
  const h = harness({ saved: TOKENS, routes: { 'GET /sync/playback/movies': { status: 500, data: 'acc-1 ref-1' }, 'GET /sync/playback/episodes': { status: 200, data: [] } } });
  const err = await h.trakt.playbackProgress().catch((e) => e);
  assert.match(err.message, /trouble/);
  assert.ok(!/acc-1|ref-1/.test(err.message));
});

test('scrobble bodies: movie ids, episode with show ids, title/year fallback, clamped progress', async () => {
  const h = harness({ saved: TOKENS, routes: { 'POST /scrobble/start': { status: 201, data: {} }, 'POST /scrobble/stop': { status: 201, data: {} } } });
  await h.trakt.scrobble('start', { kind: 'movie', tmdbId: '603', imdbId: 'tt0133093', title: 'The Matrix', year: 1999 }, 12.5);
  await h.trakt.scrobble('start', { kind: 'episode', tmdbId: 1399, title: 'Game of Thrones', season: 1, episode: 2 }, 150);
  await h.trakt.scrobble('start', { kind: 'movie', title: 'Obscure', year: '1987' }, -3);
  await h.trakt.scrobble('stop', { kind: 'episode', title: 'Local Show', season: '2', episode: '3' }, 95);
  assert.deepEqual(h.calls.map((c) => c.body), [
    { movie: { ids: { tmdb: 603, imdb: 'tt0133093' } }, progress: 12.5 },
    { show: { ids: { tmdb: 1399 } }, episode: { season: 1, number: 2 }, progress: 100 },
    { movie: { title: 'Obscure', year: 1987 }, progress: 0 },
    { show: { title: 'Local Show' }, episode: { season: 2, number: 3 }, progress: 95 },
  ]);
  await assert.rejects(h.trakt.scrobble('rewind', { kind: 'movie', tmdbId: 1 }, 0), /Unknown/);
  await assert.rejects(h.trakt.scrobble('start', { kind: 'episode', tmdbId: 1 }, 0), /season/);
});

test('scrobble is skipped when signed out', async () => {
  const h = harness();
  assert.deepEqual(plain(await h.trakt.scrobble('start', { kind: 'movie', tmdbId: 1 }, 5)), { skipped: 'signed-out' });
  assert.deepEqual(h.calls, []);
});

test('repeated pause for the same item within 30 s is throttled', async () => {
  const h = harness({ saved: TOKENS, routes: { 'POST /scrobble/pause': { status: 201, data: {} }, 'POST /scrobble/start': { status: 201, data: {} } } });
  const item = { kind: 'movie', tmdbId: 7 };
  await h.trakt.scrobble('pause', item, 10);
  h.advance(10000);
  assert.deepEqual(plain(await h.trakt.scrobble('pause', item, 11)), { skipped: 'throttled' });
  await h.trakt.scrobble('pause', { kind: 'movie', tmdbId: 8 }, 11); // another item goes through
  await h.trakt.scrobble('pause', item, 12);
  h.advance(31000);
  await h.trakt.scrobble('pause', item, 13);
  await h.trakt.scrobble('start', item, 13);
  await h.trakt.scrobble('pause', item, 14); // a start in between resets the throttle
  assert.deepEqual(h.keys().filter((k) => k === 'POST /scrobble/pause').length, 5);
});

test('409 on stop counts as success; on start it is an error', async () => {
  const h = harness({ saved: TOKENS, routes: { 'POST /scrobble/stop': { status: 409, data: {} }, 'POST /scrobble/start': { status: 409, data: {} } } });
  assert.deepEqual(plain(await h.trakt.scrobble('stop', { kind: 'movie', tmdbId: 1 }, 99)), { ok: true, action: 'stop', alreadyScrobbled: true });
  await assert.rejects(h.trakt.scrobble('start', { kind: 'movie', tmdbId: 1 }, 1), /409/);
});

test('playbackProgress normalises movies and episodes, newest first', async () => {
  const h = harness({ saved: TOKENS, routes: {
    'GET /sync/playback/movies': { status: 200, data: JSON.stringify([
      { progress: 10.5, paused_at: '2026-10-01T10:00:00.000Z', id: 1, type: 'movie', movie: { title: 'Old', year: 2001, ids: { trakt: 11, tmdb: 111, imdb: 'tt1' } } },
      { progress: 80, paused_at: '2026-10-20T10:00:00.000Z', id: 2, type: 'movie', movie: { title: 'New', year: 2024, ids: { trakt: 22, tmdb: 222 } } },
    ]) },
    'GET /sync/playback/episodes': { status: 200, data: [
      { progress: 33, paused_at: '2026-10-10T10:00:00.000Z', id: 3, type: 'episode', episode: { season: 2, number: 4, title: 'Ep', ids: { trakt: 99 } }, show: { title: 'Show', year: 2019, ids: { trakt: 33, tmdb: 333, imdb: 'tt3' } } },
      { junk: true },
    ] },
  } });
  const rows = plain(await h.trakt.playbackProgress());
  assert.deepEqual(rows, [
    { kind: 'movie', progress: 80, pausedAt: Date.parse('2026-10-20T10:00:00.000Z'), title: 'New', year: 2024, ids: { tmdb: 222, imdb: null, trakt: 22 } },
    { kind: 'episode', progress: 33, pausedAt: Date.parse('2026-10-10T10:00:00.000Z'), title: 'Show', year: 2019, season: 2, episode: 4, episodeTitle: 'Ep', ids: { tmdb: 333, imdb: 'tt3', trakt: 33 } },
    { kind: 'movie', progress: 10.5, pausedAt: Date.parse('2026-10-01T10:00:00.000Z'), title: 'Old', year: 2001, ids: { tmdb: 111, imdb: 'tt1', trakt: 11 } },
  ]);
});

test('markWatched sends history bodies for movies and episodes', async () => {
  const h = harness({ saved: TOKENS, routes: { 'POST /sync/history': { status: 201, data: { added: { movies: 1, episodes: 0 } } } } });
  const r = await h.trakt.markWatched({ kind: 'movie', tmdbId: 603 }, Date.UTC(2026, 0, 2));
  assert.deepEqual(plain(r), { ok: true, added: { movies: 1, episodes: 0 } });
  await h.trakt.markWatched({ kind: 'episode', tmdbId: 1399, imdbId: 'tt0944947', season: 3, episode: 9 }, '2026-02-03T04:05:06.000Z');
  await h.trakt.markWatched({ kind: 'movie', title: 'Named', year: 2000 });
  assert.deepEqual(h.calls.map((c) => c.body), [
    { movies: [{ ids: { tmdb: 603 }, watched_at: '2026-01-02T00:00:00.000Z' }] },
    { shows: [{ ids: { tmdb: 1399, imdb: 'tt0944947' }, seasons: [{ number: 3, episodes: [{ number: 9, watched_at: '2026-02-03T04:05:06.000Z' }] }] }] },
    { movies: [{ title: 'Named', year: 2000, watched_at: new Date(T0).toISOString() }] },
  ]);
});

test('every call sends the API key and version; Bearer only on authenticated calls', async () => {
  const h = harness({ routes: {
    'POST /oauth/device/code': DEVICE, 'POST /oauth/device/token': GRANT, 'GET /users/settings': SETTINGS,
    'POST /scrobble/start': { status: 201, data: {} }, 'POST /oauth/revoke': { status: 200, data: {} },
  } });
  await h.trakt.beginSignIn();
  await h.trakt.waitForSignIn();
  await h.trakt.scrobble('start', { kind: 'movie', tmdbId: 1 }, 1);
  await h.trakt.signOut();
  assert.ok(h.calls.length >= 5);
  for (const c of h.calls) {
    assert.equal(c.headers['Content-Type'], 'application/json');
    assert.equal(c.headers['trakt-api-version'], '2');
    assert.equal(c.headers['trakt-api-key'], 'cid');
    const authed = c.key === 'GET /users/settings' || c.key.startsWith('POST /scrobble');
    assert.equal('Authorization' in c.headers, authed, c.key);
    if (authed) assert.equal(c.headers.Authorization, 'Bearer acc-new');
  }
});

test('signOut clears tokens and revokes best-effort', async () => {
  const h = harness({ saved: TOKENS, routes: { 'POST /oauth/revoke': new Error('offline') } });
  assert.deepEqual(plain(await h.trakt.signOut()), { signedIn: false });
  assert.deepEqual(h.saves, [null]);
  assert.deepEqual(h.calls[0].body, { token: 'acc-1', client_id: 'cid' });
  assert.deepEqual(plain(await h.trakt.status()), { signedIn: false, username: '', expiresAt: 0 });
  assert.deepEqual(plain(await h.trakt.scrobble('start', { kind: 'movie', tmdbId: 1 }, 1)), { skipped: 'signed-out' });
});
