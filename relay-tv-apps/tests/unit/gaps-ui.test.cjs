'use strict';
// Pure logic of the remaining-gap shell modules: guide actions (reminders/record), Home
// recommendations row, new-episode detection, channel overrides, error reports, encrypted backup.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadUmd } = require('./load-umd.cjs');

const G = loadUmd('guide-actions.js');
const H = loadUmd('home-recs.js');
const N = loadUmd('new-episodes.js');
const O = loadUmd('channel-overrides.js');
const E = loadUmd('error-reports.js');
const B = loadUmd('backup.js', { crypto: globalThis.crypto, TextEncoder, TextDecoder, btoa, atob, Uint8Array });

const plain = (v) => JSON.parse(JSON.stringify(v));
const NOW = new Date(2026, 10, 4, 18, 10).getTime(); // 18:10 local
const CH = { i: 3, sid: 77, name: 'News 24', num: '103', ps: [{ title: 'Evening News', st: 18 * 60, en: 18 * 60 + 30 }, { title: 'Late Show', st: 18 * 60 + 30, en: 20 * 60 }, { title: 'No guide data', st: 20 * 60, en: 1440, filler: true }] };

test('guide: programme maps guide minutes to today epoch and skips filler blocks', () => {
  const p = G.programme(CH, 1, NOW);
  assert.equal(p.title, 'Late Show');
  assert.equal(new Date(p.start).getHours(), 18);
  assert.equal(new Date(p.start).getMinutes(), 30);
  assert.equal(p.end - p.start, 90 * 60000);
  assert.equal(p.channelSid, '77');
  assert.equal(G.programme(CH, 2, NOW), null);
  assert.equal(G.programme(CH, 9, NOW), null);
  assert.equal(G.current(CH, NOW).title, 'Evening News');
});

test('guide: the design panel actions are replaced with working, state-aware ones', () => {
  const prog = G.programme(CH, 1, NOW);
  const calls = [];
  const handlers = { isReminded: () => true, isRecorded: () => false, toggleReminder: (p) => calls.push(['remind', p.title]), toggleRecording: (p) => calls.push(['record', p.title]) };
  const out = G.patchActions([{ label: 'Watch Live', run: () => calls.push(['watch']) }, { label: '● Record', run: () => {} }, { label: 'Remind Me', run: () => {} }], prog, handlers);
  assert.deepEqual(plain(out.map((a) => a.label)), ['Watch Live', '● Record', '✓ Reminder Set']);
  out[1].run(); out[2].run(); out[0].run();
  assert.deepEqual(calls, [['record', 'Late Show'], ['remind', 'Late Show'], ['watch']]);
  assert.equal(G.patchActions(null, prog, handlers), null);
});

test('guide: reminder and timer lookups match the same programme', () => {
  const prog = G.programme(CH, 1, NOW);
  assert.ok(G.hasReminder([{ id: G.reminderId(prog) }], prog));
  assert.ok(!G.hasReminder([{ id: '77@1' }], prog));
  assert.ok(G.hasTimer([{ channelSid: '77', start: prog.start - 60000, end: prog.end + 60000 }], prog));
  assert.ok(!G.hasTimer([{ channelSid: '78', start: prog.start, end: prog.end }], prog));
});

test('home recs: episodes count for their series, watchlist titles count, section shape for the ranked row', () => {
  const library = { series: [{ sid: 5, title: 'Dark Water', genre: 'Drama', kind: 'series' }], movies: [{ sid: 9, title: 'Heist', genre: 'Crime', kind: 'movie' }] };
  const watched = H.watchedFrom([{ kind: 'episode', seriesId: 5, updatedAt: 10 }, { kind: 'movie', sid: 404 }], { Heist: true, Missing: true }, library);
  assert.deepEqual(plain(watched.map((w) => w.title)), ['Dark Water', 'Heist']);
  const opened = [];
  const sec = H.section([{ item: { title: 'Deep Sea', kind: 'series', genre: 'Drama' }, reason: 'Because you watched Dark Water' }], { open: (i) => () => opened.push(i.title), ctx: () => () => {}, seeAll: () => {} });
  assert.equal(sec.label, 'Because You Watched Dark Water');
  assert.equal(sec.isRanked, true);
  assert.equal(sec.items[0].rank, 1);
  sec.items[0].open();
  assert.deepEqual(opened, ['Deep Sea']);
  assert.equal(H.section([], {}), null);
});

test('new episodes: first observation is silent, later ones report only new ids', () => {
  const series = { seasons: [{ number: 1, episodes: [{ id: 1, number: 1 }, { id: 2, number: 2 }] }, { number: 2, episodes: [{ id: 7, number: 1, title: 'Back' }] }] };
  const eps = N.episodesOf(series);
  assert.deepEqual(plain(eps.map((e) => [e.season, e.num])), [[1, 1], [1, 2], [2, 1]]);
  assert.deepEqual(plain(N.diff(undefined, eps)), []);
  assert.deepEqual(plain(N.diff([1, 2], eps).map((e) => e.id)), [7]);
  assert.equal(N.label('Show', [eps[2]]), 'New episode of Show: S2 · E1');
  assert.equal(N.label('Show', eps), '3 new episodes of Show');
});

test('new episodes: due series are unchecked or stale, oldest first, capped', () => {
  const t = 1e12, state = { 1: { checkedAt: t - 1000 }, 2: { checkedAt: t - N.RECHECK_MS - 5 }, 3: { checkedAt: t - N.RECHECK_MS - 99 } };
  assert.deepEqual(plain(N.dueSeries([1, 2, 3, 4], state, t)), [4, 3, 2]);
});

test('channel overrides: validate, store, fall back, remove when emptied', () => {
  let map = {};
  const o = O.createOverrides({ load: () => map, save: (m) => { map = m; } });
  assert.throws(() => o.set('', { logo: 'https://a/b.png' }), /channel/i);
  assert.throws(() => o.set('5', { logo: 'javascript:alert(1)' }), /http/i);
  assert.throws(() => o.set('5', { logo: 'not a url' }), /https/);
  assert.throws(() => o.set('5', { epg: 'bad<id>' }), /characters/);
  o.set(5, { logo: 'https://cdn.example/logo one.png', epg: ' bbc.one.uk ' });
  assert.equal(o.logoFor(5, 'x'), 'https://cdn.example/logo%20one.png');
  assert.equal(o.epgFor(5, 'x'), 'bbc.one.uk');
  assert.equal(o.epgFor(6, 'fallback'), 'fallback');
  o.set(5, { logo: '', epg: '' });
  assert.deepEqual(plain(o.list()), []);
});

test('error reports: scrub credentials, links and personal data', () => {
  const s = E.scrub('GET http://host:8080/live/alice/s3cret/123.ts?token=abc failed for bob@example.com via http://u:p@host/x?username=alice&password=pw ' + 'a'.repeat(40));
  assert.ok(!/alice|s3cret|bob@|u:p@|pw\b/.test(s), s);
  assert.match(s, /\/live\/\[redacted\]\/\[redacted\]\/123\.ts/);
  assert.match(s, /\[email\]/);
  assert.match(s, /\[token\]/);
});

test('error reports: nothing is stored while off; repeats collapse; the report is scrubbed; send needs https', async () => {
  let list = [], on = false, t = 1000;
  const r = E.createReports({ enabled: () => on, now: () => t, store: { load: () => list, save: (l) => { list = l; } } });
  assert.equal(r.record('crash', 'boom'), null);
  assert.equal(list.length, 0);
  on = true;
  r.record('playback', 'Network error'); t += 1000; r.record('playback', 'Network error');
  assert.equal(list.length, 1);
  assert.equal(list[0].count, 2);
  for (let i = 0; i < E.MAX_ENTRIES + 5; i++) { t += 61000; r.record('crash', 'e' + i); }
  assert.equal(list.length, E.MAX_ENTRIES);
  assert.match(r.report({ Library: 'http://h/movie/u/p/1.mp4' }), /movie\/\[redacted\]/);
  await assert.rejects(r.send('http://insecure', {}, async () => ({ ok: true })), /No report address/);
  let posted = null;
  assert.equal(await r.send('https://reports.example/api', {}, async (url, init) => { posted = { url, init }; return { ok: true }; }), true);
  assert.equal(posted.init.method, 'POST');
  await assert.rejects(r.send('https://reports.example/api', {}, async () => ({ ok: false, status: 500 })), /500/);
});

test('backup: round trip, wrong passphrase, excluded keys, tampering', async () => {
  const store = new Map([['relay.library.v1', '{"favs":{"3":1}}'], ['relay.progress.v1', '{}'], ['relay.secret.trakt', 'TOKEN'], ['relay.vpn.v1', 'cfg'], ['other', 'x']]);
  const storage = { get length() { return store.size; }, key: (i) => [...store.keys()][i], getItem: (k) => store.get(k), setItem: (k, v) => store.set(k, v) };
  const entries = B.collect(storage);
  assert.deepEqual(plain(Object.keys(entries).sort()), ['relay.library.v1', 'relay.progress.v1']);
  await assert.rejects(B.seal(entries, 'short'), /at least 8/);
  const text = await B.seal(entries, 'correct horse');
  assert.ok(!text.includes('favs'));
  assert.equal(JSON.parse(text).kdf.iterations, B.ITERATIONS);
  await assert.rejects(B.open(text, 'wrong horse!'), /Wrong passphrase/);
  await assert.rejects(B.open('{"format":"x"}', 'correct horse'), /not a Relay TV backup/);
  const tampered = JSON.parse(text); tampered.data = tampered.data.slice(0, -6) + 'AAAAAA';
  await assert.rejects(B.open(JSON.stringify(tampered), 'correct horse'), /Wrong passphrase|damaged/);
  const body = await B.open(text, 'correct horse');
  store.set('relay.library.v1', '{}');
  assert.equal(B.apply(storage, Object.assign({}, body.entries, { 'relay.secret.x': 'evil' })), 2);
  assert.equal(store.get('relay.library.v1'), '{"favs":{"3":1}}');
  assert.equal(store.get('relay.secret.x'), undefined);
});

const D = loadUmd('dvr-ui.js');
test('dvr ui: engine snapshot fills the Completed / Scheduled / Failed tabs', () => {
  const snap = { usedBytes: 3 * 1024 ** 3, quotaBytes: 50 * 1024 ** 3, recordingNow: 1, items: [
    { id: 'r1', status: 'completed', title: 'Match', channelName: 'Sport', start: 1, end: 2, bytes: 1536 * 1024 * 1024, file: '/x.mp4' },
    { id: 'r2', status: 'recording', title: 'News', channelName: 'News 24', start: 1, end: Date.now() + 1e6, bytes: 10 },
    { id: 'r3', status: 'scheduled', title: 'Late', channelName: 'One', start: Date.now() + 1e6, end: Date.now() + 2e6, bytes: 0 },
    { id: 'r4', status: 'failed', title: 'Gone', message: 'The disk is full.', file: '/p.ts', bytes: 5 },
  ] };
  const opened = [];
  const h = { open: (r) => opened.push(r.id), ctx: () => {} };
  assert.deepEqual(plain(D.rows(snap, 'Completed', h).map((r) => [r.title, r.size])), [['Match', '1.5 GB']]);
  const sched = D.rows(snap, 'Scheduled', h);
  assert.deepEqual(plain(sched.map((r) => r.title)), ['News', 'Late']);
  assert.match(sched[0].sub, /Recording now/);
  assert.equal(sched[1].size, '');
  const failed = D.rows(snap, 'Failed', h);
  assert.match(failed[0].sub, /disk is full.*partial/);
  failed[0].open();
  assert.deepEqual(opened, ['r4']);
  assert.equal(D.summary(snap), 'Recording on this computer · 3.0 GB of 50.0 GB used · 1 recording now');
  assert.equal(D.rows(null, 'Completed', h).length, 0);
});
