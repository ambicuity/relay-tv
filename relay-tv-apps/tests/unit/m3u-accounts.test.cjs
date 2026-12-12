'use strict';
// Desktop plain-M3U import (desktop/m3u-source.cjs) and saved playlist logins (desktop/accounts-vault.cjs).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const m3u = require('../../desktop/m3u-source.cjs');
const { createVault, keyOf } = require('../../desktop/accounts-vault.cjs');

const LIST = '#EXTM3U\n#EXTINF:-1 tvg-id="a.one" group-title="News",One\nhttp://cdn.example/1.ts\n#EXTINF:-1,Two\nhttps://cdn.example/2.m3u8\n';

test('only files and credential-less M3U links take the plain M3U path', () => {
  assert.equal(m3u.isPlainM3u({ type: 'file' }), true);
  assert.equal(m3u.isPlainM3u({ type: 'm3u', url: 'https://x.example/list.m3u' }), true);
  assert.equal(m3u.isPlainM3u({ type: 'm3u', url: 'http://p.example/get.php?username=u&password=p&type=m3u' }), false);
  assert.equal(m3u.isPlainM3u({ type: 'm3u', url: 'http://p.example', user: 'u', pass: 'p' }), false);
  assert.equal(m3u.isPlainM3u({ type: 'xtream', url: 'http://p.example' }), false);
  assert.equal(m3u.isPlainM3u({ type: 'm3u', url: 'ftp://x/list.m3u' }), false);
});

test('a link import builds a stable m3u: host, channel URLs and an Active account', async () => {
  let fetched = '';
  const out = await m3u.load({ type: 'm3u', url: 'https://x.example/list.m3u', name: 'Lounge' }, async (u) => { fetched = u; return LIST; });
  assert.equal(fetched, 'https://x.example/list.m3u');
  assert.match(out.creds.host, /^m3u:[0-9a-f]{16}$/);
  assert.equal(out.catalog.playlist.host, out.creds.host);
  assert.equal(out.catalog.playlist.name, 'Lounge');
  assert.equal(out.catalog.counts.live, 2);
  assert.equal(m3u.upstreamUrl(out.catalog, 'live', '2.ts'), 'https://cdn.example/2.m3u8');
  assert.equal(m3u.upstreamUrl(out.catalog, 'movie', '2'), null);
  assert.equal(m3u.upstreamUrl(out.catalog, 'live', '../1'), null);
  const again = await m3u.load({ type: 'm3u', url: 'https://x.example/list.m3u' }, async () => LIST);
  assert.equal(again.creds.host, out.creds.host);
  assert.equal(m3u.accountSummary(out.catalog).status, 'Active');
});

test('file imports validate content and links validate their address', async () => {
  await assert.rejects(m3u.load({ type: 'file', content: '' }, null), /Choose an M3U/);
  await assert.rejects(m3u.load({ type: 'file', content: 'not a playlist' }, null), /#EXTM3U/);
  await assert.rejects(m3u.load({ type: 'm3u', url: 'https://u:p@x.example/l.m3u' }, async () => LIST), /user name and password/);
  const f = await m3u.load({ type: 'file', content: LIST, fileName: 'Den.m3u8' }, null);
  assert.equal(f.catalog.playlist.name, 'Den');
  assert.equal(f.creds.source, '');
});

test('the vault encrypts logins, lists without secrets, caps and removes', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vault-')), 'accounts.json');
  const cipher = { encrypt: (t) => Buffer.from('E:' + t).toString('base64'), decrypt: (b) => Buffer.from(b, 'base64').toString().slice(2) };
  let t = 0;
  const v = createVault(file, cipher, () => ++t);
  const x = { host: 'http://p.example:8080', user: 'alice', pass: 's3cret' };
  v.remember(x, 'Main');
  v.remember({ kind: 'm3u', host: 'm3u:abc', source: '', user: '', pass: '' }, 'Den', LIST);
  assert.ok(!fs.readFileSync(file, 'utf8').includes('s3cret'));
  const list = v.list(keyOf(x));
  assert.deepEqual(list.map((a) => [a.name, a.active, a.host]), [['Den', false, 'Playlist file'], ['Main', true, 'p.example:8080']]);
  assert.equal(JSON.stringify(list).includes('s3cret'), false);
  assert.equal(v.get(keyOf(x)).pass, 's3cret');
  assert.equal(v.get('m3u:abc').content, LIST);
  v.remember(x, 'Main renamed');
  assert.equal(v.list('').length, 2);
  for (let i = 0; i < 20; i++) v.remember({ host: 'http://h' + i, user: 'u', pass: 'p' }, 'P' + i);
  assert.equal(v.list('').length, 12);
  v.remove(keyOf({ host: 'http://h19', user: 'u' }));
  assert.equal(v.get(keyOf({ host: 'http://h19', user: 'u' })), null);
  const broken = createVault(file, { encrypt: cipher.encrypt, decrypt: () => { throw new Error('locked'); } });
  assert.throws(() => broken.get(keyOf({ host: 'http://h18', user: 'u' })), /cannot be opened/);
});
