'use strict';
// XMLTV guide parser (shell/xmltv.js): chunk-boundary independence, times and offsets, window and
// per-channel limits, entities/CDATA, wanted() caching, oversized-element resync, gzip streams and
// provider-to-XMLTV channel matching.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const { loadUmd } = require('./load-umd.cjs');

const X = loadUmd('xmltv.js', { TextDecoder, TextEncoder, Blob, Response, DecompressionStream, ReadableStream, Uint8Array });
const plain = (x) => JSON.parse(JSON.stringify(x));
const T0 = Date.UTC(2026, 9, 22, 12, 0, 0) / 1000; // 20261022120000 UTC

const DOC = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE tv SYSTEM "xmltv.dtd">
<tv generator-info-name="test">
  <!-- a comment with <programme channel="x"> inside -->
  <channel id="bbc1.uk"><display-name lang="en">BBC One</display-name><display-name>BBC 1 &amp; HD</display-name><icon src="http://x/bbc1.png?a=1&amp;b=2"/></channel>
  <channel id='itv.uk'><display-name>ITV&#49; &#x1F600;</display-name></channel>
  <programme start="20261022120000 +0000" stop="20261022130000 +0000" channel="bbc1.uk">
    <title lang="en">News &lt;Live&gt; &quot;Now&quot; &apos;x&apos;</title><title lang="fr">Infos</title>
    <sub-title>Part 1</sub-title><desc><![CDATA[Fish & <chips>]]> and &amp; more</desc>
  </programme>
  <programme start='20261022130000' stop='20261022140000' channel='bbc1.uk'><title>Bits</title><sub-title>Only sub</sub-title></programme>
  <programme start="20261022140000 +0100" stop="20261022150000 +0100" channel="itv.uk"><title>Ofs</title><desc>D</desc></programme>
  <programme start="20261022070000 -0500" stop="20261022080000 -0500" channel="itv.uk"><title>West</title></programme>
  <programme start="20261022120000" stop="20261022110000" channel="itv.uk"><title>Backwards</title></programme>
  <programme start="20261022120000" channel="itv.uk"><title>No stop</title></programme>
  <programme start="20261022120000 +0000" stop="20261022130000 +0000" channel="bbc1.uk"><title>Duplicate</title></programme>
</tv>`;

function parse(chunks, options) {
  const p = X.createParser(options);
  for (const c of chunks) p.feed(c);
  return plain(p.finish());
}
function chunked(text, sizes) {
  const out = []; let i = 0, k = 0;
  while (i < text.length) { const n = sizes[k++ % sizes.length]; out.push(text.slice(i, i + n)); i += n; }
  return out;
}
function rng(seed) { return () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648; }

test('parseTime handles offsets, missing offset and junk', () => {
  assert.equal(X.parseTime('20261022120000'), T0);
  assert.equal(X.parseTime('20261022120000 +0000'), T0);
  assert.equal(X.parseTime('20261022130000 +0100'), T0);
  assert.equal(X.parseTime('20261022070000 -0500'), T0);
  assert.ok(Number.isNaN(X.parseTime('')));
  assert.ok(Number.isNaN(X.parseTime('garbage')));
  assert.ok(Number.isNaN(X.parseTime(undefined)));
});

test('parses channels and programmes with entities, CDATA, sub-titles and skips malformed ones', () => {
  const r = parse([DOC]);
  assert.deepEqual(r.channels['bbc1.uk'], { names: ['BBC One', 'BBC 1 & HD'], icon: 'http://x/bbc1.png?a=1&b=2' });
  assert.deepEqual(r.channels['itv.uk'], { names: ['ITV1 \u{1F600}'], icon: '' });
  assert.deepEqual(r.listings['bbc1.uk'], [
    { title: 'News <Live> "Now" \'x\'', desc: 'Part 1 — Fish & <chips> and & more', start: T0, end: T0 + 3600 },
    { title: 'Bits', desc: 'Only sub', start: T0 + 3600, end: T0 + 7200 },
  ]);
  assert.deepEqual(r.listings['itv.uk'], [ // 07:00 -0500 and 14:00 +0100 are 12:00 and 13:00 UTC
    { title: 'West', desc: '', start: T0, end: T0 + 3600 },
    { title: 'Ofs', desc: 'D', start: T0 + 3600, end: T0 + 7200 },
  ]);
});

test('results are identical regardless of chunk boundaries (1 char, random sizes)', () => {
  const whole = parse([DOC]);
  assert.deepEqual(parse(DOC.split('')), whole);
  const rand = rng(42);
  for (let round = 0; round < 25; round++) {
    const sizes = Array.from({ length: 20 }, () => 1 + Math.floor(rand() * 40));
    assert.deepEqual(parse(chunked(DOC, sizes)), whole, `sizes ${sizes}`);
  }
});

test('keeps only programmes overlapping [from, to)', () => {
  const r = parse([DOC], { from: T0 + 3600, to: T0 + 7200 });
  assert.deepEqual(r.listings['bbc1.uk'].map((p) => p.title), ['Bits']);
  assert.deepEqual(r.listings['itv.uk'].map((p) => p.title), ['Ofs']);
  const none = parse([DOC], { from: T0 + 7200 });
  assert.deepEqual(none.listings, {});
  assert.equal(Object.keys(none.channels).length, 2); // channels are kept for matching
});

test('maxProgrammesPerChannel keeps the earliest, sorted and deduplicated by start', () => {
  let xml = '<tv>';
  const starts = [];
  for (let i = 0; i < 50; i++) starts.push((i * 37) % 50); // shuffled order
  for (const i of starts.concat([3, 7])) {
    const s = new Date((T0 + i * 600) * 1000).toISOString().replace(/[-:T]/g, '').slice(0, 14);
    const e = new Date((T0 + i * 600 + 600) * 1000).toISOString().replace(/[-:T]/g, '').slice(0, 14);
    xml += `<programme start="${s}" stop="${e}" channel="c"><title>P${i}</title></programme>`;
  }
  xml += '</tv>';
  const r = parse([xml], { maxProgrammesPerChannel: 5 });
  assert.deepEqual(r.listings.c.map((p) => p.title), ['P0', 'P1', 'P2', 'P3', 'P4']);
  const all = parse(chunked(xml, [7, 13]), {}).listings.c;
  assert.equal(all.length, 50);
  assert.ok(all.every((p, i) => i === 0 || p.start > all[i - 1].start));
});

test('wanted() filters programmes and is called once per channel id', () => {
  const calls = [];
  const r = parse(DOC.split(''), { wanted: (id) => { calls.push(id); return id === 'itv.uk'; } });
  assert.deepEqual(Object.keys(r.listings), ['itv.uk']);
  assert.deepEqual(calls.sort(), ['bbc1.uk', 'itv.uk']);
  assert.ok(r.channels['bbc1.uk']); // channels still listed
});

test('an oversized element is dropped and parsing resyncs at the next element', () => {
  const big = 'x'.repeat(X.MAX_ELEMENT + 10);
  const xml = `<tv><programme start="20261022120000" stop="20261022130000" channel="a"><title>Huge</title><desc>${big}</desc></programme>`
    + '<programme start="20261022130000" stop="20261022140000" channel="a"><title>After</title></programme>'
    + `<channel id="z"><display-name>${big}</display-name></channel><channel id="y"><display-name>Y</display-name></channel></tv>`;
  for (const chunks of [[xml], chunked(xml, [4096]), chunked(xml, [65536, 3])]) {
    const r = parse(chunks);
    assert.deepEqual(r.listings.a.map((p) => p.title), ['After']);
    assert.deepEqual(Object.keys(r.channels), ['y']);
  }
});

test('an unclosed element does not swallow the next one; garbage between elements is ignored', () => {
  const xml = '<tv>junk < & <programme start="20261022120000" stop="20261022130000" channel="a"><title>Broken</title>'
    + '<programme start="20261022130000" stop="20261022140000" channel="a"><title>Good</title></programme>'
    + '<programme start="20261022140000" stop="20261022150000" channel="a"><title>Tail</title>';
  const r = parse(xml.split(''));
  assert.deepEqual(r.listings.a.map((p) => p.title), ['Good']);
  assert.deepEqual(parse([xml]), r);
});

test('channel list is bounded: names capped at 4 per channel', () => {
  const names = Array.from({ length: 8 }, (_, i) => `<display-name>N${i}</display-name>`).join('');
  const r = parse([`<channel id="a">${names}</channel><channel id="a"><display-name>More</display-name></channel>`]);
  assert.deepEqual(r.channels.a.names, ['N0', 'N1', 'N2', 'N3']);
  assert.equal(X.MAX_CHANNELS, 20000);
});

function streamOf(buf, pieces) {
  let i = 0;
  const parts = chunked(buf.toString('latin1'), [pieces]).map((s) => new Uint8Array(Buffer.from(s, 'latin1')));
  return new ReadableStream({ pull(c) { if (i < parts.length) c.enqueue(parts[i++]); else c.close(); } });
}

test('loadFromStream reads plain UTF-8 bytes split inside multi-byte characters', async () => {
  const r = plain(await X.loadFromStream(streamOf(Buffer.from(DOC, 'utf8'), 1)));
  assert.deepEqual(r, parse([DOC]));
});

test('loadFromStream auto-detects gzip (Blob stream and tiny first chunk)', async () => {
  const gz = zlib.gzipSync(Buffer.from(DOC, 'utf8'));
  const fromBlob = plain(await X.loadFromStream(new Blob([gz]).stream(), { wanted: (id) => id === 'bbc1.uk' }));
  assert.deepEqual(Object.keys(fromBlob.listings), ['bbc1.uk']);
  assert.equal(fromBlob.listings['bbc1.uk'][0].title, 'News <Live> "Now" \'x\'');
  const tiny = plain(await X.loadFromStream(streamOf(gz, 1)));
  assert.deepEqual(tiny, parse([DOC]));
});

test('loadFromStream on an empty stream returns an empty result', async () => {
  const r = plain(await X.loadFromStream(new Blob([]).stream()));
  assert.deepEqual(r, { channels: {}, listings: {} });
});

test('matchChannels: exact epg id (case-insensitive) wins over name', () => {
  const xml = { 'BBC1.uk': { names: ['Something Else'] }, 'other': { names: ['BBC One'] } };
  assert.deepEqual(plain(X.matchChannels([{ sid: 1, name: 'BBC One', epg: 'bbc1.UK' }], xml)), { 1: 'BBC1.uk' });
});

test('matchChannels: names with prefixes, brackets and quality tags', () => {
  const xml = {
    'sky.sports.main': { names: ['Sky Sports Main Event'] },
    'skyplus': { names: ['Sky Sports+'] },
    'canal': { names: ['Canal+ Sport 4K'] },
    'bein': { names: ['beIN Sports 1'] },
  };
  const provider = [
    { sid: 1, name: 'UK| Sky Sports Main Event FHD', epg: '' },
    { sid: 2, name: 'UEFA-UK| SKY SPORTS + (backup) HD', epg: 'unknown.id' },
    { sid: 3, name: 'FR: Canal+ Sport UHD', epg: '' },
    { sid: 4, name: 'AR | beIN Sports 1 HEVC 50FPS', epg: '' },
    { sid: 5, name: 'US| beIN Sports 1 [RAW]', epg: '' },
    { sid: 6, name: 'Nothing Like It', epg: '' },
    { sid: 7, name: 'UK| 4', epg: '' }, // too few letters
  ];
  assert.deepEqual(plain(X.matchChannels(provider, xml)), { 1: 'sky.sports.main', 2: 'skyplus', 3: 'canal', 4: 'bein', 5: 'bein' });
});

test('matchChannels: ambiguous names and East/West/+1 variants do not match', () => {
  const xml = {
    'hbo.east': { names: ['HBO East'] },
    'hbo.west': { names: ['HBO West'] },
    'cnn.a': { names: ['CNN'] },
    'cnn.b': { names: ['CNN HD'] },
    'e4': { names: ['E4 Extra'] },
    'e4p1': { names: ['E4 Extra +1'] },
  };
  const provider = [
    { sid: 'a', name: 'US| HBO EAST', epg: '' },
    { sid: 'b', name: 'US| HBO West HD', epg: '' },
    { sid: 'c', name: 'US| HBO Pacific', epg: '' },
    { sid: 'd', name: 'CNN', epg: '' },
    { sid: 'e', name: 'UK| E4 Extra+1', epg: '' },
    { sid: 'f', name: 'UK| E4 Extra HD', epg: '' },
  ];
  assert.deepEqual(plain(X.matchChannels(provider, xml)), { a: 'hbo.east', b: 'hbo.west', e: 'e4p1', f: 'e4' });
  assert.notEqual(X.nameKey('HBO East'), X.nameKey('HBO West'));
  assert.equal(X.nameKey('UK| Sky One +1 (HD)'), 'SKY ONE PLUS 1');
});

test('matchChannels tolerates bad input', () => {
  assert.deepEqual(plain(X.matchChannels(null, null)), {});
  assert.deepEqual(plain(X.matchChannels([null, { name: 'x' }], { a: {} })), {});
});
