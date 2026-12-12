'use strict';
// TV setup from a phone or computer: the setup bundle is parsed, validated and applied in one place.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadUmd } = require('./load-umd.cjs');
const P = loadUmd('pair.js', { JSON, Promise, Number, Object, Array, String });
const plain = (x) => JSON.parse(JSON.stringify(x));

const CONNECTION = { name: 'Living Room', url: 'http://provider.example:8080', user: 'demo-user', pass: 'demo-pass' };

test('a provider account link becomes a connection (server, username, password)', () => {
  assert.deepEqual(plain(P.parseAccountLink('http://provider.example:8080/get.php?username=demo-user&password=demo-pass&type=m3u_plus&output=mpegts')),
    { url: 'http://provider.example:8080', user: 'demo-user', pass: 'demo-pass' });
  assert.deepEqual(plain(P.parseAccountLink('  https://p.example/sub/get.php?password=x%26y&username=u  ')), { url: 'https://p.example/sub', user: 'u', pass: 'x&y' });
  assert.throws(() => P.parseAccountLink('http://provider.example:8080/'), /username and password/);
  assert.throws(() => P.parseAccountLink('ftp://provider.example/get.php?username=a&password=b'), /http/);
  assert.throws(() => P.parseAccountLink('not a link'), /link/);
});

test('a valid bundle keeps only known, well-formed parts', () => {
  const out = P.validateBundle({
    v: 1, from: 'Relay TV for Mac', connection: { ...CONNECTION, extra: 'dropped' },
    keys: { subsource: ' sk-1 ', tmdb: '', evil: 'x' },
    xmltv: ['https://epg.example/guide.xml.gz', 'javascript:alert(1)', 'http://epg.example/b.xml'],
    library: { playlists: [{ host: 'http://provider.example:8080' }], favorites: {} },
    progress: [{ kind: 'movie', sid: 7, position: 120, duration: 5400, title: 'Film', updatedAt: 1 }, { kind: 'x', sid: 'bad' }],
    trakt: { access_token: 'at', refresh_token: 'rt', expires_at: 123 },
    unknown: true,
  });
  assert.deepEqual(plain(out.connection), CONNECTION);
  assert.deepEqual(plain(out.keys), { subsource: 'sk-1' });
  assert.deepEqual(plain(out.xmltv), ['https://epg.example/guide.xml.gz', 'http://epg.example/b.xml']);
  assert.equal(out.progress.length, 1);
  assert.equal(out.progress[0].sid, 7);
  assert.equal(out.trakt.access_token, 'at');
  assert.equal(out.from, 'Relay TV for Mac');
  assert.equal('unknown' in out, false);
});

test('bundles without a usable connection, or of another version, are refused', () => {
  assert.throws(() => P.validateBundle(null), /setup data/);
  assert.throws(() => P.validateBundle({ v: 2, connection: CONNECTION }), /newer version/);
  assert.throws(() => P.validateBundle({ v: 1 }), /playlist/);
  assert.throws(() => P.validateBundle({ v: 1, connection: { ...CONNECTION, url: 'file:///etc' } }), /server address/);
  assert.throws(() => P.validateBundle({ v: 1, connection: { ...CONNECTION, user: '' } }), /username/);
  assert.throws(() => P.validateBundle({ v: 1, connection: { ...CONNECTION, pass: 'x'.repeat(600) } }), /too long/);
  // A link instead of separate fields is accepted (the setup page sends what the user pasted).
  assert.deepEqual(plain(P.validateBundle({ v: 1, connection: { name: 'TV', link: 'http://h.example:80/get.php?username=a&password=b' } }).connection),
    { name: 'TV', url: 'http://h.example', user: 'a', pass: 'b' });
  // Trakt tokens without an access token are dropped rather than stored.
  assert.equal(P.validateBundle({ v: 1, connection: CONNECTION, trakt: { refresh_token: 'r' } }).trakt, undefined);
});

test('applying a bundle connects first, then restores keys, guides, Trakt, library and progress', async () => {
  const calls = [];
  const env = {
    connect: async (c) => { calls.push(['connect', c.url, c.user, c.name]); },
    saveKey: async (name, value) => { calls.push(['key', name, value]); },
    addXmltv: async (url) => { calls.push(['xmltv', url]); },
    saveTrakt: async (tokens) => { calls.push(['trakt', tokens.access_token]); },
    saveLibrary: (lib) => { calls.push(['library', lib.playlists.length]); },
    queueProgress: (list) => { calls.push(['progress', list.length]); },
  };
  const bundle = P.validateBundle({ v: 1, connection: CONNECTION, keys: { tmdb: 'k' }, xmltv: ['https://g.example/x.xml'], trakt: { access_token: 'at' }, library: { playlists: [{}] }, progress: [{ kind: 'episode', sid: 9, position: 60, duration: 1200, updatedAt: 1 }] });
  const summary = await P.applyBundle(bundle, env);
  assert.deepEqual(plain(calls.map((c) => c[0])), ['connect', 'key', 'xmltv', 'trakt', 'library', 'progress']);
  assert.deepEqual(plain(calls[0]), ['connect', CONNECTION.url, CONNECTION.user, CONNECTION.name]);
  assert.match(summary, /playlist/);
  assert.match(summary, /1 API key/);
});

test('a failed playlist import applies nothing else; a failing extra does not undo the playlist', async () => {
  const calls = [];
  const failing = { connect: async () => { throw new Error('Invalid username or password.'); }, saveKey: async () => calls.push('key') };
  await assert.rejects(P.applyBundle(P.validateBundle({ v: 1, connection: CONNECTION, keys: { tmdb: 'k' } }), failing), /Invalid username/);
  assert.deepEqual(plain(calls), []);
  const partial = { connect: async () => {}, saveKey: async () => { throw new Error('disk full'); }, addXmltv: async () => calls.push('xmltv') };
  const summary = await P.applyBundle(P.validateBundle({ v: 1, connection: CONNECTION, keys: { tmdb: 'k' }, xmltv: ['https://g.example/x.xml'] }), partial);
  assert.deepEqual(plain(calls), ['xmltv']);
  assert.match(summary, /could not be copied/);
});

test('the sender bundle takes saved keys only (never the built-in ones) and the current library', () => {
  const bundle = P.buildBundle({
    from: 'Relay TV for Android', connection: CONNECTION,
    keys: [{ name: 'subsource', value: 'mine', source: 'saved' }, { name: 'tmdb', value: 'builtin', source: 'built-in' }],
    xmltv: [{ url: 'https://g.example/x.xml' }], library: '{"playlists":[{"host":"x"}]}', progress: [{ kind: 'movie', sid: 1, position: 40, duration: 100, updatedAt: 2, source: 'local' }, { kind: 'series', sid: 2, source: 'trakt' }],
    trakt: null,
  });
  assert.deepEqual(plain(bundle.keys), { subsource: 'mine' });
  assert.deepEqual(plain(bundle.xmltv), ['https://g.example/x.xml']);
  assert.deepEqual(plain(bundle.library), { playlists: [{ host: 'x' }] });
  assert.equal(bundle.progress.length, 1, 'Trakt resume points are re-read from Trakt, not copied');
  assert.equal(bundle.v, 1);
  assert.deepEqual(plain(P.validateBundle(bundle).connection), CONNECTION);
});

test('TV setup addresses: only private IPv4 addresses on the local network, with a port', () => {
  assert.deepEqual(plain(P.parseTvAddress('192.168.1.20:41235')), { host: '192.168.1.20', port: 41235 });
  assert.deepEqual(plain(P.parseTvAddress(' http://10.0.0.5:5000/?code=123456 ')), { host: '10.0.0.5', port: 5000, code: '123456' });
  assert.deepEqual(plain(P.parseTvAddress('172.20.3.4:80')), { host: '172.20.3.4', port: 80 });
  assert.throws(() => P.parseTvAddress('8.8.8.8:80'), /local network/);
  assert.throws(() => P.parseTvAddress('example.com:80'), /address/);
  assert.throws(() => P.parseTvAddress('192.168.1.20'), /port/);
  assert.equal(P.validCode('123456'), true);
  assert.equal(P.validCode('12345'), false);
});
