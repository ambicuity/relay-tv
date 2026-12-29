'use strict';
// Which live channels Home and the guide start with (shell/live-data.js): real channels with a
// programme guide first, never the provider's decorative divider rows.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function build(liveStreams, liveCategories) {
  const window = {};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../../shell/live-data.js'), 'utf8'), { window, console });
  return window.__relayLiveData.build({ playlist: { name: 'P', host: 'http://p' }, account: {}, counts: { live: liveStreams.length, movies: 0, series: 0 },
    liveCategories, liveStreams, vodCategories: [], movies: [], series: [] });
}
// Arrays made inside the vm context are not deepEqual to this realm's arrays: copy them out.
const plain = (x) => JSON.parse(JSON.stringify(x));
const stream = (id, name, cat, epg) => ({ id, name, cat, icon: '', epg: epg ? 'e' + id : '', num: id });
const movie = (id, name, cat) => ({ id, name, cat, icon: '', ext: 'mp4' });
const VOD_CATS = [{ id: 'c1', name: 'Comedy' }, { id: 'c2', name: 'Drama' }, { id: 'c3', name: 'Kids Movies' }];

function buildWithFilters(liveStreams, liveCategories, movies, profiles) {
  const sandbox = { window: {}, console };
  if (profiles) sandbox.window.__relayProfiles = profiles;
  vm.createContext(sandbox);
  // Separate scripts sharing one page: the filters register on the page global,
  // live-data reads them through window (as the staged bundles do).
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../../shell/search-filters.js'), 'utf8'), sandbox);
  sandbox.window.RelaySearchFilters = sandbox.RelaySearchFilters;
  // epg.js is a plain script (not UMD): it registers window.__relayEpg directly.
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../../shell/epg.js'), 'utf8'), sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../../shell/live-data.js'), 'utf8'), sandbox);
  var lib = sandbox.window.__relayLiveData.build({ playlist: { name: 'P', host: 'http://p' }, account: {}, counts: { live: liveStreams.length, movies: movies.length, series: 0 },
    liveCategories, liveStreams, vodCategories: VOD_CATS, movies, series: [] });
  return { lib: lib, epg: sandbox.window.__relayEpg };
}
const stubComponent = { playChannel() {}, ctxChannel() { return () => {}; }, openTitle() {}, ctxTitle() { return () => {}; } };

test('Home/guide channels: guide-carrying channels first, event placeholders last, dividers never', () => {
  const L = build([
    stream(1, '✦●✦ PPV| UEFA ✦●✦', '1'),
    stream(2, 'PPV| UFC 00 [EVENT ONLY]', '1'),
    stream(3, 'PPV| UEFA 01 [Como vs Manchester]', '1'),
    stream(4, 'US| CNN FHD', '2', true),
    stream(5, 'US| ESPN 1 HD', '2'),
  ], [{ id: '1', name: 'VIP | UEFA PPV' }, { id: '2', name: 'AM | USA NEWS' }]);
  assert.deepEqual(plain(L.channels.map((c) => c.sid)), [4, 3, 5, 2]);
  assert.equal(L.channels.some((c) => c.sid === 1), false);
});

test('divider rows are left out of category lists and counts; a category of only dividers disappears', () => {
  const L = build([
    stream(1, '✦●✦ FIGHT-UFC ✦●✦', '1'), stream(2, 'UFC 1', '1'),
    stream(3, '✦●✦ MUSIC ✦●✦', '2'),
  ], [{ id: '1', name: 'Fight' }, { id: '2', name: 'Music' }]);
  assert.deepEqual(plain(L.liveCats), ['Fight']);
  assert.deepEqual(plain(L.catChannels(0, L.channels.slice()).map((c) => c.sid)), [2]);
  assert.equal(L.catCount(0), '1 channel');
});

test('a channel without guide data has one untimed all-day block', () => {
  const L = build([stream(1, 'US| CNN FHD', '1', true)], [{ id: '1', name: 'News' }]);
  assert.deepEqual(plain(L.channels[0].ps.map((p) => ({ title: p.title, noTime: p.noTime }))), [{ title: 'No guide data', noTime: true }]);
});

test('plain search keeps legacy order and matches case-insensitively', () => {
  const { lib: L } = buildWithFilters(
    [stream(1, 'US| Comedy Central', '1'), stream(2, 'US| Drama Central', '1')],
    [{ id: '1', name: 'USA' }],
    [movie(101, 'Comedy Night (2020)', 'c1'), movie(102, 'Serious Drama (2021)', 'c2')]);
  const rows = (q, scope) => L.search(stubComponent, q, scope, 0, L.channels).groups.flatMap((g) => g.rows.map((r) => r.title));
  // Legacy order: channels first (catalog order), then titles.
  assert.deepEqual(plain(rows('comedy', 'All')), ['US| Comedy Central', 'Comedy Night (2020)']);
  assert.deepEqual(plain(rows('COMEDY', 'All')), ['US| Comedy Central', 'Comedy Night (2020)']);
});

test('filter tokens narrow the same search (kind, genre, year)', () => {
  const { lib: L } = buildWithFilters(
    [stream(1, 'US| Comedy Central', '1'), stream(2, 'US| Drama Central', '1')],
    [{ id: '1', name: 'USA' }],
    [movie(101, 'Comedy Night (2020)', 'c1'), movie(102, 'Serious Drama (2021)', 'c2')]);
  const total = (q) => L.search(stubComponent, q, 'All', 0, L.channels).total;
  assert.equal(total('central kind:channel'), 2);
  assert.equal(total('central kind:movie'), 0);
  assert.equal(total('night kind:movie'), 1);
  assert.equal(total('comedy genre:comedy'), 1);
  assert.equal(total('comedy year:2021'), 0);
  assert.equal(total('drama year:2021'), 1);
  assert.equal(total('genre:comedy'), 1, 'filters alone list every matching title');
});

test('a children’s profile searches only its own categories', () => {
  const streams = [stream(1, 'US| News 24', '1'), stream(2, 'Kids| Toon Time', '3')];
  const cats = [{ id: '1', name: 'USA News' }, { id: '3', name: 'Kids Cartoons' }];
  const titles = [movie(101, 'Drama Film (2021)', 'c2'), movie(102, 'Toon Movie (2022)', 'c3')];
  const { lib: open } = buildWithFilters(streams, cats, titles);
  assert.equal(open.search(stubComponent, 'toon', 'All', 0, open.channels).total, 2);
  const { lib: kids } = buildWithFilters(streams, cats, titles, { isKids: () => true, kidsCategory: (n) => /kids|cartoons/i.test(String(n || '')) });
  assert.equal(kids.search(stubComponent, 'news', 'All', 0, kids.channels).total, 0, 'news channel hidden');
  assert.equal(kids.search(stubComponent, 'drama', 'All', 0, kids.channels).total, 0, 'drama movie hidden');
  assert.equal(kids.search(stubComponent, 'toon', 'All', 0, kids.channels).total, 2, 'kids channel and movie stay');
  assert.equal(kids.search(stubComponent, 'toon kind:movie', 'All', 0, kids.channels).total, 1);
});

test('guide programmes appear as tune-in rows after catalog matches', () => {
  const { lib: L, epg } = buildWithFilters(
    [stream(1, 'US| News 24', '1'), stream(2, 'US| Drama Central', '1')],
    [{ id: '1', name: 'USA' }],
    []);
  const now = Math.floor(Date.now() / 1000);
  epg.addExternal({ 1: [{ title: 'Evening News Hour', desc: '', start: now + 3600, end: now + 7200 }] });
  const res = L.search(stubComponent, 'evening', 'All', 0, L.channels);
  assert.equal(res.total, 1);
  assert.deepEqual(plain(res.groups.map((g) => g.label)), ['Guide']);
  const row = res.groups[0].rows[0];
  assert.equal(row.title, 'Evening News Hour');
  assert.ok(row.sub.indexOf('News 24') >= 0, 'names the channel: ' + row.sub);
  assert.ok(row.sub.indexOf('Guide · ') === 0);
  let played = null;
  L.search({ playChannel: (i) => { played = i; }, ctxChannel: () => {}, openTitle: () => {}, ctxTitle: () => {} }, 'evening', 'All', 0, L.channels).groups[0].rows[0].open();
  assert.ok(Number.isInteger(played), 'opens the channel');
});

test('a children’s profile hides guide rows from other categories', () => {
  const streams = [stream(1, 'US| News 24', '1'), stream(2, 'Kids| Toon Time', '3')];
  const cats = [{ id: '1', name: 'USA News' }, { id: '3', name: 'Kids Cartoons' }];
  const now = Math.floor(Date.now() / 1000);
  const { lib: kids, epg } = buildWithFilters(streams, cats, [], { isKids: () => true, kidsCategory: (n) => /kids|cartoons/i.test(String(n || '')) });
  epg.addExternal({ 1: [{ title: 'Late News', desc: '', start: now + 3600, end: now + 7200 }], 2: [{ title: 'Toon News', desc: '', start: now + 3600, end: now + 7200 }] });
  const res = kids.search(stubComponent, 'news', 'All', 0, kids.channels);
  assert.equal(res.total, 1);
  assert.equal(res.groups[0].rows[0].title, 'Toon News');
});

test('a channel without a guide id borrows the guide of the same channel in another quality, same country only', () => {
  const L = build([
    stream(1, 'PL| POLO TV FHD', '1', true),
    stream(2, 'PL| POLO TV HD', '1'),
    stream(3, 'DE| POLO TV HD', '1'),
    stream(4, 'GR| NICKELODEON+ HD', '1'),
    stream(5, 'GR| NICKELODEON HD', '1', true),
    stream(6, 'US| PARAMOUNT NETWORK [WEST]', '1'),
    stream(7, 'US| PARAMOUNT NETWORK HD (EAST)', '1', true),
  ], [{ id: '1', name: 'Mixed' }]);
  const bySid = Object.fromEntries(L.catChannels(0, L.channels.slice()).map((c) => [c.sid, c.epgSid]));
  assert.equal(bySid[2], 1);
  assert.equal(bySid[3], 0, 'another country never borrows');
  assert.equal(bySid[4], 0, '"+" is part of the name');
  assert.equal(bySid[6], 0, 'East/West feeds are different schedules');
  assert.equal(bySid[1], 0, 'own guide id: nothing borrowed');
});

test('the player is told which playlist channels are video files, even when the shell hides their address', () => {
  const sandbox = vm.createContext({ console, URL });
  sandbox.window = sandbox;
  for (const file of ['m3u.js', 'live-data.js']) vm.runInContext(fs.readFileSync(path.join(__dirname, '../../shell', file), 'utf8'), sandbox);
  const streams = [{ ...stream(1, 'Film', 'a'), url: 'http://cdn.example/film.mp4?k=1' }, { ...stream(2, 'News', 'a'), url: 'http://cdn.example/news.ts' }, stream(3, 'Xtream', 'a')];
  const live = sandbox.__relayLiveData.build({ playlist: { name: 'P', host: 'm3u' }, account: {}, counts: { live: 3, movies: 0, series: 0 }, liveCategories: [{ id: 'a', name: 'A' }], liveStreams: streams, vodCategories: [], movies: [], series: [] });
  const files = live.channels.filter((ch) => live.isVideoFile(ch.i)).map((ch) => ch.name);
  assert.deepEqual(plain(files), ['Film']);
  assert.match(live.streamUrl(live.channels.find((ch) => ch.name === 'Film').i), /^app:\/\/relay\/stream\/live\/1/);
});
