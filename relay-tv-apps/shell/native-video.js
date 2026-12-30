// The second video engine on phones and TVs: a native player (Media3 on Android, VLC on iPhone) drawn behind
// the page. `create()` returns an element that behaves like the <video> shell/player.js drives, so controls,
// subtitles, resume and scrobbling stay the same. While it plays, everything behind the picture is hidden and
// the page has a hole there. Engine choice: `engine` in shell/player-prefs.js (auto, system, native).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else { root.RelayNativeVideo = factory(); root.__relayNativeVideo = root.RelayNativeVideo.install(root); }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  var HOLE = 'data-relay-hole', UNDER = 'data-relay-under', STALE_S = 1.5;
  // A stream that stops early is opened again, a little later each time, then reported as failed.
  var RETRY_MS = [1000, 2000, 4000, 8000, 8000], STEADY_MS = 15000, END_GAP_S = 60, END_RATIO = 0.9, PROGRESS_S = 5;
  /** Which engine opens this source: the chosen one; with Automatic the native one only after the other failed. */
  function decide(pref, hasFailed) { return pref === 'native' || pref !== 'system' && !!hasFailed; }
  /** A film that "ends" well before its end was cut off; ending twice at one place means it really is that long. */
  function isCutOff(at, duration, lastCut) { return duration > 0 && duration < Infinity && at < duration * END_RATIO && duration - at > END_GAP_S && !(Math.abs(at - lastCut) < PROGRESS_S); }
  function ranges(end) { return { length: end > 0 ? 1 : 0, start: function () { return 0; }, end: function () { return end; } }; }

  // ---- the element ---------------------------------------------------------------------------------
  function build(win, plugin, id) {
    var document = win.document, K = win.RelayNativeCues, el = document.createElement('div'), shade = document.createElement('div'), lines = document.createElement('div');
    var s = { src: '', paused: true, ended: false, seeking: false, ready: 0, at: 0, stamp: 0, duration: NaN, buffered: 0, rate: 1, volume: 1, muted: false, width: 0, height: 0, audio: [], bytes: 0, dropped: 0, error: null, waiting: false, isRunning: false };
    var tracks = [], frame = 0, sent = '', isGone = false, wasMoving = false, marked = [], target = null, start = 0, tries = 0, again = 0, openedAt = 0, lastCut = NaN, remove = el.remove.bind(el), removeAttribute = el.removeAttribute.bind(el);
    shade.style.cssText = 'position:absolute;inset:0;background:#000;opacity:0;pointer-events:none'; lines.className = 'relay-native-cues'; el.appendChild(shade); el.appendChild(lines);
    el.isRelayNative = true;
    function fire(type) { if (!isGone) el.dispatchEvent(new win.Event(type)); }
    function call(name, options, refused) { return plugin[name](Object.assign({ id: id }, options)).catch(function (err) { console.warn('[relay-native] ' + name + ': ' + (err && err.message)); if (refused) refused(err); }); }
    function now() {
      if (target !== null) return target;
      var on = s.isRunning && !s.paused && !s.waiting && s.ready >= 2, more = on ? Math.min(STALE_S, (win.performance.now() - s.stamp) / 1000 * s.rate) : 0;
      return s.duration > 0 ? Math.min(s.duration, s.at + more) : s.at + more;
    }
    function place(at) { s.at = at; s.stamp = win.performance.now(); }

    // ---- subtitles
    function changed(track, what) {
      if (what === 'mode' && track.embedded !== null) call('selectText', { track: track.mode === 'disabled' ? '' : String(track.embedded) });
      if (what === 'mode') track.at(now());
      draw();
    }
    function draw() {
      var text = tracks.filter(function (t) { return t.mode === 'showing'; }).map(function (t) { return (t.activeCues || []).map(function (c) { return K.plain(c.text); }).join('\n'); }).filter(Boolean).join('\n');
      if (lines.textContent !== text) lines.textContent = text;
      if (text && win.__relayPlayerPrefs) lines.style.fontSize = win.__relayPlayerPrefs.get().subtitleSize + 'px';
    }
    el.appendChild = function (node) {
      win.HTMLElement.prototype.appendChild.call(el, node); if (node.tagName !== 'TRACK') return node;
      var track = K.createTrack({ label: node.getAttribute('label'), language: node.getAttribute('srclang') || '' }, changed); tracks = tracks.concat([track]);
      Object.defineProperty(node, 'track', { configurable: true, value: track });
      var drop = node.remove.bind(node); node.remove = function () { tracks = tracks.filter(function (t) { return t !== track; }); drop(); draw(); };
      win.fetch(node.getAttribute('src')).then(function (r) { return r.text(); }).then(function (vtt) { track.load(K.parseVtt(vtt)); node.dispatchEvent(new win.Event('load')); track.at(now()); }).catch(function (err) { console.warn('[relay-native] subtitles: ' + err.message); });
      return node;
    };

    // ---- where the picture is: centre, size before turning, and turn (the phone's full screen is a turned page)
    function geometry() {
      var box = el.getBoundingClientRect(), css = win.getComputedStyle(el), zoom = /scale\(([\d.]+)\)/.exec(el.style.transform || ''), m = new win.DOMMatrix(), node = el.parentElement;
      for (; node && node !== document.documentElement; node = node.parentElement) { var t = win.getComputedStyle(node).transform; if (t && t !== 'none') m = new win.DOMMatrix(t).multiply(m); }
      return { x: box.left + box.width / 2, y: box.top + box.height / 2, width: el.offsetWidth * Math.hypot(m.a, m.b), height: el.offsetHeight * Math.hypot(m.c, m.d), turn: Math.round(Math.atan2(m.b, m.a) * 180 / Math.PI * 10) / 10,
        fit: css.objectFit === 'cover' ? 'cover' : css.objectFit === 'fill' ? 'fill' : 'contain', zoom: zoom ? Number(zoom[1]) : 1, view: win.innerWidth };
    }
    function follow() {
      frame = 0; if (isGone) return;
      if (el.isConnected) {
        var g = geometry(), key = JSON.stringify(g); var isMoving = key !== sent; if (isMoving && g.width > 0) { sent = key; call('place', g); }
        var dim = /brightness\(([\d.]+)\)/.exec(el.style.filter || ''); shade.style.opacity = dim ? String(1 - Number(dim[1])) : '0';
        if (!marked.length || marked[0].node !== el.parentElement || wasMoving && !isMoving) hole();
        wasMoving = isMoving;
        tracks.forEach(function (t) { t.at(now()); });
      }
      frame = win.requestAnimationFrame(follow);
    }
    function unhole() { marked.forEach(function (m) { m.node.removeAttribute(m.name); }); marked = []; }
    function mark(node, name) { if (!node.setAttribute || node.hasAttribute(name)) return; node.setAttribute(name, ''); marked = marked.concat([{ node: node, name: name }]); }
    /**
     * Clears the background of everything around the picture and hides what lies behind it. The player's own
     * parts stay (the first solid layer around the picture is the player): only one the picture covers goes.
     * Attributes, because the page rewrites class names when it redraws.
     */
    function hole() {
      unhole();
      var box = el.getBoundingClientRect(), isInside = true, holes = [], hidden = [];
      for (var node = el; node && node !== document.documentElement; node = node.parentElement) {
        if (node !== el) holes.push(node);
        var css = win.getComputedStyle(node), isLayer = node !== el && isSolid(css.backgroundColor), by = isLayer ? node.getBoundingClientRect() : box, level = isLayer ? layer(css) : 0;
        for (var before = node.previousElementSibling; before; before = before.previousElementSibling) if (!isInside || covers(by, level, before)) hidden.push(before);
        if (isLayer) isInside = false;
      }
      holes.concat([document.documentElement]).forEach(function (n) { mark(n, HOLE); }); hidden.forEach(function (n) { mark(n, UNDER); });
    }
    function isSolid(color) { return !/^(transparent|rgba\(.*,\s*0\))$/.test(color); }
    function layer(css) { return parseInt(css.zIndex, 10) || 0; }
    /** Whether `box`, at stacking level `level`, lies over an earlier neighbour. */
    function covers(box, level, node) {
      var r = node.getBoundingClientRect();
      return layer(win.getComputedStyle(node)) <= level && r.left < box.right - 1 && r.right > box.left + 1 && r.top < box.bottom - 1 && r.bottom > box.top + 1;
    }

    // ---- what the engine reports
    var on = {
      ready: function (e) { s.duration = e.duration > 0 ? e.duration : Infinity; s.ready = 4; place(e.position || 0); fire('durationchange'); fire('loadedmetadata'); fire('loadeddata'); fire('canplay'); },
      time: function (e) { if (target !== null) return; s.isRunning = true; place(e.position); s.buffered = e.buffered || 0; if (e.duration > 0) s.duration = e.duration; s.bytes = e.bytes || s.bytes; s.dropped = e.dropped || 0; if (tries && win.performance.now() - openedAt > STEADY_MS) tries = 0; if (s.waiting && !s.paused) on.playing(); fire('timeupdate'); },
      size: function (e) { s.width = e.width; s.height = e.height; fire('resize'); },
      frames: function (e) { el.frameTimes = e.times || []; fire('frames'); },
      silent: function () { fire('silent'); },
      playing: function () { s.waiting = false; s.paused = false; s.stamp = win.performance.now(); fire('playing'); },
      waiting: function () { if (s.waiting) return; place(now()); s.waiting = true; fire('waiting'); },
      canplay: function () { s.waiting = false; fire('canplay'); }, // filled up while paused
      paused: function (e) { if (s.paused) return; place(e.position >= 0 ? e.position : now()); s.paused = true; fire('pause'); fire('systempause'); }, // by the system: a call, headphones
      seeked: function (e) { target = null; place(e.position); s.seeking = false; fire('seeked'); fire('timeupdate'); },
      ended: function () {
        var at = now(), isCut = isCutOff(at, s.duration, lastCut); target = null;
        if (el.isLive || isCut) { lastCut = at; if (reopen(el.isLive ? 0 : at)) return; on.failed({ message: 'the stream stopped' }); return; }
        place(s.duration > 0 && s.duration < Infinity ? s.duration : now()); s.paused = true; s.ended = true; fire('ended');
      },
      failed: function (e) { if (tries && reopen(s.at)) return; s.error = { code: 4, message: e.message || '' }; s.waiting = false; fire('error'); },
      tracks: function (e) {
        s.audio = (e.audio || []).map(function (a) { return { id: a.id, label: a.label || '', language: a.language || '', get enabled() { return a.selected; }, set enabled(v) { if (v && !a.selected) { s.audio.forEach(function (o) { o.off(); }); a.selected = true; call('selectAudio', { track: String(a.id) }); } }, off: function () { a.selected = false; } }; });
        var known = tracks.filter(function (t) { return t.embedded !== null; }), own = tracks.filter(function (t) { return t.embedded === null; });
        tracks = (e.text || []).map(function (t) { return known.filter(function (k) { return k.embedded === t.id; })[0] || K.createTrack({ label: t.label, language: t.language, embedded: t.id }, changed); }).concat(own);
        fire('trackschange');
      },
      cue: function (e) { tracks.forEach(function (t) { if (t.embedded !== null) t.say(e.text || ''); }); },
    };

    // ---- the parts of HTMLMediaElement the player uses
    function reopen(at) {
      if (tries >= RETRY_MS.length) return false;
      place(at); target = null; s.seeking = false; s.ready = 0; s.waiting = true; fire('waiting');
      win.clearTimeout(again); again = win.setTimeout(function () { if (isGone || !s.src) return; start = at; open(s.src); if (!s.paused) call('play'); }, RETRY_MS[tries]); tries++;
      return true;
    }
    function open(url) {
      win.clearTimeout(again); openedAt = win.performance.now();
      s.src = url; s.ready = 0; s.isRunning = false; s.ended = false; s.error = null; s.waiting = true; place(start); target = null; s.duration = NaN; sent = '';
      if (!frame) frame = win.requestAnimationFrame(follow);
      fire('loadstart');
      call('open', { url: url, live: !!el.isLive, position: start, userAgent: win.__relayUserAgent ? win.__relayUserAgent() : '', buffer: win.__relayPlayerPrefs ? win.__relayPlayerPrefs.get().liveBuffer : 4 }, function (err) { if (s.src === url) on.failed({ message: err && err.message }); });
      loud(); if (s.rate !== 1) call('setRate', { rate: s.rate }); // chosen before there was a player to tell
    }
    function close() { if (!s.src) return; s.src = ''; win.clearTimeout(again); win.cancelAnimationFrame(frame); frame = 0; unhole(); call('close'); }
    function prop(name, get, set) { Object.defineProperty(el, name, { configurable: true, get: get, set: set || function () {} }); }
    prop('src', function () { return s.src; }, open); prop('currentSrc', function () { return s.src; });
    prop('paused', function () { return s.paused; }); prop('ended', function () { return s.ended; }); prop('seeking', function () { return s.seeking; }); prop('error', function () { return s.error; });
    prop('readyState', function () { return s.ready; }); prop('duration', function () { return s.duration; }); prop('buffered', function () { return ranges(s.buffered); });
    prop('videoWidth', function () { return s.width; }); prop('videoHeight', function () { return s.height; });
    prop('currentTime', now, function (at) { if (!(at >= 0)) return; if (!s.src) { start = at; return; } target = at; s.ended = false; s.seeking = true; fire('seeking'); call('seek', { position: at }); });
    prop('playbackRate', function () { return s.rate; }, function (r) { if (r === s.rate) return; place(now()); s.rate = r; call('setRate', { rate: r }); });
    prop('volume', function () { return s.volume; }, function (v) { if (v === s.volume) return; s.volume = v; loud(); }); prop('muted', function () { return s.muted; }, function (v) { if (!!v === s.muted) return; s.muted = !!v; loud(); });
    function loud() { call('setVolume', { volume: s.muted ? 0 : s.volume }); }
    prop('textTracks', function () { return tracks; }); prop('audioTracks', function () { return s.audio; }); prop('webkitVideoDecodedByteCount', function () { return s.bytes; });
    el.getVideoPlaybackQuality = function () { return { totalVideoFrames: 0, droppedVideoFrames: s.dropped }; };
    el.play = function () { if (s.paused) { place(now()); s.paused = false; if (s.ended) { s.ended = false; el.currentTime = 0; } fire('play'); } return call('play'); };
    el.pause = function () { if (s.paused) return; place(now()); s.paused = true; call('pause'); fire('pause'); };
    el.load = function () {};
    el.removeAttribute = function (name) { if (name === 'src') close(); else removeAttribute(name); };
    el.remove = function () { close(); isGone = true; remove(); };
    return { el: el, receive: function (e) { if (!isGone && s.src && on[e.type]) on[e.type](e); } };
  }

  // ---- choice --------------------------------------------------------------------------------------
  function install(win) {
    var C = win.Capacitor, isNative = !!C && !!C.isNativePlatform && C.isNativePlatform() && C.isPluginAvailable('RelayVideo'), plugin = isNative ? C.registerPlugin('RelayVideo') : null;
    var count = 0, current = null, failed = Object.create(null);
    if (plugin) plugin.addListener('video', function (e) { if (current && e.id === current.id) current.receive(e); });
    function pref() { return win.__relayPlayerPrefs ? win.__relayPlayerPrefs.get().engine : 'auto'; }
    return Object.freeze({
      available: function () { return !!plugin; }, name: C && C.getPlatform && C.getPlatform() === 'ios' ? 'VLC' : 'Media3',
      /** isKnownBad: a kind of file the system player never opens. */
      wants: function (key, isKnownBad) { return !!plugin && decide(pref(), failed[key] || isKnownBad); },
      /** The system player could not open `key`: true when the native one should try. */
      takeOver: function (key) { var p = pref(); if (!plugin || p === 'system' || p === 'native' || failed[key]) return false; failed[key] = true; return true; },
      /** Try Again, or the native engine failed too: the system player is first again. */
      forget: function (key) { delete failed[key]; },
      create: function () { var id = ++count, made = build(win, plugin, id); current = { id: id, receive: made.receive }; return made.el; },
    });
  }
  return Object.freeze({ install: install, decide: decide, isCutOff: isCutOff });
});
