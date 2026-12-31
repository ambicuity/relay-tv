'use strict';
// HDR / Dolby Vision flagging (shell/hdr.js): probe output, catalog names, get_vod_info, display
// capability, and that the renderer rules agree with desktop/media.cjs on the same ffprobe samples.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { loadUmd } = require('./load-umd.cjs');

const H = loadUmd('hdr.js');
const { STRINGS, SUPPORTED } = loadUmd('i18n.js', { Intl });

const hevc = (extra) => ({ index: 0, codec_type: 'video', codec_name: 'hevc', pix_fmt: 'yuv420p10le', width: 3840, height: 2160, ...extra });
const SAMPLES = {
  'Dolby Vision': { streams: [hevc({ color_transfer: 'smpte2084', side_data_list: [{ side_data_type: 'DOVI configuration record', dv_profile: 8 }] })] },
  'Dolby Vision (dvhe tag)': { streams: [hevc({ codec_tag_string: 'dvhe' })] },
  'HDR10+': { streams: [hevc({ color_transfer: 'smpte2084' })], frames: [{ media_type: 'video', stream_index: 0, side_data_list: [{ side_data_type: 'HDR Dynamic Metadata SMPTE2094-40 (HDR10+)' }] }] },
  HDR10: { streams: [hevc({ color_transfer: 'smpte2084', color_primaries: 'bt2020' })] },
  HLG: { streams: [hevc({ color_transfer: 'arib-std-b67' })] },
  SDR: { streams: [{ index: 0, codec_type: 'video', codec_name: 'h264', pix_fmt: 'yuv420p', color_transfer: 'bt709' }] },
  'cover art first': { streams: [{ index: 0, codec_type: 'video', codec_name: 'png', disposition: { attached_pic: 1 } }, hevc({ index: 1, color_transfer: 'arib-std-b67' })] },
};
const EXPECTED = { 'Dolby Vision': 'Dolby Vision', 'Dolby Vision (dvhe tag)': 'Dolby Vision', 'HDR10+': 'HDR10+', HDR10: 'HDR10', HLG: 'HLG', SDR: '', 'cover art first': 'HLG' };

function mediaModule() {
  const source = fs.readFileSync(path.join(__dirname, '../../desktop/media.cjs'), 'utf8');
  const m = { exports: {} };
  vm.runInNewContext(source, { require: (id) => (id === './tool-process.cjs' ? {} : id === 'ffmpeg-static' ? '/bin/ffmpeg' : id === 'ffprobe-static' ? { path: '/bin/ffprobe' } : require(id)), module: m, console, Buffer, Promise, setTimeout, clearTimeout, Map, JSON, process, __dirname }, { filename: 'media.cjs' });
  return m.exports;
}

test('fromProbe reads raw ffprobe JSON for every format, and the desktop parser agrees', () => {
  const media = mediaModule();
  for (const [name, sample] of Object.entries(SAMPLES)) {
    assert.equal(H.fromProbe(sample), EXPECTED[name], 'raw ' + name);
    const parsed = media.parseProbe(JSON.stringify(sample));
    assert.equal(parsed.hdr, EXPECTED[name], 'media.cjs ' + name);
    assert.equal(H.fromProbe(parsed), EXPECTED[name], 'parsed ' + name);
    assert.equal(H.fromProbe({ video: parsed.video }), EXPECTED[name], 'IPC shape (video only) ' + name);
  }
});

test('fromProbe accepts bare color fields and rejects junk', () => {
  assert.equal(H.fromProbe({ colorTransfer: 'smpte2084' }), 'HDR10');
  assert.equal(H.fromProbe({ video: { color_transfer: 'arib-std-b67' } }), 'HLG');
  assert.equal(H.fromProbe({ hdr: 'dv' }), 'Dolby Vision');
  assert.equal(H.fromProbe({ hdr: 'nonsense' }), '');
  for (const v of [null, undefined, 0, 'HDR10', [], {}]) assert.equal(H.fromProbe(v), '', String(v));
});

test('fromTitle finds provider markers on word boundaries', () => {
  const cases = {
    'Dune: Part Two (2024) 4K DV': 'Dolby Vision', 'Oppenheimer [Dolby Vision]': 'Dolby Vision', 'Dune.2021.2160p.DoVi.HDR10': 'Dolby Vision', 'Barbie DOLBY-VISION': 'Dolby Vision',
    'The Batman 4K HDR DV': 'Dolby Vision', 'Planet Earth III HDR10+': 'HDR10+', 'Avatar HDR10 Plus': 'HDR10+', 'Top Gun Maverick UHD HDR10': 'HDR10',
    'Arrival 4K HDR': 'HDR10', 'Blue Planet (HDR-10)': 'HDR10', 'BBC One HLG': 'HLG', 'Wimbledon UHD (HLG)': 'HLG', 'Nature hdr10': 'HDR10',
  };
  for (const [name, flag] of Object.entries(cases)) assert.equal(H.fromTitle(name), flag, name);
});

test('fromTitle does not flag DVD, DVB, DVR, Dvorak, HDRip, HDTV, SDR or plain titles', () => {
  for (const name of ['Classic Movie (DVD)', 'DVDRip Collection', 'Sky DVB-T2', 'DVR Recording', 'Dvorak Symphony No. 9', 'Concert HDRip', 'News HDTV', 'Movie 1080p SDR', 'The Advent of Davids', 'ADV Films', 'HDR', 'Shadrach', 'Childhood', '', null, undefined, 42]) {
    const want = name === 'HDR' ? 'HDR10' : '';
    assert.equal(H.fromTitle(name), want, String(name));
  }
});

test('fromVodInfo prefers the stream facts of get_vod_info over the name', () => {
  assert.equal(H.fromVodInfo({ info: { name: 'Film 4K', video: { codec_name: 'hevc', color_transfer: 'smpte2084' } } }), 'HDR10');
  assert.equal(H.fromVodInfo({ info: { name: 'Film HDR10', video: { codec_name: 'hevc', color_transfer: 'arib-std-b67' } } }), 'HLG');
  assert.equal(H.fromVodInfo({ info: { name: 'Film', video: { codec_tag_string: 'dvh1' } } }), 'Dolby Vision');
  assert.equal(H.fromVodInfo({ info: { name: 'Film 4K DV', video: { codec_name: 'hevc' } } }), 'Dolby Vision', 'name fallback');
  assert.equal(H.fromVodInfo({ info: {}, movie_data: { name: 'Film HLG' } }), 'HLG');
  assert.equal(H.fromVodInfo({ name: 'Parsed details HDR10+', videoCodec: 'hevc' }), 'HDR10+', 'the shell parsed info shape');
  assert.equal(H.fromVodInfo({ colorTransfer: 'smpte2084' }), 'HDR10');
  assert.equal(H.fromVodInfo({ info: { name: 'Plain DVD', video: { color_transfer: 'bt709' } } }), '');
  for (const v of [null, undefined, 'x', 7]) assert.equal(H.fromVodInfo(v), '');
});

test('label normalises spellings; isHdr follows it', () => {
  const cases = { DV: 'Dolby Vision', 'dolby vision': 'Dolby Vision', 'HDR10+': 'HDR10+', hdr10plus: 'HDR10+', 'HDR-10': 'HDR10', pq: 'HDR10', smpte2084: 'HDR10', hlg: 'HLG', 'arib-std-b67': 'HLG', '': '', sdr: '', DVD: '' };
  for (const [input, flag] of Object.entries(cases)) assert.equal(H.label(input), flag, input);
  assert.equal(H.isHdr('HLG'), true); assert.equal(H.isHdr(''), false);
  assert.deepEqual([...H.FLAGS], ['Dolby Vision', 'HDR10+', 'HDR10', 'HLG']);
  assert.equal(H.SDR_LABEL, 'SDR');
});

test('displaySupportsHdr asks matchMedia for (dynamic-range: high) and never throws', () => {
  const queries = [];
  const win = (matches) => ({ matchMedia: (q) => { queries.push(q); return { matches }; } });
  assert.equal(H.displaySupportsHdr(win(true)), true);
  assert.equal(H.displaySupportsHdr(win(false)), false);
  assert.deepEqual(queries, ['(dynamic-range: high)', '(dynamic-range: high)']);
  assert.equal(H.displaySupportsHdr({ matchMedia() { throw new Error('no'); } }), false);
  assert.equal(H.displaySupportsHdr({}), false);
});

test('installs window.RelayHdr when loaded as a page script', () => {
  const ctx = vm.createContext({});
  ctx.globalThis = ctx;
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../../shell/hdr.js'), 'utf8'), ctx);
  assert.equal(typeof ctx.RelayHdr.fromTitle, 'function');
  assert.equal(ctx.RelayHdr.fromTitle('X 4K DV'), 'Dolby Vision');
});

test('HDR strings exist in all languages and the shell call sites use the table defaults', () => {
  const keys = ['p.info.dynamicRange', 'p.info.hdrFromTitle', 'p.info.toneMapped'];
  for (const key of keys) for (const code of SUPPORTED) assert.ok(STRINGS[key] && STRINGS[key][code], key + ' ' + code);
  for (const code of SUPPORTED) assert.match(STRINGS['p.info.toneMapped'][code], /\{format\}/);
  // catalog-ui.js is not part of the generic i18n scan; check its defaults here.
  for (const file of ['catalog-ui.js', 'player-ui.js']) {
    const src = fs.readFileSync(path.join(__dirname, '../../shell', file), 'utf8');
    const found = [...src.matchAll(/\btr\('(p\.info\.(?:dynamicRange|hdrFromTitle|toneMapped))',\s*'((?:[^'\\]|\\.)*)'/g)];
    assert.ok(found.length >= (file === 'catalog-ui.js' ? 2 : 3), file + ' uses the HDR strings');
    for (const m of found) assert.equal(STRINGS[m[1]].en, m[2], file + ': ' + m[1]);
  }
});
