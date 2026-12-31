'use strict';
// How ffmpeg and ffprobe are started: files the sandbox gives only to the app, and downloaded films.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openFiles, spawnTool } = require('../../desktop/tool-process.cjs');
const media = require('../../desktop/media.cjs');
const tmp = (t) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-tool-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };

test('in the sandbox the app opens the files and hands them over already open', (t) => {
  const dir = tmp(t), film = path.join(dir, 'a.mkv'), out = path.join(dir, 'b.mp4'); fs.writeFileSync(film, 'film');
  const probe = openFiles(['-show_format', film]); t.after(() => probe.fds.forEach((fd) => fs.closeSync(fd)));
  assert.deepEqual(probe.args, ['-show_format', '-fd', '3', '-i', 'fd:']); assert.equal(fs.readFileSync(probe.fds[0], 'utf8'), 'film');
  const convert = openFiles(['-ss', '4', '-i', film, '-c', 'copy', '-f', 'mp4', out], { hasOutput: true }); t.after(() => convert.fds.forEach((fd) => fs.closeSync(fd)));
  assert.deepEqual(convert.args, ['-ss', '4', '-fd', '3', '-i', 'fd:', '-c', 'copy', '-f', 'mp4', '-fd', '4', 'fd:']); assert.equal(fs.existsSync(out), true);
});
test('web addresses and pipes are left as they are', () => {
  const args = ['-i', 'http://127.0.0.1:5/x', '-f', 'mp4', 'pipe:1'];
  assert.deepEqual(openFiles(args), { args, fds: [] });
});
test('a missing file is an ordinary failure of the tool, not a crash of the app', async () => {
  const child = spawnTool('/usr/bin/true', ['-i', '/nowhere/x.mkv'], { isStore: true });
  const err = await new Promise((resolve) => child.on('error', resolve)); assert.match(err.message, /ENOENT/);
  child.kill(); child.stdout.on('data', () => {});
});
test('a program really receives the open file', async (t) => {
  const film = path.join(tmp(t), 'a.txt'); fs.writeFileSync(film, 'from the app');
  const child = spawnTool('/bin/sh', ['-c', 'cat <&3', '-i', film], { isStore: true });
  let text = ''; for await (const d of child.stdout) text += d; assert.equal(text, 'from the app');
});
test('a downloaded film gets no internet options: ffmpeg refuses them for files', () => {
  const plan = { mode: 'remux', audio: 0 };
  for (const args of [media.ffmpegArgs('/Users/x/Film.mkv', plan, { kind: 'movie', start: 5 }), media.subtitleArgs('/Users/x/Film.mkv', 0)]) assert.equal(args.some((a) => ['-user_agent', '-rw_timeout', '-reconnect', '-reconnect_streamed'].includes(a)), false);
  assert.ok(media.ffmpegArgs('http://a/b.mkv', plan, { kind: 'movie' }).includes('-user_agent')); assert.ok(media.subtitleArgs('http://a/b.mkv', 0).includes('-user_agent'));
});
