'use strict';
// The screen's refresh rate while Relay is in full screen (shell/frame-rate.js decides which one).
// A small system script lists the modes and holds the chosen one: the operating system puts the old mode
// back when that process ends, so quitting or crashing never leaves the screen changed.
const path = require('node:path');
const { spawn } = require('node:child_process');

const LIST_TIMEOUT_MS = 8000;
const HOLD_TIMEOUT_MS = 10000;
const END_TIMEOUT_MS = 5000;
const WINDOWS_RATES = Object.freeze({ 23: 23.976, 29: 29.97, 59: 59.94, 119: 119.88 }); // Windows reports whole numbers

/** The program and arguments for an action, or null where the system offers no way. */
function commandFor(platform, action, target, mode) {
  if (platform === 'darwin') return ['/usr/bin/osascript', ['-l', 'JavaScript', path.join(__dirname, 'display', 'mac.js'), action, String(target.id), ...(mode === undefined ? [] : [String(mode)])]];
  if (platform !== 'win32') return null;
  const shell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return [shell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'display', 'windows.ps1'), action, String(target.x), String(target.y), ...(mode === undefined ? [] : [String(mode)])]];
}
/** What the script printed -> { current, modes }, with real rates; throws when it makes no sense. */
function parseModes(text, platform) {
  const data = JSON.parse(text);
  const clean = (m) => ({ id: Number(m.id), width: Number(m.width), height: Number(m.height), rate: platform === 'win32' ? WINDOWS_RATES[m.rate] || Number(m.rate) : Number(m.rate) });
  return { current: clean(data.current), modes: [].concat(data.modes || []).map(clean).filter((m) => m.rate > 0) };
}

function createDisplayRate({ platform = process.platform, run = spawn, warn = console.warn } = {}) {
  let holder = null;
  function start(action, target, mode) {
    const command = commandFor(platform, action, target, mode);
    // Windows ends attached children with the app, before they can put the mode back; a detached one sees its
    // input close and does.
    return command ? run(command[0], command[1], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, detached: platform === 'win32' && action === 'hold' }) : null;
  }
  function modes(target) {
    return new Promise((resolve, reject) => {
      const child = start('list', target);
      if (!child) { resolve({ current: null, modes: [] }); return; }
      let text = '';
      const timer = setTimeout(() => child.kill(), LIST_TIMEOUT_MS);
      child.stdout.on('data', (d) => { text += d; });
      child.on('error', (err) => { clearTimeout(timer); reject(err); });
      child.on('close', () => { clearTimeout(timer); try { resolve(parseModes(text, platform)); } catch { reject(new Error('The display modes could not be read.')); } });
    });
  }
  /** Closing its input lets the script put the mode back; stopped by force only when that does not work. */
  function end(child) {
    const timer = setTimeout(() => child.kill(), END_TIMEOUT_MS);
    if (timer.unref) timer.unref();
    child.on('close', () => clearTimeout(timer));
    try { child.stdin.end(); } catch (err) { warn('[display] ' + err.message); child.kill(); }
  }
  function release() {
    const child = holder;
    holder = null;
    if (child) end(child);
  }
  function hold(target, mode) {
    if (!Number.isInteger(mode) || mode < 0 || mode > 100000) return Promise.reject(new Error('Unknown display mode.'));
    release();
    return new Promise((resolve, reject) => {
      const child = start('hold', target, mode);
      if (!child) { reject(new Error('Not available on this system.')); return; }
      holder = child;
      let text = '';
      const timer = setTimeout(() => { fail(); }, HOLD_TIMEOUT_MS);
      const fail = () => { clearTimeout(timer); if (holder === child) holder = null; end(child); reject(new Error('The screen did not change its refresh rate.')); };
      child.stdin.on('error', () => { /* it ended first: the mode is back already */ });
      child.stdout.on('data', (d) => { text += d; if (text.includes('\n')) { clearTimeout(timer); if (/"code":0\b/.test(text)) resolve(); else fail(); } });
      child.on('error', fail);
      child.on('close', () => { if (holder === child) holder = null; });
    });
  }
  return Object.freeze({ modes, hold, release, isHeld: () => !!holder });
}
module.exports = { createDisplayRate, commandFor, parseModes };
