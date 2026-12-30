// Android system media integration (phone, Android TV, Fire TV), bridged to the native RelayMedia
// plugin (mobile/android/.../RelayMediaPlugin.java):
//  - Picture-in-picture: the web layer tells native whether a video is playing (setPlaying); native
//    enters PiP when the user leaves the app (Home / Recents) and reports PiP changes as the window
//    event `relay:pip` ({ detail: { active } }). While PiP is on, `html.relay-pip` shows only the video.
//    The player's own PiP button (shell/player.js calls video.requestPictureInPicture) is routed to
//    native PiP, because the Android WebView has no web Picture-in-Picture.
//  - Background audio (opt-in "Keep playing audio in the background"): native runs a media-playback
//    foreground service with a MediaSession notification; its play/pause buttons arrive as
//    `relay:media-action`. With the option off, leaving the app (not into PiP) pauses playback.
//  - Voice search on Android TV: native forwards SEARCH intents / the search key as
//    `relay:voice-search` ({ detail: { query } }); this opens the design's search with that query.
// The decision helpers are pure and exported for tests (tests/unit/native-media.test.cjs).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else {
    root.RelayNativeMedia = factory();
    if (root.document && root.addEventListener) root.__relayNativeMedia = root.RelayNativeMedia.install(root);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  var STORE_KEY = 'relay.media.v1';
  var PIP_CLASS = 'relay-pip';
  var MAX_QUERY = 200;
  var FIND_ROOT_TRIES = 200, FIND_ROOT_MS = 50, PLAYER_POLL_MS = 100;
  // A pause shorter than this (stall, seek, a WebView hiccup) does not flip the notification / PiP state.
  var STOP_DEBOUNCE_MS = 800;

  // ---- pure helpers ---------------------------------------------------------------------------------
  function readPrefs(saved) {
    var v = saved;
    if (typeof saved === 'string') { try { v = JSON.parse(saved); } catch (e) { v = null; } }
    return { backgroundAudio: !!(v && typeof v === 'object' && v.backgroundAudio === true) };
  }
  /** What to do when the app goes to the background: 'pause', or 'keep' playing. */
  function backgroundAction(s) {
    if (!s || !s.playing) return 'keep';
    if (s.inPip || s.backgroundAudio) return 'keep';
    return 'pause';
  }
  /** `active` from a relay:pip event (CustomEvent detail, or a Capacitor event with the field on it). */
  function eventField(e, name) {
    if (!e) return undefined;
    if (e.detail && typeof e.detail === 'object' && name in e.detail) return e.detail[name];
    return e[name];
  }
  function voiceQuery(raw) {
    return String(raw == null ? '' : raw).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_QUERY);
  }
  /** Design roots that have a search: desktop/TV (focusSearch + state.q) or mobile (tabs + state.q). */
  function isSearchRoot(c) {
    if (!c || !c.state || typeof c.setState !== 'function') return false;
    if (typeof c.focusSearch === 'function') return true;
    return typeof c.state.tab === 'string' && typeof c.settingsGroups === 'function';
  }
  /** Opens the design's search with `query` (empty: just focus the search field). */
  function applySearch(c, query) {
    var q = voiceQuery(query);
    if (!isSearchRoot(c)) return false;
    if (typeof c.focusSearch === 'function') {
      c.focusSearch();
      if (q) c.setState({ q: q, librarySearchPage: 0 });
      return true;
    }
    // Mobile: search results show whenever `q` is set; close what covers the tab content.
    c.setState({ q: q, librarySearchPage: 0, player: null, detail: null, screen: null, settings: false, menu: null });
    return true;
  }
  function playingTitle(c) {
    var p = c && c.state && c.state.player;
    if (!p || typeof p !== 'object') return 'Relay TV';
    return String(p.title || p.name || 'Relay TV').slice(0, 120);
  }
  function isPlaying(video) { return !!video && !video.paused && !video.ended; }
  var PIP_CSS = [
    'html.' + PIP_CLASS + ', html.' + PIP_CLASS + ' body { background: #000 !important; overflow: hidden !important; }',
    'html.' + PIP_CLASS + ' body * { visibility: hidden !important; animation: none !important; transition: none !important; }',
    'html.' + PIP_CLASS + ' .relay-video { visibility: visible !important; position: fixed !important; left: 0 !important; top: 0 !important;',
    '  width: 100vw !important; height: 100vh !important; max-width: none !important; max-height: none !important; transform: none !important;',
    '  object-fit: contain !important; background: #000 !important; z-index: 2147483647 !important; }',
    // The native engine's picture is behind the page (shell/native-video.js): its element stays clear.
    'html.' + PIP_CLASS + ' div.relay-video { background: transparent !important; }',
    'html.' + PIP_CLASS + ' .relay-video * { visibility: visible !important; }',
    // The phone's turned full screen must not turn the small window. Its own rule: older WebViews skip :has().
    'html.' + PIP_CLASS + ' body *:has(.relay-video) { transform: none !important; }',
  ].join('\n');

  // ---- browser / Capacitor --------------------------------------------------------------------------
  function install(win) {
    var doc = win.document;
    var C = win.Capacitor;
    var native = !!(C && C.isNativePlatform && C.isNativePlatform() && C.isPluginAvailable && C.isPluginAvailable('RelayMedia'));
    var plugin = native ? C.registerPlugin('RelayMedia') : null;
    var prefs = readPrefs(safeGet());
    var state = { inPip: false, playing: false, pipSupported: false };
    var lastReport = '', video = null, listeners = [], stopTimer = null;

    function safeGet() { try { return win.localStorage.getItem(STORE_KEY); } catch (e) { return null; } }
    function safeSet(v) { try { win.localStorage.setItem(STORE_KEY, JSON.stringify(v)); } catch (e) { /* storage full: in memory only */ } }
    function warn(msg) { if (win.console && win.console.warn) win.console.warn('[relay native-media] ' + msg); }
    function changed() { listeners.slice().forEach(function (fn) { try { fn(); } catch (e) { warn('listener failed'); } }); }
    function player() { return win.__relayPlayer || null; }
    function design() { var P = player(); return P && P.design ? P.design() : null; }

    function report(now) {
      if (!plugin) return;
      var playing = isPlaying(video);
      if (stopTimer) { win.clearTimeout(stopTimer); stopTimer = null; }
      if (!playing && state.playing && video && !now) { stopTimer = win.setTimeout(function () { stopTimer = null; report(true); }, STOP_DEBOUNCE_MS); return; }
      send(playing);
    }
    function send(playing) {
      var c = design();
      var msg = { playing: playing, active: !!video, title: playingTitle(c), backgroundAudio: prefs.backgroundAudio, live: !!(player() && player().isLive && player().isLive()) };
      var key = JSON.stringify(msg);
      state.playing = playing;
      if (key === lastReport) return;
      lastReport = key;
      plugin.setPlaying(msg).catch(function (err) { warn('setPlaying failed: ' + (err && err.message)); });
    }
    function attach(v) {
      video = v || null;
      if (!video) { report(true); return; }
      if (!video.__relayNativeMedia) {
        video.__relayNativeMedia = true;
        ['play', 'playing', 'pause', 'ended', 'emptied'].forEach(function (type) { video.addEventListener(type, function () { if (this === video) report(); }); });
        // The WebView has no web PiP: the player's PiP button goes to the system's.
        if (plugin && !doc.pictureInPictureEnabled) video.requestPictureInPicture = function () { return enterPip(); };
      }
      report();
    }
    function enterPip() {
      if (!plugin) return Promise.reject(new Error('Picture in Picture is not available here'));
      return plugin.enterPip().then(function (r) {
        if (!r || !r.entered) throw new Error('Picture in Picture is not available here');
        return r;
      });
    }
    function setPaused(paused) {
      var c = design();
      if (c && c.state && c.state.player && !!c.state.paused !== paused) c.setState({ paused: paused });
      if (video) { if (paused) video.pause(); else { var p = video.play(); if (p && p.catch) p.catch(function () {}); } }
    }
    function setPip(active) {
      state.inPip = !!active;
      if (doc.documentElement && doc.documentElement.classList) doc.documentElement.classList.toggle(PIP_CLASS, state.inPip);
      changed();
    }
    function onBackground() {
      if (backgroundAction({ playing: isPlaying(video), inPip: state.inPip, backgroundAudio: prefs.backgroundAudio }) === 'pause') setPaused(true);
    }
    function search(query) {
      var tries = 0;
      (function attempt() {
        var c = win.__relayDesign && win.__relayDesign.findRoot(isSearchRoot);
        if (c && applySearch(c, query)) return;
        if (++tries < FIND_ROOT_TRIES) win.setTimeout(attempt, FIND_ROOT_MS); else warn('voice search: design not ready');
      })();
    }

    if (doc.head && doc.createElement) {
      var style = doc.createElement('style');
      style.setAttribute('data-relay', 'native-media');
      style.textContent = PIP_CSS;
      doc.head.appendChild(style);
    }
    win.addEventListener('relay:pip', function (e) { setPip(!!eventField(e, 'active')); });
    win.addEventListener('relay:media-action', function (e) {
      var action = eventField(e, 'action');
      if (action === 'play') setPaused(false);
      else if (action === 'pause') setPaused(true);
      else if (action === 'toggle') setPaused(isPlaying(video));
    });
    win.addEventListener('relay:voice-search', function (e) { search(eventField(e, 'query')); });

    if (native) {
      var App = C.isPluginAvailable('App') ? C.registerPlugin('App') : null;
      if (App && App.addListener) App.addListener('appStateChange', function (s) { if (s && s.isActive === false) onBackground(); });
      else doc.addEventListener('visibilitychange', function () { if (doc.visibilityState === 'hidden') onBackground(); });
      plugin.ready().then(function (r) {
        state.pipSupported = !!(r && r.pipSupported);
        if (r && r.inPip) setPip(true);
        if (r && typeof r.query === 'string' && (r.query || r.searchKey)) search(r.query);
        changed();
      }).catch(function (err) { warn('ready failed: ' + (err && err.message)); });
      var poll = win.setInterval(function () {
        var P = player();
        if (!P || !P.on) return;
        win.clearInterval(poll);
        P.on('source', attach);
        if (P.video && P.video()) attach(P.video());
      }, PLAYER_POLL_MS);
    }

    return Object.freeze({
      available: native,
      pipSupported: function () { return state.pipSupported; },
      inPip: function () { return state.inPip; },
      enterPip: enterPip,
      backgroundAudio: function () { return prefs.backgroundAudio; },
      setBackgroundAudio: function (on) { prefs = Object.assign({}, prefs, { backgroundAudio: !!on }); safeSet(prefs); lastReport = ''; send(isPlaying(video)); changed(); return prefs.backgroundAudio; },
      onChange: function (fn) { listeners.push(fn); return function () { listeners = listeners.filter(function (x) { return x !== fn; }); }; },
      search: search,
    });
  }

  return {
    STORE_KEY: STORE_KEY, PIP_CLASS: PIP_CLASS, PIP_CSS: PIP_CSS,
    readPrefs: readPrefs, backgroundAction: backgroundAction, eventField: eventField, voiceQuery: voiceQuery,
    isSearchRoot: isSearchRoot, applySearch: applySearch, playingTitle: playingTitle, isPlaying: isPlaying, install: install,
  };
});
