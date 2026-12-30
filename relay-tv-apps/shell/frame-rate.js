// Matches the screen's refresh rate to the video, so 24, 25 and 50 fps pictures move evenly (Settings ▸
// Video player). The rate is measured from the frames shown, whatever engine plays them. The platform part
// lists the screen's modes and switches: the RelayVideo plugin on Android, relayShell.display on computers.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else { root.RelayFrameRate = factory(); if (root.document) root.__relayFrameRate = root.RelayFrameRate.install(root); }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  var RATES = [23.976, 24, 25, 29.97, 30, 50, 59.94, 60], MIN_FRAMES = 40, SNAP = 0.0008, EVEN = 0.0015;
  var FULLSCREEN_MS = 1200; // after the system's own animation
  var SMOOTH_HZ = 47; // below this the controls over the picture visibly stutter: use twice the rate when possible

  /** Frames per second from presentation times in seconds, or 0 when they do not say. */
  function estimate(times) {
    var steps = [], i;
    for (i = 1; i < times.length; i++) { var d = times[i] - times[i - 1]; if (d > 0.005 && d < 0.2) steps.push(d); }
    if (steps.length < MIN_FRAMES - 1) return 0;
    var sorted = steps.slice().sort(function (a, b) { return a - b; }), middle = sorted[Math.floor(sorted.length / 2)];
    // Uneven delivery splits a frame's step in a long and a short one: pairs even them out.
    var pairs = []; for (i = 1; i < steps.length; i++) pairs.push((steps[i] + steps[i - 1]) / 2);
    pairs.sort(function (a, b) { return a - b; });
    var near = pairs[Math.floor(pairs.length / 2)] || middle, sum = 0, frames = 0;
    // A step over a dropped frame counts as the frames it covers.
    steps.forEach(function (s) { var n = Math.max(1, Math.round(s / near)); if (n <= 4) { sum += s; frames += n; } });
    var fps = frames / sum, best = 0;
    RATES.forEach(function (r) { if (!best || Math.abs(r - fps) < Math.abs(best - fps)) best = r; });
    // 23.976 and 24 differ by 0.1%: close enough to a known rate, or no answer.
    return Math.abs(best - fps) / best < 0.02 ? closest(fps) : 0;
  }
  function closest(fps) { return RATES.reduce(function (a, r) { return Math.abs(r - fps) < Math.abs(a - fps) ? r : a; }); }
  /** How unevenly a screen at `hz` shows `fps`: 0 when each frame stays equally long. */
  function error(hz, fps) { var n = Math.round(hz / fps); return n < 1 ? 1 : Math.abs(hz / n - fps) / fps; }
  /** The mode to switch to, or null to stay. Never changes the resolution. */
  function pick(fps, modes, current) {
    if (!(fps > 0) || !Array.isArray(modes) || !current) return null;
    var now = error(current.rate, fps); if (now < SNAP) return null;
    var fit = modes.filter(function (m) { return m.width === current.width && m.height === current.height && error(m.rate, fps) < Math.min(EVEN, now * 0.5); });
    if (!fit.length) return null;
    var least = Math.min.apply(null, fit.map(function (m) { return error(m.rate, fps); }));
    var exact = fit.filter(function (m) { return error(m.rate, fps) <= least + SNAP / 4; }).sort(function (a, b) { return a.rate - b.rate; });
    var smooth = exact.filter(function (m) { return m.rate >= SMOOTH_HZ; });
    // Films stay at the film rate, which every TV handles; 25 and 30 fps are shown twice.
    var mode = fps < 24.5 ? exact[0] : smooth[0] || exact[0];
    return mode.rate === current.rate ? null : mode;
  }

  function platform(win) {
    var C = win.Capacitor, shell = win.relayShell && win.relayShell.display;
    if (shell && /^(darwin|win32)$/.test(win.relayShell.platform)) return shell;
    if (!C || !C.isNativePlatform || !C.isNativePlatform() || C.getPlatform() !== 'android' || !C.isPluginAvailable('RelayVideo')) return null;
    var plugin = C.registerPlugin('RelayVideo');
    return { modes: function () { return plugin.displayModes(); }, set: function (mode) { return plugin.setDisplayMode({ id: mode.id }); }, reset: function () { return plugin.setDisplayMode({ id: 0 }); } };
  }
  function install(win) {
    var screen = platform(win), video = null, times = [], isSwitched = false, done = false, last = 0, turn = 0, wasOn = false; // turn: only the newest listener counts
    function isOn() { var p = win.__relayPlayerPrefs; return !!screen && !!p && p.get().matchRate; }
    function warn(err) { console.warn('[relay-rate] ' + (err && err.message || err)); }
    function reset() { times = []; done = false; if (isSwitched) { isSwitched = false; screen.reset().catch(warn); } }
    function found(fps) {
      done = true; last = fps;
      var mine = video;
      screen.modes().then(function (r) {
        var mode = pick(fps, r && r.modes, r && r.current); if (!mode || video !== mine || !isOn()) return;
        isSwitched = true; return screen.set(mode);
      }).catch(warn);
    }
    /** Computers change the rate only while the window fills the screen. */
    function fullScreen(isFull) {
      if (!isFull) { isSwitched = false; return; } // the app has already put the screen back
      setTimeout(function () { if (video && done && last && isOn()) found(last); }, FULLSCREEN_MS);
    }
    function frame(v, at) {
      if (video !== v || done) return;
      if (times.length && at <= times[times.length - 1]) times = [];
      times.push(at);
      if (times.length >= 97) { var fps = estimate(times); times = []; if (fps) found(fps); }
    }
    function watch(v, mine) {
      if (typeof v.requestVideoFrameCallback !== 'function') return;
      v.requestVideoFrameCallback(function next(now, info) { if (mine !== turn || video !== v || done || !isOn()) return; frame(v, info.mediaTime); v.requestVideoFrameCallback(next); });
    }
    /** The player shows another element, or null: the screen goes back once nothing plays. */
    function source(v) {
      if (v === video) return; video = v; times = []; done = false; var mine = ++turn; wasOn = isOn();
      if (!v) { setTimeout(function () { if (!video) reset(); }, 400); return; }
      if (!isOn()) return;
      if (!v.isRelayNative) { watch(v, mine); return; }
      var measure = function () { var fps = mine === turn && !done && isOn() && v.frameTimes ? estimate(v.frameTimes) : 0; if (fps) found(fps); };
      v.addEventListener('frames', measure); measure(); // the engine may have measured before the setting was on
    }
    var tries = 0, timer = setInterval(function () {
      var P = win.__relayPlayer; if (!P && ++tries < 400) return; clearInterval(timer); if (!P || !screen) return;
      P.on('source', source); source(P.video());
      if (win.relayShell && win.relayShell.window && win.relayShell.window.onFullScreen) win.relayShell.window.onFullScreen(fullScreen);
      win.__relayPlayerPrefs.subscribe(function () {
        var on = isOn(); if (on === wasOn) return; wasOn = on; // other settings change here too
        if (!on) reset(); else if (video) { var v = video; video = null; source(v); }
      });
    }, 50);
    win.addEventListener('pagehide', function () { if (isSwitched) reset(); });
    return Object.freeze({ available: function () { return !!screen; }, state: function () { return { fps: last, isSwitched: isSwitched }; } });
  }
  return Object.freeze({ estimate: estimate, pick: pick, install: install });
});
