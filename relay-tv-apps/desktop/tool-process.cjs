// Starts ffmpeg and ffprobe. In Apple's sandbox a folder the viewer picked is open to the app but not to the
// programs it starts, so the app opens the files itself and hands them over already open (ffmpeg's "fd:").
'use strict';
const { spawn } = require('node:child_process');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { PassThrough } = require('node:stream');
const { isStoreBuild } = require('./store.cjs');

const FIRST_FD = 3; // after stdin, stdout and stderr

/** Replaces file paths in the arguments by open files. The last argument is an output if `hasOutput`. */
function openFiles(args, { hasOutput = false } = {}) {
  const fds = [], out = [];
  const handOver = (file, flags) => { fds.push(fs.openSync(file, flags)); return ['-fd', String(FIRST_FD + fds.length - 1)]; };
  try {
    args.forEach((arg, i) => {
      const isInput = args[i - 1] === '-i', isLast = i === args.length - 1;
      if (!path.isAbsolute(String(arg)) || !(isInput || isLast)) return out.push(arg);
      if (isInput) out.pop();
      const isOutput = !isInput && hasOutput;
      out.push(...handOver(arg, isOutput ? 'w+' : 'r'), ...(isOutput ? [] : ['-i']), 'fd:');
    });
  } catch (err) { fds.forEach((fd) => fs.closeSync(fd)); throw err; }
  return { args: out, fds };
}
/** A process that never started: reports the error the way spawn does. */
function failedProcess(err) {
  const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), killed: true, exitCode: 1, kill: () => false });
  setImmediate(() => { child.stdout.end(); child.stderr.end(); child.emit('error', err); child.emit('close', 1); });
  return child;
}
function spawnTool(bin, args, { hasOutput = false, isStore = isStoreBuild } = {}) {
  const stdio = ['ignore', 'pipe', 'pipe'];
  if (!isStore) return spawn(bin, args, { stdio });
  let files;
  try { files = openFiles(args, { hasOutput }); } catch (err) { return failedProcess(err); }
  try { return spawn(bin, files.args, { stdio: [...stdio, ...files.fds] }); } finally { files.fds.forEach((fd) => fs.closeSync(fd)); }
}
module.exports = { openFiles, spawnTool };
