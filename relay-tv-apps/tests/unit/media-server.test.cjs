'use strict';
// Plex, Jellyfin and Emby clients (shell/media-*.js) against stand-in servers that demand the token the
// way the real ones do. A real Jellyfin is checked by scripts/media-verify.mjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { loadMediaServer } = require('./load-umd.cjs');

const { server: S, jellyfin: Jellyfin } = loadMediaServer();
const plain = (v) => JSON.parse(JSON.stringify(v));

let fixtures, servers, server, origin;
test.before(async () => {
  fixtures = await import('../fixtures/media-servers.mjs');
  server = http.createServer(async (req, res) => {
    const clip = (_, out) => { out.writeHead(206, { 'content-type': 'video/mp4' }); out.end('film'); };
    if (await servers.handle(req, res, origin, clip) === false) { res.writeHead(404); res.end('{}'); }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());
test.beforeEach(() => { servers = fixtures.createMediaServers(); });
const client = (account = '/test-plex-account') => S.createClient({ send: S.fetchSend(fetch), plexAccount: origin + account });
const login = (type, more) => ({ type, name: 'Home', url: `${origin}/test-${type}`, user: 'test-user', pass: 'test-pass', ...more });
async function plexLogin(c) { servers.state.approved = true; const start = await c.plexStart(); const { servers: list } = await c.plexPoll(start.id); return c.signIn({ type: 'plex', pin: start.id, server: list[0].id }); }
const signIn = (c, kind) => (kind === 'plex' ? plexLogin(c) : c.signIn(login(kind)));

for (const kind of ['jellyfin', 'emby', 'plex']) {
  test(`${kind}: imports every page, opens titles and builds addresses the server accepts`, async () => {
    const c = client(), creds = await signIn(c, kind), catalog = await c.importCatalog(creds, 'Home');
    assert.deepEqual(plain(catalog.counts), { live: 0, movies: 451, series: 1 });
    assert.deepEqual(plain(catalog.vodCategories.map((x) => x.name)), ['Movies']);
    const film = catalog.movies.find((m) => m.name === 'Harbor Lights (2021)');
    assert.equal(film.ext, 'mp4');
    assert.equal(new Set(catalog.movies.map((m) => m.id)).size, 451);
    assert.ok(catalog.movies.every((m) => Number.isSafeInteger(m.id) && m.id > 0));
    const { info } = await c.vod(creds, catalog.refs, film.id);
    assert.deepEqual([info.durationSecs, info.width, info.audioCodec, info.tmdbId, info.directors[0]], [120, 640, 'aac', 603, 'Sam Holt']);
    const { detail } = await c.series(creds, catalog.refs, catalog.series[0].id);
    assert.deepEqual(plain(detail.seasons.map((s) => [s.number, s.name, s.episodes.length])), [[1, 'Season 1', 2], [2, 'Season 2', 1]]);
    // An episode plays from the import alone (after a restart), without its series page.
    const episode = detail.seasons[0].episodes[1], url = c.streamUrl(creds, catalog.refs, 'series', episode.id, episode.ext);
    assert.equal(episode.ext, 'mkv');
    assert.equal((await fetch(url)).status, 206);
    assert.equal((await fetch(c.streamUrl(creds, catalog.refs, 'movie', film.id, film.ext))).status, 206);
    assert.equal(c.streamUrl(creds, catalog.refs, 'live', film.id, 'ts'), null);
    assert.equal((await c.accountInfo(creds, catalog)).typeLabel, S.LABELS[kind]);
  });

  test(`${kind}: what is saved has no password and opens the playlist again`, async () => {
    const c = client(), creds = await signIn(c, kind), saved = S.connectionOf(creds, 'Home');
    assert.ok(!JSON.stringify(saved).includes('test-pass'));
    const again = await client().signIn(plain(saved));
    assert.equal(again.token, creds.token);
    assert.equal((await client().importCatalog(again, 'Home')).counts.movies, 451);
    assert.deepEqual(plain(S.restore(plain(creds))), plain(S.restore(plain(saved))));
  });

  test(`${kind}: a sign-in the server has ended says so`, async () => {
    const c = client(), creds = await signIn(c, kind);
    servers.state.revoked = true;
    await assert.rejects(c.importCatalog(creds, 'Home'), /sign-in has ended/);
  });
}

test('a wrong password, a wrong address and a web page are told apart', async () => {
  await assert.rejects(client().signIn(login('jellyfin', { pass: 'x' })), /username or password/);
  await assert.rejects(client().signIn(login('emby', { url: 'http://127.0.0.1:9' })), /Could not reach the Emby server/);
  await assert.rejects(client().signIn(login('jellyfin', { url: origin + '/nothing' })), /answered 404/);
  await assert.rejects(client().signIn(login('jellyfin', { user: ' ' })), /username/);
});

test('choosing Emby for a Jellyfin server still signs in', async () => {
  assert.equal((await client().signIn(login('emby', { url: origin + '/test-jellyfin' }))).kind, 'jellyfin');
});

test('server addresses: a home server without scheme gets the usual port, pasted web pages are cut', () => {
  const at = (v) => Jellyfin.serverAddress(v, 'Jellyfin');
  assert.equal(at('192.168.1.10'), 'http://192.168.1.10:8096');
  assert.equal(at('nas.local:9000/'), 'http://nas.local:9000');
  assert.equal(at('https://tv.example.com/jellyfin/web/index.html#/home'), 'https://tv.example.com/jellyfin');
  for (const bad of ['', 'ftp://x', 'http://a:b@c', 'http://']) assert.throws(() => at(bad), /Enter the address/);
});

test('Plex: waits for the code, lists servers without their tokens, and skips a dead address', async () => {
  const c = client('/test-plex-account2'), start = await c.plexStart();
  assert.equal(start.code, 'AB12');
  assert.deepEqual(plain(await c.plexPoll(start.id)), { ready: false });
  servers.state.approved = true;
  const answer = await c.plexPoll(start.id);
  assert.deepEqual(plain(answer.servers.map((s) => s.name)), ['Living Room Plex', 'Kim’s Plex']);
  assert.ok(!/token/i.test(JSON.stringify(answer)));
  const creds = await c.signIn({ type: 'plex', pin: start.id, server: fixtures.PLEX_ID });
  assert.equal(await c.locate(creds), origin + '/test-plex');
  await assert.rejects(c.plexPoll('999'), /expired/);
  await assert.rejects(c.signIn({ type: 'plex', pin: '999', server: 'x' }), /Sign in to Plex again/);
});

test('Plex: never sends the token to another server at a saved address', async () => {
  const c = client(), creds = { ...await plexLogin(c), host: 'plex://someoneelse' };
  servers.state.requests.length = 0;
  await assert.rejects(c.importCatalog(creds, 'Home'), /Could not reach your Plex server/);
  assert.deepEqual(servers.state.requests, ['GET plex/identity']);
});

test('Plex: a film refused away from home explains the pass it needs', async () => {
  const c = client(), creds = await plexLogin(c), catalog = await c.importCatalog(creds, 'Home');
  assert.match(await c.explain(creds, catalog.refs, 'movie', 2001, 'mp4'), /Plex Pass/);
  assert.equal(await c.explain(creds, catalog.refs, 'movie', 1001, 'mp4'), '');
});

test('Plex artwork is saved without the token and shown with it', async () => {
  const c = client(), creds = await plexLogin(c), catalog = await c.importCatalog(creds, 'Home');
  assert.ok(!JSON.stringify(catalog).includes(fixtures.TOKENS.plex));
  const shown = S.catalogWithArt(catalog, (p) => c.artUrl(creds, p)).movies[0].icon;
  assert.equal((await fetch(shown)).headers.get('content-type'), 'image/png');
  assert.equal(S.storedArt(shown), catalog.movies[0].icon);
  assert.equal(S.storedArt('https://image.tmdb.org/x.jpg'), 'https://image.tmdb.org/x.jpg');
});

test('Plex: no address with the token exists before the server has proved itself', async () => {
  const creds = await plexLogin(client()), fresh = client();
  assert.equal(fresh.streamUrl(creds, { 1001: '/library/parts/1001/17/file.mp4' }, 'movie', 1001, 'mp4'), null);
  assert.equal(fresh.artUrl(creds, '/library/metadata/1001/thumb/1'), '');
  await fresh.locate(creds);
  assert.match(fresh.artUrl(creds, '/library/metadata/1001/thumb/1'), /\/test-plex\/photo/);
  // After a network change the address in use proves itself again before anything else is asked.
  servers.state.requests.length = 0;
  fresh.recheck();
  await fresh.vod(creds, {}, 1001);
  assert.deepEqual(servers.state.requests, ['GET plex/identity', 'GET plex/library/metadata/1001']);
});

test('files of new episodes join the known ones, and nothing changes without any', () => {
  assert.equal(S.mergeRefs({ 1: 'a' }, { 1: 'a' }), null);
  assert.deepEqual(plain(S.mergeRefs({ 1: 'a' }, { 2: 'b' })), { 1: 'a', 2: 'b' });
});

test('an edited server address may leave out scheme and port', () => {
  assert.equal(S.cleanAddress('192.168.1.10', 'emby'), 'http://192.168.1.10:8096');
  assert.equal(S.cleanAddress('plex://abc', 'plex'), 'plex://abc');
});

test('cancelling an import stops it', async () => {
  const c = client(), creds = await signIn(c, 'jellyfin'), stop = new AbortController();
  const run = c.importCatalog(creds, 'Home', stop.signal);
  stop.abort();
  await assert.rejects(run, /cancelled/);
});

test('saved sessions that were tampered with are refused', () => {
  for (const bad of [null, { type: 'xtream' }, { type: 'plex', url: 'plex://a', pass: S.SESSION + '{' }, { type: 'plex', url: 'plex://a', pass: S.SESSION + '{"token":"t"}' }, { type: 'emby', url: 'javascript:1', pass: S.SESSION + '{"token":"t"}' }]) assert.equal(S.restore(bad), null);
});

test('native HTTP answers as text are read as JSON', async () => {
  const send = S.nativeSend({ request: async (o) => ({ status: 200, data: o.data ? '{"a":1}' : { b: 2 } }) });
  assert.deepEqual(plain(await send({ method: 'POST', url: 'x', body: {}, timeout: 5 })), { status: 200, data: { a: 1 } });
  assert.deepEqual(plain(await send({ method: 'GET', url: 'x', timeout: 5 })), { status: 200, data: { b: 2 } });
});
