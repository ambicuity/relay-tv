'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const source = fs.readFileSync(path.join(__dirname, '../../desktop/media.cjs'), 'utf8');

const PROBE = { format: { duration: '6702.5', format_name: 'matroska,webm' }, streams: [
  { index: 0, codec_type: 'video', codec_name: 'hevc', profile: 'Main 10', width: 3840, height: 1600 },
  { index: 1, codec_type: 'audio', codec_name: 'aac', channels: 6, tags: { language: 'eng', title: 'English 5.1' } },
  { index: 2, codec_type: 'audio', codec_name: 'ac3', channels: 6, tags: { language: 'fra' } },
  { index: 3, codec_type: 'subtitle', codec_name: 'subrip', tags: { language: 'eng' } },
] };

function fixture(options = {}) {
  const spawned = [];
  function spawn(bin, args) {
    const child = new EventEmitter();
    child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.kill = () => { child.killed = true; child.emit('close', null, 'SIGKILL'); };
    spawned.push({ bin, args, child });
    setImmediate(() => {
      if (/ffprobe/.test(bin)) { child.stdout.end(JSON.stringify(options.probe || PROBE)); child.emit('close', 0); }
      else { child.stdout.write(Buffer.from('ts-bytes')); }
    });
    return child;
  }
  const module = { exports: {} };
  vm.runInNewContext(source, { require: (id) => id === './tool-process.cjs' ? { spawnTool: spawn } : id === 'ffmpeg-static' ? '/bin/ffmpeg' : id === 'ffprobe-static' ? { path: '/bin/ffprobe' } : require(id), module, console, Buffer, Promise, setTimeout, clearTimeout, Map, JSON, process, __dirname }, { filename: 'media.cjs' });
  return { media: module.exports, spawned };
}

test('probe reports duration, video codec and the real audio tracks, cached per URL', async () => {
  const { media, spawned } = fixture();
  const info = await media.probe('http://p.test/movie/u/p/1.mkv');
  assert.equal(info.duration, 6702.5);
  assert.equal(info.container, 'matroska,webm');
  assert.equal(JSON.stringify(info.video), JSON.stringify({ codec: 'hevc', profile: 'Main 10', width: 3840, height: 1600, fps: 0, fieldOrder: '', interlaced: false, hdr: '', colorTransfer: '', colorPrimaries: '', bitDepth: 0 }));
  assert.equal(info.hdr, '', 'no transfer function reported: not flagged as HDR');
  assert.equal(info.bitrate, 0);
  assert.equal(JSON.stringify(info.audio), JSON.stringify([{ index: 0, codec: 'aac', channels: 6, lang: 'eng', label: 'English 5.1' }, { index: 1, codec: 'ac3', channels: 6, lang: 'fra', label: 'Français · AC3 5.1' }]));
  await media.probe('http://p.test/movie/u/p/1.mkv');
  assert.equal(spawned.filter((s) => /ffprobe/.test(s.bin)).length, 1, 'probe results are cached');
  assert.ok(spawned[0].args.includes('-user_agent'), 'the provider sees the player user agent');
  assert.doesNotMatch(JSON.stringify(info), /u\/p/, 'probe results never echo credentials');
});

test('playback plan: natively decodable media is passed through; unsupported audio or a chosen track is remuxed', () => {
  const { media } = fixture();
  const info = { duration: 100, container: 'matroska,webm', video: { codec: 'h264' }, audio: [{ index: 0, codec: 'aac', channels: 2, lang: 'eng' }, { index: 1, codec: 'ac3', channels: 6, lang: 'fra' }] };
  assert.equal(JSON.stringify(media.plan(info, {})), JSON.stringify({ mode: 'direct', audio: 0 }));
  assert.equal(JSON.stringify(media.plan(info, { audio: 1 })), JSON.stringify({ mode: 'remux', audio: 1, reason: 'unsupported-audio' }));
  assert.equal(JSON.stringify(media.plan({ ...info, audio: [info.audio[1]] }, {})), JSON.stringify({ mode: 'remux', audio: 0, reason: 'unsupported-audio' }));
  assert.equal(JSON.stringify(media.plan(info, { audio: 0 })), JSON.stringify({ mode: 'direct', audio: 0 }));
  assert.equal(JSON.stringify(media.plan({ ...info, audio: [info.audio[0], { index: 1, codec: 'aac', channels: 2, lang: 'spa' }] }, { audio: 1 })), JSON.stringify({ mode: 'remux', audio: 1, reason: 'track-selection' }));
  assert.equal(JSON.stringify(media.plan({ ...info, video: { codec: 'mpeg2video' } }, {})), JSON.stringify({ mode: 'transcode', audio: 0, reason: 'unsupported-video' }));
});

test('ffmpeg arguments remux to fragmented MP4 for VOD (with a start offset) and MPEG-TS for live, re-encoding only what the browser cannot play', () => {
  const { media } = fixture();
  const vod = media.ffmpegArgs('http://p.test/movie/u/p/1.mkv', { mode: 'remux', audio: 1 }, { kind: 'movie', start: 120 });
  assert.ok(vod.join(' ').includes('-ss 120 -i http://p.test/movie/u/p/1.mkv'));
  assert.ok(vod.join(' ').includes('-map 0:v:0 -map 0:a:1'));
  assert.ok(vod.join(' ').includes('-c:v copy -c:a aac -ac 2'));
  assert.ok(vod.join(' ').includes('-f mp4') && /frag_keyframe\+empty_moov\+default_base_moof/.test(vod.join(' ')));
  assert.equal(vod.at(-1), 'pipe:1');
  const live = media.ffmpegArgs('http://p.test/live/u/p/9.ts', { mode: 'remux', audio: 0 }, { kind: 'live' });
  assert.ok(live.join(' ').includes('-f mpegts'));
  assert.ok(!live.join(' ').includes('-ss'));
  const transcode = media.ffmpegArgs('http://p.test/live/u/p/9.ts', { mode: 'transcode', audio: 0 }, { kind: 'live' });
  assert.ok(/-c:v (h264_videotoolbox|libx264)/.test(transcode.join(' ')));
});

test('open starts ffmpeg, streams its output and kills it when the consumer aborts', async () => {
  const { media, spawned } = fixture();
  const controller = new AbortController();
  const stream = media.open('http://p.test/live/u/p/9.ts', { mode: 'remux', audio: 0 }, { kind: 'live', signal: controller.signal });
  const chunk = await new Promise((resolve) => stream.once('data', resolve));
  assert.equal(chunk.toString(), 'ts-bytes');
  controller.abort();
  assert.equal(spawned.at(-1).child.killed, true);
});

test('probe lists subtitle tracks and ffmpeg can extract one as WebVTT', async () => {
  const { media } = fixture();
  const info = await media.probe('http://p.test/movie/u/p/2.mkv');
  assert.equal(JSON.stringify(info.subtitles), JSON.stringify([{ index: 0, codec: 'subrip', lang: 'eng', label: 'English' }]));
  const args = media.subtitleArgs('http://p.test/movie/u/p/2.mkv', 0);
  assert.ok(args.join(' ').includes('-map 0:s:0'));
  assert.ok(args.join(' ').includes('-f webvtt'));
  assert.equal(args.at(-1), 'pipe:1');
});

test('teeProbe passes the stream through untouched, writes its head to a temp file and probes that file (no second connection)', async () => {
  const { media, spawned } = fixture();
  const { Readable } = require('node:stream');
  const chunks = [Buffer.alloc(300_000, 1), Buffer.alloc(300_000, 2), Buffer.alloc(300_000, 3)];
  const tee = media.teeProbe(Readable.from(chunks), 'http://p.test/movie/u/p/3.mkv', { headBytes: 500_000 });
  const received = [];
  for await (const c of tee.stream) received.push(c);
  assert.equal(Buffer.concat(received).length, 900_000, 'the browser gets every byte');
  const info = await tee.info;
  assert.equal(info.duration, 6702.5);
  const probe = spawned.find((s) => /ffprobe/.test(s.bin));
  assert.ok(probe, 'ffprobe ran');
  assert.match(probe.args.at(-1), /\.relay-probe/, 'ffprobe reads the local head file, not the URL');
  assert.ok(!probe.args.includes('http://p.test/movie/u/p/3.mkv'));
  const cached = await media.probe('http://p.test/movie/u/p/3.mkv');
  assert.equal(cached.duration, 6702.5, 'the result is cached under the stream URL');
  assert.equal(spawned.filter((s) => /ffprobe/.test(s.bin)).length, 1, 'no extra probe for the cached URL');
});

test('probe reports frame rate, interlacing and bitrate; the plan deinterlaces by transcoding when asked', async () => {
  const probe = { format: { duration: '10', format_name: 'mpegts', bit_rate: '4000000' }, streams: [
    { index: 0, codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080, r_frame_rate: '25/1', field_order: 'tt' },
    { index: 1, codec_type: 'audio', codec_name: 'aac', channels: 2, tags: { language: 'eng' } },
  ] };
  const { media } = fixture({ probe });
  const info = await media.probe('http://p.test/live/u/p/7.ts');
  assert.equal(info.video.fps, 25); assert.equal(info.video.interlaced, true); assert.equal(info.video.fieldOrder, 'tt'); assert.equal(info.bitrate, 4000000);
  assert.equal(JSON.stringify(media.plan(info, {})), JSON.stringify({ mode: 'direct', audio: 0 }), 'interlaced video still plays directly unless deinterlacing is requested');
  assert.equal(JSON.stringify(media.plan(info, { deinterlace: true })), JSON.stringify({ mode: 'transcode', audio: 0, reason: 'deinterlace', deinterlace: true }));
  assert.equal(JSON.stringify(media.plan({ ...info, video: { ...info.video, codec: 'mpeg2video' } }, { deinterlace: true })), JSON.stringify({ mode: 'transcode', audio: 0, reason: 'unsupported-video', deinterlace: true }));
  const args = media.ffmpegArgs('http://p.test/live/u/p/7.ts', { mode: 'transcode', audio: 0, deinterlace: true }, { kind: 'live' });
  assert.ok(/-vf yadif/.test(args.join(' ')), 'the deinterlace filter is applied');
  const plain = media.ffmpegArgs('http://p.test/live/u/p/7.ts', { mode: 'transcode', audio: 0 }, { kind: 'live' });
  assert.ok(!/yadif/.test(plain.join(' ')));
  const copy = media.ffmpegArgs('http://p.test/live/u/p/7.ts', { mode: 'remux', audio: 0, deinterlace: true }, { kind: 'live' });
  assert.ok(!/yadif/.test(copy.join(' ')), 'a copied video stream cannot be filtered');
});

test('embedded cover art is never mistaken for the programme picture', async () => {
  // Panels often store a PNG/MJPEG poster as the first "video" stream (seen on real titles).
  const probe = { format: { duration: '2520', format_name: 'mov,mp4,m4a,3gp,3g2,mj2' }, streams: [
    { index: 0, codec_type: 'video', codec_name: 'png', width: 3840, height: 2160, disposition: { attached_pic: 1 } },
    { index: 1, codec_type: 'video', codec_name: 'h264', width: 1280, height: 720 },
    { index: 2, codec_type: 'audio', codec_name: 'eac3', channels: 6 },
  ] };
  const { media, spawned } = fixture({ probe });
  const info = await media.probe('https://provider.test/series/u/p/9.mp4');
  assert.equal(info.video.codec, 'h264');
  assert.equal(info.video.height, 720);
  assert.equal(info.coverArt, true);
  const decision = media.plan(info, {});
  assert.equal(decision.mode, 'remux', 'no transcode of the poster');
  assert.equal(decision.video, 1);
  media.open('https://provider.test/series/u/p/9.mp4', decision, { kind: 'series' });
  const args = spawned.at(-1).args;
  assert.equal(args[args.indexOf('-map') + 1], '0:v:1', 'ffmpeg maps the real picture, not the poster');
  const plain = fixture().media;
  const clean = plain.plan(await plain.probe('https://provider.test/movie/u/p/1.mkv'), {});
  assert.equal(clean.video, undefined, 'files without cover art keep the default mapping');
});

// ---- HDR / Dolby Vision ------------------------------------------------------------------------
const hevc = (extra) => ({ index: 0, codec_type: 'video', codec_name: 'hevc', profile: 'Main 10', width: 3840, height: 2160, pix_fmt: 'yuv420p10le', color_primaries: 'bt2020', ...extra });
const parse = (data) => fixture().media.parseProbe(JSON.stringify({ format: { duration: '10' }, ...data }));

test('parseProbe flags HDR10 (PQ), HLG and SDR from the transfer function, with primaries and bit depth', () => {
  const pq = parse({ streams: [hevc({ color_transfer: 'smpte2084' })] });
  assert.equal(pq.hdr, 'HDR10'); assert.equal(pq.colorTransfer, 'smpte2084'); assert.equal(pq.colorPrimaries, 'bt2020'); assert.equal(pq.bitDepth, 10);
  assert.equal(pq.video.hdr, 'HDR10', 'the flag travels inside `video` (the object the IPC layer forwards)');
  assert.equal(parse({ streams: [hevc({ color_transfer: 'arib-std-b67' })] }).hdr, 'HLG');
  const sdr = parse({ streams: [{ index: 0, codec_type: 'video', codec_name: 'h264', pix_fmt: 'yuv420p', color_transfer: 'bt709', color_primaries: 'bt709' }] });
  assert.equal(sdr.hdr, ''); assert.equal(sdr.bitDepth, 8); assert.equal(sdr.colorTransfer, 'bt709');
  assert.equal(parse({ streams: [hevc({ color_transfer: 'unknown', color_primaries: 'unknown' })] }).colorTransfer, '', 'ffprobe "unknown" is not reported');
  assert.equal(parse({ streams: [hevc({ bits_per_raw_sample: '12', pix_fmt: 'yuv420p12le' })] }).bitDepth, 12);
  const none = parse({ streams: [{ index: 0, codec_type: 'audio', codec_name: 'aac', channels: 2 }] });
  assert.equal(none.hdr, ''); assert.equal(none.video, null); assert.equal(none.bitDepth, 0);
});

test('parseProbe flags Dolby Vision from the DOVI record or the dvh1/dvhe/dav1 sample entry, ahead of the HDR10 base layer', () => {
  const dovi = parse({ streams: [hevc({ color_transfer: 'smpte2084', side_data_list: [{ side_data_type: 'DOVI configuration record', dv_profile: 8, dv_bl_signal_compatibility_id: 1 }] })] });
  assert.equal(dovi.hdr, 'Dolby Vision');
  for (const tag of ['dvh1', 'dvhe', 'dav1']) assert.equal(parse({ streams: [hevc({ codec_tag_string: tag })] }).hdr, 'Dolby Vision', tag);
  assert.equal(parse({ streams: [hevc({ codec_tag_string: 'hvc1', color_transfer: 'smpte2084' })] }).hdr, 'HDR10');
});

test('parseProbe flags HDR10+ from SMPTE 2094-40 frame side data of the programme stream only', () => {
  const frames = [{ media_type: 'video', stream_index: 0, side_data_list: [{ side_data_type: 'Mastering display metadata' }, { side_data_type: 'HDR Dynamic Metadata SMPTE2094-40 (HDR10+)' }] }];
  assert.equal(parse({ streams: [hevc({ color_transfer: 'smpte2084' })], frames }).hdr, 'HDR10+');
  // Metadata on another stream (cover art at index 0, picture at index 1) does not count.
  const cover = { index: 0, codec_type: 'video', codec_name: 'png', disposition: { attached_pic: 1 } };
  assert.equal(parse({ streams: [cover, hevc({ index: 1, color_transfer: 'smpte2084' })], frames }).hdr, 'HDR10');
  assert.equal(parse({ streams: [hevc({ color_transfer: 'smpte2084' })], frames: [{ media_type: 'video', stream_index: 0, side_data_list: [{ side_data_type: 'Mastering display metadata' }] }] }).hdr, 'HDR10');
});

test('probe arguments list stream/format and the side data of the first few frames only', () => {
  const args = fixture().media.probeArgs('/tmp/x');
  const j = args.join(' ');
  assert.ok(j.includes('-show_streams') && j.includes('-show_format'));
  assert.ok(j.includes('-show_entries frame=stream_index,media_type:frame_side_data_list'), j);
  assert.match(j, /-read_intervals %\+#\d+ /);
  assert.equal(args.at(-1), '/tmp/x');
});

// Real media: tiny clips made with Homebrew ffmpeg (libx265), probed by the app's own probe() with
// the bundled ffprobe-static. Skipped when that ffmpeg is not installed.
const { execFileSync } = require('node:child_process');
const os = require('node:os');
const FFMPEG = '/opt/homebrew/bin/ffmpeg';
function hasX265() { try { return /libx265/.test(execFileSync(FFMPEG, ['-hide_banner', '-encoders'], { encoding: 'utf8' })); } catch { return false; } }
const REAL = hasX265();
const MASTER = 'master-display=G(13250,34500)B(7500,3000)R(34000,16000)WP(15635,16450)L(10000000,1):max-cll=1000,400';
function clip(dir, name, video) {
  const out = path.join(dir, name);
  execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:d=1:r=10', '-f', 'lavfi', '-i', 'sine=d=1', ...video, '-c:a', 'aac', '-shortest', out]);
  return out;
}
test('real clips: the bundled ffprobe flags HDR10, HLG, Dolby Vision (dvh1) and SDR', { skip: REAL ? false : 'Homebrew ffmpeg with libx265 not found' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-hdr-'));
  try {
    const x265 = (transfer, extra = '') => ['-c:v', 'libx265', '-pix_fmt', 'yuv420p10le', '-x265-params', `log-level=error:keyint=10:colorprim=bt2020:transfer=${transfer}:colormatrix=bt2020nc${extra}`, '-color_trc', transfer, '-color_primaries', 'bt2020', '-colorspace', 'bt2020nc'];
    const hdr10 = clip(dir, 'hdr10.mp4', [...x265('smpte2084', ':' + MASTER), '-tag:v', 'hvc1']);
    const hlg = clip(dir, 'hlg.ts', x265('arib-std-b67'));
    const dv = clip(dir, 'dv.mp4', [...x265('smpte2084'), '-tag:v', 'dvh1', '-strict', 'unofficial']);
    const sdr = clip(dir, 'sdr.mp4', ['-c:v', 'libx264', '-pix_fmt', 'yuv420p']);
    const media = require('../../desktop/media.cjs');
    const a = await media.probe(hdr10);
    assert.equal(a.hdr, 'HDR10'); assert.equal(a.colorTransfer, 'smpte2084'); assert.equal(a.colorPrimaries, 'bt2020'); assert.equal(a.bitDepth, 10);
    assert.equal(a.video.codec, 'hevc'); assert.equal(a.audio.length, 1, 'frame probing does not hide the audio track');
    assert.ok(a.duration > 0.5, 'duration still comes from the whole file');
    const b = await media.probe(hlg);
    assert.equal(b.hdr, 'HLG'); assert.equal(b.container, 'mpegts');
    assert.equal((await media.probe(dv)).hdr, 'Dolby Vision');
    const c = await media.probe(sdr);
    assert.equal(c.hdr, ''); assert.equal(c.bitDepth, 8);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
