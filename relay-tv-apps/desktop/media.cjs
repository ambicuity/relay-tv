// Media engine helpers (Electron main process): ffprobe discovers the real tracks of a stream,
// `plan` decides whether Chromium can play it as-is, and ffmpeg remuxes/transcodes through a pipe
// when it cannot (unsupported audio such as AC3/E-AC3/DTS, a chosen audio track, or MPEG-2 video).
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PassThrough } = require('node:stream');
const { spawnTool } = require('./tool-process.cjs');
// The Mac App Store version brings its own tools (packaging/media-binaries.cjs).
const STORE_TOOLS = path.join(__dirname, 'media');
const isBundled = fs.existsSync(path.join(STORE_TOOLS, 'ffmpeg'));
const ffmpegPath = isBundled ? path.join(STORE_TOOLS, 'ffmpeg') : require('ffmpeg-static');
const ffprobePath = isBundled ? path.join(STORE_TOOLS, 'ffprobe') : require('ffprobe-static').path;

const USER_AGENT = 'RelayTV/2.0 (Macintosh)';
const PROBE_TIMEOUT_MS = 25_000;
const PROBE_CACHE_LIMIT = 200;
// What Chromium (with Electron's proprietary codecs, on macOS) decodes natively.
const NATIVE_AUDIO = ['aac', 'mp3', 'opus', 'vorbis', 'flac', 'pcm_s16le'];
const NATIVE_VIDEO = ['h264', 'hevc', 'vp8', 'vp9', 'av1'];
const LANGUAGE_NAMES = { eng: 'English', en: 'English', fra: 'Français', fre: 'Français', fr: 'Français', spa: 'Español', es: 'Español', deu: 'Deutsch', ger: 'Deutsch', ita: 'Italiano', por: 'Português', ara: 'العربية', tur: 'Türkçe', rus: 'Русский', hin: 'हिन्दी', nld: 'Nederlands', dut: 'Nederlands', pol: 'Polski', jpn: '日本語', kor: '한국어', zho: '中文', chi: '中文' };

function run(bin, args, { signal, timeout } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawnTool(bin, args);
    const out = [], err = [];
    const timer = timeout ? setTimeout(() => { child.kill(); reject(new Error('The media probe timed out.')); }, timeout) : null;
    const onAbort = () => child.kill();
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    child.stdout.on('data', (d) => out.push(d));
    child.stderr.on('data', (d) => err.push(d));
    child.on('error', (e) => { if (timer) clearTimeout(timer); reject(e); });
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      if (code === 0) resolve(Buffer.concat(out).toString('utf8'));
      else reject(new Error(`The media probe failed (${code}): ${Buffer.concat(err).toString('utf8').trim().split('\n').pop() || 'no details'}`));
    });
  });
}

// Text subtitle codecs ffmpeg can turn into WebVTT for the <track> element (bitmap subtitles cannot).
const TEXT_SUBTITLES = ['subrip', 'ass', 'ssa', 'webvtt', 'mov_text', 'text'];
function subtitleLabel(stream, index) {
  const lang = String(stream.tags?.language || '').toLowerCase();
  const title = String(stream.tags?.title || '').trim();
  return title || LANGUAGE_NAMES[lang] || (lang && lang !== 'und' ? lang.toUpperCase() : 'Subtitles ' + (index + 1));
}
function trackLabel(stream) {
  const lang = String(stream.tags?.language || '').toLowerCase();
  const title = String(stream.tags?.title || '').trim();
  if (title) return title;
  const parts = [LANGUAGE_NAMES[lang] || (lang && lang !== 'und' ? lang.toUpperCase() : 'Original')];
  const codec = String(stream.codec_name || '').toUpperCase();
  const channels = Number(stream.channels) || 0;
  const layout = channels >= 6 ? '5.1' : channels === 2 ? 'Stereo' : channels === 1 ? 'Mono' : '';
  if (!NATIVE_AUDIO.includes(String(stream.codec_name || '').toLowerCase()) || channels >= 6) parts.push([codec, layout].filter(Boolean).join(' '));
  return parts.join(' · ');
}
// ffprobe reports frame rates as fractions ("25/1", "30000/1001").
function frameRate(stream) {
  for (const key of ['r_frame_rate', 'avg_frame_rate']) {
    const m = /^(\d+)\/(\d+)$/.exec(String(stream[key] || ''));
    if (m && Number(m[2]) > 0) { const fps = Number(m[1]) / Number(m[2]); if (fps > 0 && fps < 240) return Math.round(fps * 1000) / 1000; }
  }
  return 0;
}
const INTERLACED_FIELD_ORDERS = ['tt', 'bb', 'tb', 'bt'];
// Cover art is stored as an extra "video" stream (an attached picture); it is never the programme.
const IMAGE_CODECS = ['png', 'mjpeg', 'jpeg', 'bmp', 'gif', 'webp', 'tiff'];
const isPicture = (s) => !!(s.disposition && s.disposition.attached_pic) || IMAGE_CODECS.includes(String(s.codec_name || '').toLowerCase());
// Dynamic range of the programme picture. Dolby Vision shows as a DOVI configuration record on the
// stream (or a dvh1/dvhe/dav1 sample entry); HDR10+ only as per-frame SMPTE 2094-40 metadata (the
// first few decoded frames, see probeArgs); HDR10 and HLG by the transfer function (PQ / ARIB B67).
// shell/hdr.js applies the same rules in the renderer (tests/unit/hdr.test.cjs keeps them in step).
const DOLBY_VISION_TAGS = ['dvh1', 'dvhe', 'dav1', 'dva1'];
const sideDataTypes = (list) => (Array.isArray(list) ? list : []).map((d) => String(d?.side_data_type || ''));
function bitDepth(stream) {
  const raw = Number(stream.bits_per_raw_sample);
  if (raw > 0) return raw;
  const fmt = String(stream.pix_fmt || '');
  const m = /(\d{2})(le|be)$/.exec(fmt);
  return m ? Number(m[1]) : fmt ? 8 : 0;
}
function dynamicRange(video, frames) {
  if (!video) return { hdr: '', colorTransfer: '', colorPrimaries: '', bitDepth: 0 };
  const transfer = String(video.color_transfer || '').toLowerCase();
  const primaries = String(video.color_primaries || '').toLowerCase();
  const tag = String(video.codec_tag_string || '').toLowerCase();
  const own = (Array.isArray(frames) ? frames : []).filter((f) => f && (f.media_type === 'video' || f.media_type === undefined) && (f.stream_index === undefined || f.stream_index === video.index));
  const frameSide = own.flatMap((f) => sideDataTypes(f.side_data_list));
  let hdr = '';
  if (sideDataTypes(video.side_data_list).some((t) => /^DOVI configuration record/i.test(t)) || DOLBY_VISION_TAGS.includes(tag)) hdr = 'Dolby Vision';
  else if (frameSide.some((t) => /SMPTE ?2094-40/i.test(t))) hdr = 'HDR10+';
  else if (transfer === 'smpte2084') hdr = 'HDR10';
  else if (transfer === 'arib-std-b67') hdr = 'HLG';
  const known = (v) => (v && v !== 'unknown' && v !== 'reserved' ? v : '');
  return { hdr, colorTransfer: known(transfer), colorPrimaries: known(primaries), bitDepth: bitDepth(video) };
}
function parseProbe(json) {
  const data = JSON.parse(json);
  const streams = Array.isArray(data.streams) ? data.streams : [];
  const videos = streams.filter((s) => s.codec_type === 'video');
  const videoIndex = videos.findIndex((s) => !isPicture(s));
  const video = videoIndex >= 0 ? videos[videoIndex] : null;
  const fieldOrder = video ? String(video.field_order || '').toLowerCase() : '';
  const range = dynamicRange(video, data.frames);
  return {
    duration: Number(data.format?.duration) || 0,
    container: String(data.format?.format_name || ''),
    bitrate: Number(data.format?.bit_rate) || 0,
    coverArt: videos.some(isPicture),
    videoIndex: Math.max(0, videoIndex),
    // The range is repeated inside `video`: that object is what the IPC layer hands the renderer.
    hdr: range.hdr, colorTransfer: range.colorTransfer, colorPrimaries: range.colorPrimaries, bitDepth: range.bitDepth,
    video: video ? { codec: String(video.codec_name || ''), profile: String(video.profile || ''), width: Number(video.width) || 0, height: Number(video.height) || 0, fps: frameRate(video), fieldOrder, interlaced: INTERLACED_FIELD_ORDERS.includes(fieldOrder), ...range } : null,
    audio: streams.filter((s) => s.codec_type === 'audio').map((s, index) => ({ index, codec: String(s.codec_name || '').toLowerCase(), channels: Number(s.channels) || 0, lang: String(s.tags?.language || '').toLowerCase(), label: trackLabel(s) })),
    // Keep the subtitle-stream ordinal before hiding bitmap codecs: ffmpeg's 0:s:N
    // counts every subtitle stream, including those we cannot convert to text.
    subtitles: streams.filter((s) => s.codec_type === 'subtitle').map((s, index) => ({ index, codec: String(s.codec_name || '').toLowerCase(), lang: String(s.tags?.language || '').toLowerCase(), label: subtitleLabel(s, index) })).filter((s) => TEXT_SUBTITLES.includes(s.codec)),
  };
}

const probes = new Map();
function remember(url, pending) {
  if (probes.size >= PROBE_CACHE_LIMIT) probes.delete(probes.keys().next().value);
  probes.set(url, pending);
  return pending;
}
// HDR10+ metadata travels in each frame, not in the stream header: the side data of the first few
// decoded packets is listed too (a handful of frames, a few milliseconds; streams and format are unaffected).
const FRAME_PROBE_PACKETS = 8;
function probeArgs(target) {
  return ['-v', 'error', '-user_agent', USER_AGENT, '-rw_timeout', '15000000', '-analyzeduration', '5000000', '-probesize', '5000000', '-print_format', 'json', '-show_streams', '-show_format',
    '-show_entries', 'frame=stream_index,media_type:frame_side_data_list', '-read_intervals', `%+#${FRAME_PROBE_PACKETS}`, target];
}
const HEAD_BYTES = 6 * 1024 * 1024;
// Pass a stream body through to the player while copying its first megabytes to a temp file; once
// enough has arrived (or the stream ends) ffprobe reads that file. No second provider connection:
// single-connection accounts would refuse one, and the probe would delay playback.
function teeProbe(body, url, { headBytes = HEAD_BYTES } = {}) {
  const file = path.join(os.tmpdir(), `.relay-probe-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  const out = new PassThrough();
  const head = fs.createWriteStream(file);
  let written = 0, done = false, resolveInfo, rejectInfo;
  const info = new Promise((resolve, reject) => { resolveInfo = resolve; rejectInfo = reject; });
  info.catch(() => {});
  const finishHead = () => {
    if (done) return; done = true;
    head.end(() => {
      const pending = run(ffprobePath, probeArgs(file), { timeout: PROBE_TIMEOUT_MS }).then(parseProbe).finally(() => fs.rm(file, { force: true }, () => {}));
      pending.then(resolveInfo, rejectInfo);
    });
  };
  body.on('data', (chunk) => {
    out.write(chunk);
    if (done) return;
    const take = Math.min(chunk.length, headBytes - written);
    if (take > 0) { head.write(chunk.subarray(0, take)); written += take; }
    if (written >= headBytes) finishHead();
  });
  body.on('end', () => { out.end(); finishHead(); });
  body.on('error', (err) => { out.destroy(err); if (!done) { done = true; head.destroy(); fs.rm(file, { force: true }, () => {}); rejectInfo(err); } });
  out.on('close', () => { if (typeof body.destroy === 'function' && !body.destroyed) body.destroy(); if (!done) finishHead(); });
  remember(url, info.then((result) => result));
  info.catch(() => { if (probes.get(url) === undefined) return; probes.delete(url); });
  return { stream: out, info };
}
// `key` names the title when `url` is a temporary local address (the VOD cache's localhost URL).
function probe(url, { signal, key = url } = {}) {
  if (probes.has(key)) return probes.get(key);
  const pending = run(ffprobePath, probeArgs(url), { signal, timeout: PROBE_TIMEOUT_MS }).then(parseProbe).catch((err) => { if (probes.get(key) === pending) probes.delete(key); throw err; });
  return remember(key, pending);
}
function cachedProbe(url) { return probes.get(url) || null; }

// Decides how a stream reaches the <video> element. Deinterlacing needs decoded frames, so it
// always means a transcode (the player only asks for it when the user turned it on, or in Auto
// mode when the probe reported an interlaced picture).
function plan(info, { audio, deinterlace, convert } = {}) {
  const tracks = Array.isArray(info.audio) ? info.audio : [];
  const chosen = Number.isInteger(audio) && tracks[audio] ? audio : 0;
  // `video` is the ordinal of the programme picture among video streams when cover art precedes it.
  const decided = decide(info, tracks, chosen, !!deinterlace);
  // `convert`: the viewer chose FFmpeg for every video (Settings ▸ Playback).
  const decision = convert && decided.mode !== 'transcode' ? { mode: 'transcode', audio: chosen, reason: 'requested' } : decided;
  return info.videoIndex > 0 ? { ...decision, video: info.videoIndex } : decision;
}
function decide(info, tracks, chosen, deinterlace) {
  if (info.video && !NATIVE_VIDEO.includes(String(info.video.codec).toLowerCase())) return { mode: 'transcode', audio: chosen, reason: 'unsupported-video', ...(deinterlace ? { deinterlace: true } : {}) };
  if (deinterlace) return { mode: 'transcode', audio: chosen, reason: 'deinterlace', deinterlace: true };
  const track = tracks[chosen];
  if (track && !NATIVE_AUDIO.includes(track.codec)) return { mode: 'remux', audio: chosen, reason: 'unsupported-audio' };
  if (chosen !== 0) return { mode: 'remux', audio: chosen, reason: 'track-selection' };
  // Chromium may pick the cover picture as the video track; remuxing keeps only the real picture.
  if (info.coverArt) return { mode: 'remux', audio: chosen, reason: 'cover-art' };
  return { mode: 'direct', audio: 0 };
}

/** ffmpeg stops at internet options when the input is a downloaded file. */
function inputOptions(url, options) { return /^https?:/i.test(url) ? ['-user_agent', USER_AGENT, '-rw_timeout', '20000000', ...options] : []; }
function ffmpegArgs(url, decision, { kind, start } = {}) {
  const live = kind === 'live';
  const args = ['-hide_banner', '-loglevel', 'error', ...inputOptions(url, ['-reconnect', '1', '-reconnect_streamed', '1'])];
  if (!live && Number(start) > 0) args.push('-ss', String(Number(start)));
  args.push('-i', url, '-map', `0:v:${Number(decision.video) || 0}`, '-map', `0:a:${decision.audio || 0}`, '-sn', '-dn');
  if (decision.mode === 'transcode') {
    // yadif (one frame per field pair) keeps the source frame rate; 'send_frame' is the cheapest mode.
    if (decision.deinterlace) args.push('-vf', 'yadif=mode=send_frame:parity=auto:deint=all');
    if (process.platform === 'darwin') args.push('-c:v', 'h264_videotoolbox', '-b:v', '6M', '-realtime', '1');
    else args.push('-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency', '-b:v', '6M');
  } else args.push('-c:v', 'copy');
  args.push('-c:a', 'aac', '-ac', '2', '-b:a', '192k');
  if (live) args.push('-f', 'mpegts');
  else args.push('-f', 'mp4', '-movflags', 'frag_keyframe+empty_moov+default_base_moof');
  args.push('pipe:1');
  return args;
}

function subtitleArgs(url, index) {
  // Some containers leave subtitle durations open-ended. Close each decoded
  // subtitle at the next one's start so earlier dialogue does not accumulate.
  return ['-hide_banner', '-loglevel', 'error', ...inputOptions(url, []), '-fix_sub_duration', '-i', url, '-map', `0:s:${Number(index) || 0}`, '-f', 'webvtt', 'pipe:1'];
}
// Streams one subtitle track as WebVTT text (the whole file is read; text tracks are small).
function openSubtitles(url, index, { signal } = {}) {
  const child = spawnTool(ffmpegPath, subtitleArgs(url, index));
  const stop = () => { if (!child.killed) child.kill('SIGKILL'); };
  if (signal) { if (signal.aborted) stop(); else signal.addEventListener('abort', stop, { once: true }); }
  child.stdout.on('close', stop);
  return child.stdout;
}
function open(url, decision, { kind, start, signal } = {}) {
  const child = spawnTool(ffmpegPath, ffmpegArgs(url, decision, { kind, start }));
  const errors = [];
  child.stderr.on('data', (d) => { errors.push(String(d)); if (errors.length > 20) errors.shift(); });
  child.on('close', (code) => { if (code && code !== 255) console.warn('[media] ffmpeg exited', code, errors.join('').slice(-400)); });
  const stop = () => { if (!child.killed) child.kill('SIGKILL'); };
  if (signal) { if (signal.aborted) stop(); else signal.addEventListener('abort', stop, { once: true }); }
  child.stdout.on('close', stop);
  return child.stdout;
}

module.exports = { probe, cachedProbe, teeProbe, parseProbe, probeArgs, plan, ffmpegArgs, open, subtitleArgs, openSubtitles, NATIVE_AUDIO, NATIVE_VIDEO, TEXT_SUBTITLES, USER_AGENT, ffmpegPath, ffprobePath };
