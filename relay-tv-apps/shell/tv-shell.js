// Android TV / Google TV, Samsung (Tizen) and LG (webOS): the desktop design driven by a TV remote. The
// D-pad moves a focus ring between everything the design makes clickable (found from React's props, since
// the design uses plain <div>s), OK activates it, Back closes the top layer then walks history (and leaves
// the app on Home), and media / channel keys drive the player. Loaded only in the tv build (www/tv, opened
// by MainActivity on Android TV devices, and packaged for Tizen/webOS by scripts/build-tv-web.mjs).

// ---- platform: which TV this is, its remote's key codes, and how to leave the app -------------------
// Pure (no DOM at load) so tests/unit/tv-web.test.cjs can load it in Node.
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.__relayTvPlatform = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  // Samsung and LG remotes report keys by keyCode (e.key is often "Unidentified" or an XF86 name).
  var KEYCODES = {
    10009: 'Back', 461: 'Back',
    10252: 'MediaPlayPause', 415: 'MediaPlay', 19: 'MediaPause', 413: 'MediaStop', 417: 'MediaFastForward', 412: 'MediaRewind',
    427: 'ChannelUp', 428: 'ChannelDown',
    403: 'ColorF0Red', 404: 'ColorF1Green', 405: 'ColorF2Yellow', 406: 'ColorF3Blue',
    13: 'Enter', 37: 'ArrowLeft', 38: 'ArrowUp', 39: 'ArrowRight', 40: 'ArrowDown'
  };
  // Tizen delivers only Back and the D-pad unless the app registers the rest (needs tv.inputdevice).
  var TIZEN_KEYS = ['MediaPlayPause', 'MediaPlay', 'MediaPause', 'MediaStop', 'MediaFastForward', 'MediaRewind',
    'ChannelUp', 'ChannelDown', 'ColorF0Red', 'ColorF1Green', 'ColorF2Yellow', 'ColorF3Blue',
    '0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];
  function detect(win) {
    var ua = (win && win.navigator && win.navigator.userAgent) || '';
    if ((win && win.tizen) || /Tizen/i.test(ua)) return 'tizen';
    if ((win && (win.webOS || win.PalmSystem)) || /Web0S|webOS/i.test(ua)) return 'webos';
    var C = win && win.Capacitor;
    if (C && C.isNativePlatform && C.isNativePlatform()) return C.getPlatform ? C.getPlatform() : 'native';
    return 'web';
  }
  function isWebTv(platform) { return platform === 'tizen' || platform === 'webos'; }
  // The key name tv-shell acts on: on Tizen/webOS the keyCode decides (digits become "0".."9").
  function keyName(e, platform) {
    if (isWebTv(platform)) {
      var code = e.keyCode || e.which || 0;
      if (KEYCODES[code]) return KEYCODES[code];
      if (code >= 48 && code <= 57) return String(code - 48);
    }
    return e.key;
  }
  function registerKeys(win) {
    var dev = win && win.tizen && win.tizen.tvinputdevice;
    if (!dev || typeof dev.registerKey !== 'function') return [];
    var supported = null;
    try { if (typeof dev.getSupportedKeys === 'function') supported = dev.getSupportedKeys().map(function (k) { return k.name; }); } catch (err) { supported = null; }
    return TIZEN_KEYS.filter(function (name) {
      if (supported && supported.indexOf(name) < 0) return false;
      try { dev.registerKey(name); return true; } catch (err) { console.warn('[relay-tv] key ' + name + ' not registered: ' + (err && err.message)); return false; }
    });
  }
  // Leave the app (Back on Home), the way each platform expects. Returns the method used.
  function exitApp(win, platform) {
    try {
      if (platform === 'tizen' && win.tizen && win.tizen.application) { win.tizen.application.getCurrentApplication().exit(); return 'tizen.exit'; }
      if (platform === 'webos') {
        if (win.webOS && typeof win.webOS.platformBack === 'function') { win.webOS.platformBack(); return 'webOS.platformBack'; }
        if (win.PalmSystem && typeof win.PalmSystem.platformBack === 'function') { win.PalmSystem.platformBack(); return 'PalmSystem.platformBack'; }
      }
      var App = win.Capacitor && win.Capacitor.Plugins && win.Capacitor.Plugins.App;
      if (App && typeof App.exitApp === 'function') { App.exitApp(); return 'capacitor.exitApp'; }
    } catch (err) { console.warn('[relay-tv] exit failed: ' + (err && err.message)); }
    if (typeof win.close === 'function') win.close();
    return 'window.close';
  }
  return Object.freeze({ KEYCODES: KEYCODES, TIZEN_KEYS: TIZEN_KEYS, detect: detect, isWebTv: isWebTv, keyName: keyName, registerKeys: registerKeys, exitApp: exitApp });
});

(function () {
  'use strict';
  if (typeof window === 'undefined' || typeof document === 'undefined') return; // Node (unit tests): platform only
  var TV = window.__relayTvPlatform, PLATFORM = TV.detect(window), WEB_TV = TV.isWebTv(PLATFORM);
  if (PLATFORM === 'tizen') TV.registerKeys(window);
  window.__relayPinWindow = true; // desktop-shell.js: the design's window fills the screen
  // Live channels play through the app's loopback proxy (no WebView CORS limits, HEVC/AC-3 handling),
  // as on phones (shell/mobile-downloads.js sets the same base there).
  var C = window.Capacitor;
  if (C && C.isNativePlatform && C.isNativePlatform() && C.getPlatform() === 'android' && C.registerPlugin) {
    window.__relayLiveBaseReady = C.registerPlugin('RelayDownloads').liveBase().then(function (r) { if (r && r.base) window.__relayLiveProxyBase = r.base; })
      .catch(function (err) { console.warn('[relay-tv] live proxy unavailable: ' + (err && err.message)); });
  }
  var RING_PAD = 3, MIN_SIZE = 6, COVER_FRACTION = 0.6, PLAYER_KEYS_SHOW_MS = 2600; // the design hides player controls after 2.6 s without input
  var current = null, ring = null, propsKey = null;

  var rootCache = null; // the design root, looked up once (the focus ring repaints every frame)
  function root() {
    if (rootCache && rootCache.state) return rootCache;
    rootCache = window.__relayDesign && window.__relayDesign.findRoot(function (c) { return !!(c.state && c.state.win); }) || null;
    return rootCache;
  }
  function reactProps(el) {
    if (!propsKey) { for (var k in el) if (k.indexOf('__reactProps$') === 0) { propsKey = k; break; } }
    return propsKey ? el[propsKey] : null;
  }
  function isTextField(el) { return el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable); }
  function activatable(el) {
    if (el.id === 'tv-ring') return false;
    var tag = el.tagName;
    if (tag === 'BUTTON' || tag === 'A' || tag === 'SELECT' || isTextField(el)) return !el.disabled;
    if (el.getAttribute && el.getAttribute('role') === 'button') return true;
    if (typeof el.onclick === 'function' || (el.classList && el.classList.contains('rd-item'))) return true; // shell-built rows
    if (el.hasAttribute('data-tv-focus') || (el.parentElement && el.parentElement.hasAttribute('data-relay-transport'))) return true;
    var p = reactProps(el);
    return !!(p && (p.onClick || p.onMouseDown || p.onPointerDown));
  }
  function visibleBox(el) {
    var r = el.getBoundingClientRect();
    if (r.width < MIN_SIZE || r.height < MIN_SIZE) return null;
    var cs = getComputedStyle(el);
    // Player controls fade in after the first key press; they count as visible while they do.
    var fading = el.closest && el.closest('[data-relay-transport], .rp-root, [data-screen-label="Player"]');
    if (cs.visibility === 'hidden' || (!fading && (cs.pointerEvents === 'none' || Number(cs.opacity) === 0))) return null;
    // A thin full-width bar is a seek bar: OK would jump to its middle. Left/Right seek instead.
    if (r.height <= 16 && r.width > innerWidth * 0.5) return null;
    // Backdrops that close a sheet cover the screen; they are not something to focus.
    if (r.width * r.height > innerWidth * innerHeight * COVER_FRACTION) return null;
    return r;
  }
  // The top layer at a point: on-screen candidates must not be covered by another layer.
  function reachable(el, r) {
    // The player's own controls sit under its gesture layer while hidden; they are still the player's.
    if (el.closest && el.closest('[data-relay-transport], .rp-root')) return true;
    var x = r.left + r.width / 2, y = r.top + r.height / 2;
    if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) return null; // off-screen: judged by layer below
    var hit = document.elementFromPoint(x, y);
    return !!hit && (hit === el || el.contains(hit) || hit.contains(el));
  }
  // One pass: every activatable element, then how many activatable descendants each one holds (bars and
  // drag regions that contain the real buttons are skipped).
  function candidates() {
    var all = document.body.getElementsByTagName('*'), act = [], held = new Map();
    for (var i = 0; i < all.length; i++) if (activatable(all[i])) act.push(all[i]);
    act.forEach(function (el) { for (var p = el.parentElement; p && p !== document.body; p = p.parentElement) held.set(p, (held.get(p) || 0) + 1); });
    var out = [];
    act.forEach(function (el) {
      if ((held.get(el) || 0) >= 2) return;
      var r = visibleBox(el);
      if (!r) return;
      var ok = reachable(el, r);
      if (ok === false) return;
      out.push({ el: el, r: r, onScreen: ok === true });
    });
    // Inside an open layer (sheet, menu, settings, player panel) only that layer's items count.
    var layer = topLayer();
    return layer ? out.filter(function (c) { return layer.contains(c.el); }) : out;
  }
  // Topmost open layer: shell dropdowns/dialogs, the player's settings panel, then the design's own
  // overlays (alert, PIN, sheet, settings window, player, title page) in stacking order.
  var DESIGN_LAYERS = ['Alert', 'PIN', 'Sheet', 'About', 'Settings window', 'Customize inspector', 'Player', 'Detail'];
  function shown(el) { if (!el) return false; var r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; }
  function popupOpen() { var dd = document.querySelectorAll('.rd-root'); return (dd.length && shown(dd[dd.length - 1])) || shown(document.querySelector('.rp-panel')); }
  function topLayer() {
    var profiles = document.getElementById('relay-profiles');
    if (profiles) return profiles;
    var dd = document.querySelectorAll('.rd-root');
    if (dd.length && shown(dd[dd.length - 1])) return dd[dd.length - 1];
    var pair = document.querySelector('.relay-pair');
    if (pair) return pair;
    var onboarding = document.getElementById('relay-onboarding');
    if (onboarding && !onboarding.hidden && shown(onboarding)) return onboarding;
    var panel = document.querySelector('.rp-panel');
    if (shown(panel)) return panel;
    var c = root();
    for (var i = 0; i < DESIGN_LAYERS.length; i++) {
      var name = DESIGN_LAYERS[i];
      if (name === 'Settings window' && !(c && c.state.settings)) continue;
      var el = document.querySelector('[data-screen-label="' + name + '"]');
      if (shown(el)) return el;
    }
    return null;
  }

  // ---- focus ring -----------------------------------------------------------------------------------
  function ensureRing() {
    if (ring) return ring;
    ring = document.createElement('div');
    ring.id = 'tv-ring';
    document.body.appendChild(ring);
    return ring;
  }
  function controlsHidden() { var p = playerOpen(); return !!p && !popupOpen() && Date.now() - (p.state.lastMove || 0) > PLAYER_KEYS_SHOW_MS; }
  function paint() {
    if (!current || !document.body.contains(current) || controlsHidden()) { if (ring) ring.style.opacity = '0'; return; }
    var r = current.getBoundingClientRect(), g = ensureRing();
    var radius = parseFloat(getComputedStyle(current).borderTopLeftRadius) || 8;
    g.style.opacity = '1';
    g.style.transform = 'translate(' + (r.left - RING_PAD) + 'px,' + (r.top - RING_PAD) + 'px)';
    g.style.width = (r.width + RING_PAD * 2) + 'px';
    g.style.height = (r.height + RING_PAD * 2) + 'px';
    g.style.borderRadius = (radius + RING_PAD) + 'px';
  }
  function setFocus(el) {
    if (current && current !== el) { current.classList.remove('tv-focused'); current.dispatchEvent(new MouseEvent('mouseleave', { bubbles: false })); }
    current = el;
    if (!el) return paint();
    el.classList.add('tv-focused');
    try {
      if (!isTextField(el)) {
        if (el.tabIndex < 0 && !el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1');
        if (document.activeElement !== el) el.focus({ preventScroll: true });
      }
    } catch (e) { /* ring still shows without DOM focus */ }
    el.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
    el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' }); // TV: keep the focused row in the middle of the screen
    // Moving onto a text field does not open the keyboard; OK does.
    if (document.activeElement && isTextField(document.activeElement) && document.activeElement !== el) document.activeElement.blur();
    paint();
  }
  (function loop() { paint(); requestAnimationFrame(loop); })();

  // ---- directional movement -------------------------------------------------------------------------
  // Geometry used for scoring: wide items (a long programme) count by their on-screen part, and every
  // item knows whether it sits in the sidebar, which up/down never leave or enter.
  function box(el, r) {
    r = r || el.getBoundingClientRect();
    var left = r.right > 0 && r.left < innerWidth ? Math.max(0, r.left) : r.left, right = r.right > 0 && r.left < innerWidth ? Math.min(innerWidth, r.right) : r.right;
    return { left: left, right: right, top: r.top, bottom: r.bottom, width: right - left, height: r.height, side: !!(el.closest && el.closest('aside')) };
  }
  function centre(r) { return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }
  function score(from, to, dir, strict) {
    var a = centre(from), b = centre(to), dx = b.x - a.x, dy = b.y - a.y;
    // The candidate must lie beyond the current edge in that direction.
    // ...and actually start beyond it: a neighbour in the same row is never "down" because its centre
    // happens to sit a few pixels lower (that bounced focus between a channel and its programme).
    if (dir === 'right' && (dx <= 4 || to.left < from.left + 2)) return Infinity;
    if (dir === 'left' && (dx >= -4 || to.right > from.right - 2)) return Infinity;
    if (dir === 'down' && (dy <= 4 || to.top < from.top + 2 || to.top < from.bottom - from.height * 0.5)) return Infinity;
    if (dir === 'up' && (dy >= -4 || to.bottom > from.bottom - 2 || to.bottom > from.top + from.height * 0.5)) return Infinity;
    var along = dir === 'left' || dir === 'right' ? Math.abs(dx) : Math.abs(dy);
    var across = dir === 'left' || dir === 'right' ? Math.abs(dy) : Math.abs(dx);
    // Overlapping in the cross axis (same row / column) is strongly preferred.
    var overlap = dir === 'left' || dir === 'right' ? Math.min(from.bottom, to.bottom) - Math.max(from.top, to.top) : Math.min(from.right, to.right) - Math.max(from.left, to.left);
    // Up/down stay in the same column (never jump from the content into the sidebar); left/right may
    // reach the nearest item of another row when nothing lines up.
    if ((dir === 'up' || dir === 'down') && from.side !== to.side) return Infinity;
    if ((dir === 'up' || dir === 'down') && overlap <= 0 && across > Math.max(from.width, to.width)) return strict ? Infinity : along + across * 4;
    // Left/right stay in the row, except between the sidebar and the content, which never line up.
    if ((dir === 'left' || dir === 'right') && overlap <= 0 && from.side === to.side) return Infinity;
    return along + across * (overlap > 0 ? 0.3 : 2.5);
  }
  function move(dir) {
    var restored = trackLayers(topLayer()); // a menu just closed: continue from what opened it
    if (restored) setFocus(restored);
    var list = candidates();
    if (!list.length) return false;
    if (!current || !document.body.contains(current) || !list.some(function (c) { return c.el === current; })) {
      setFocus(firstOnScreen(list));
      return true;
    }
    var from = box(current), best = null, bestScore = Infinity;
    // First the same column/row; if nothing lines up, the nearest item in that direction.
    [true, false].forEach(function (strict) {
      if (best) return;
      list.forEach(function (c) {
        if (c.el === current || c.el.contains(current) || current.contains(c.el)) return;
        var s = score(from, box(c.el, c.r), dir, strict);
        if (s < bestScore) { bestScore = s; best = c.el; }
      });
    });
    // Into the sidebar: land on the section being shown, not on whatever item is level with the card.
    if (best && dir === 'left' && !box(current).side && box(best).side) best = activeNavItem(list) || best;
    if (best) { setFocus(best); return true; }
    return false;
  }
  var NAV_LABELS = { home: 'Home', guide: 'Live TV', live: 'Live TV', series: 'Series', movies: 'Movies' };
  function activeNavItem(list) {
    var c = root(), label = c && c.route && NAV_LABELS[c.route().v];
    if (!label) return null;
    var hit = list.filter(function (x) { return box(x.el).side && (x.el.innerText || '').trim().split('\n')[0] === label; });
    return hit.length ? hit[0].el : null;
  }
  // Where focus lands on a new screen: the first item of the main content (e.g. the hero's Play),
  // not the toolbar or sidebar; inside a layer, its first item.
  function firstOnScreen(list) {
    var on = list.filter(function (c) { return c.onScreen; });
    var pool = on.length ? on : list;
    var layer = topLayer();
    // In the player, start on play/pause (the middle transport button).
    var transport = layer && layer.querySelector('[data-relay-transport]');
    if (transport && transport.children.length) {
      var mid = transport.children[Math.floor(transport.children.length / 2)];
      if (pool.some(function (c) { return c.el === mid; })) return mid;
    }
    // A Play / Resume button is where people start (hero, title page, episode list).
    var play = pool.filter(function (c) { return /^(▶\s*)?(play|resume|continue watching|watch)\b/i.test((c.el.innerText || '').trim()); });
    if (play.length) return play.sort(function (a, b) { return (a.r.top - b.r.top) || (a.r.left - b.r.left); })[0].el;
    if (!layer) {
      var main = pool.filter(function (c) { return c.r.top > innerHeight * 0.12 && c.r.left > innerWidth * 0.26; });
      if (main.length) pool = main;
      // Grids and rows: the first poster or card rather than a toolbar button or pager.
      var cards = pool.filter(function (c) { return c.r.width * c.r.height > innerWidth * innerHeight * 0.02; });
      if (cards.length) pool = cards;
    }
    return pool.slice().sort(function (a, b) { return (a.r.top - b.r.top) || (a.r.left - b.r.left); })[0].el;
  }

  // ---- activation -----------------------------------------------------------------------------------
  var DOUBLE_OK_MS = 700, lastOk = { el: null, at: 0 };
  function activate(el) {
    if (isTextField(el)) { el.focus(); return; }
    // Items the design opens with a double-click (guide programmes: click selects, double-click watches)
    // act on one OK press — on a TV, OK means "watch this".
    var props = reactProps(el);
    var twice = (props && props.onDoubleClick) || (lastOk.el === el && Date.now() - lastOk.at < DOUBLE_OK_MS);
    lastOk = { el: el, at: twice ? 0 : Date.now() };
    var r = el.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
    var init = { bubbles: true, cancelable: true, view: window, clientX: x, clientY: y, button: 0 };
    el.dispatchEvent(new PointerEvent('pointerdown', Object.assign({ pointerType: 'mouse', isPrimary: true }, init)));
    el.dispatchEvent(new MouseEvent('mousedown', init));
    el.dispatchEvent(new PointerEvent('pointerup', Object.assign({ pointerType: 'mouse', isPrimary: true }, init)));
    el.dispatchEvent(new MouseEvent('mouseup', init));
    el.dispatchEvent(new MouseEvent('click', init));
    // OK twice is a double-click (the guide watches a programme on double-click).
    if (twice) el.dispatchEvent(new MouseEvent('dblclick', Object.assign({ detail: 2 }, init)));
  }

  // ---- Back -----------------------------------------------------------------------------------------
  function escape() { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true })); }
  function back() {
    var CN = window.__relayChannelNumber;
    if (CN && CN.active()) { CN.cancel(); return true; } // Back abandons a channel number being typed
    var active = document.activeElement;
    if (isTextField(active)) { active.blur(); return true; }
    if (window.__relayProfilesUI && window.__relayProfilesUI.isOpen()) return window.__relayProfilesUI.back();
    if (window.__relayPlayerUI && window.__relayPlayerUI.back && window.__relayPlayerUI.back()) return true;
    if (window.__relayDropdown && window.__relayDropdown.isOpen()) { window.__relayDropdown.close(); return true; }
    if (window.__relayPairUI && window.__relayPairUI.isOpen()) { window.__relayPairUI.close(); return true; }
    if (window.__relayRemoteUI && window.__relayRemoteUI.back()) return true; // phone-remote pairing screen
    var c = root();
    if (!c) return false;
    var s = c.state;
    if (s.alert) { if (typeof c.setState === 'function') c.setState({ alert: null }); else escape(); return true; }
    if (s.pin) { if (typeof c.setState === 'function') c.setState({ pin: null }); else escape(); return true; }
    if (s.inspector) { c.setState({ inspector: false }); return true; }
    if (s.settings) {
      if (s.ssub && typeof c.ssub === 'function') { c.setState({ ssub: null }); return true; }
      c.setState({ settings: false, focus: 'main' });
      return true;
    }
    if (s.sheet) { if (typeof c.closeSheet === 'function') { c.closeSheet(); return true; } escape(); return true; }
    if (s.menu || s.about || s.player || s.q || (c.route && c.route().v === 'detail')) { escape(); return true; } // (`full` stays pinned on TV)
    // On Home, Back leaves the app (TV convention); elsewhere it walks history, then goes Home.
    if (c.route && c.route().v === 'home') return false;
    if (s.hi > 0) { c.back(); return true; }
    c.nav('home');
    return true;
  }

  // ---- keys -----------------------------------------------------------------------------------------
  var DIRS = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' };
  function playerOpen() { var c = root(); return c && c.state.player ? c : null; }
  function wakeControls(c) { c.setState({ lastMove: Date.now(), now: Date.now() }); }
  window.addEventListener('keydown', function (e) {
    lastKeyAt = Date.now(); // the user is steering: automatic focus placement stops
    var c = root(), k = TV.keyName(e, PLATFORM);
    var inField = isTextField(document.activeElement);
    // Samsung / LG Back (10009 / 461): close the top layer, else history, else leave the app (as the
    // Capacitor backButton listener below does on Android TV).
    if (k === 'Back' && WEB_TV) {
      e.preventDefault(); e.stopImmediatePropagation();
      if (!back()) TV.exitApp(window, PLATFORM);
      return;
    }
    // A channel number being typed (shell/channel-number.js): OK commits it there, not here.
    var CN = window.__relayChannelNumber;
    if (k === 'Enter' && CN && CN.active()) return;
    // Player: OK/play-pause toggle, left/right seek, up/down change channel (the design's own keys),
    // and any key first reveals the controls.
    var p = playerOpen();
    if (p && !popupOpen()) {
      var hidden = Date.now() - (p.state.lastMove || 0) > PLAYER_KEYS_SHOW_MS;
      if (k === 'MediaPlayPause' || k === 'MediaPlay' || k === 'MediaPause' || (k === 'Enter' && hidden)) {
        e.preventDefault(); e.stopImmediatePropagation();
        if (k === 'MediaPlay') p.setState({ paused: false, lastMove: Date.now() });
        else if (k === 'MediaPause') p.setState({ paused: true, lastMove: Date.now() });
        else p.setState({ paused: !p.state.paused, lastMove: Date.now() });
        return;
      }
      if (k === 'MediaStop') { e.preventDefault(); e.stopImmediatePropagation(); p.setState({ player: null }); return; }
      if (k === 'MediaFastForward' || k === 'MediaRewind') { e.preventDefault(); e.stopImmediatePropagation(); if (!p.state.player.live) p.skip(k === 'MediaFastForward' ? 1 : -1); wakeControls(p); return; }
      // Channel + is the next channel in the list.
      if (k === 'ChannelUp' || k === 'ChannelDown') { e.preventDefault(); e.stopImmediatePropagation(); if (p.state.player.live) p.stepCh(k === 'ChannelUp' ? 1 : -1); wakeControls(p); return; }
      if (DIRS[k] && hidden) { wakeControls(p); return; } // let the design seek / zap as designed
      if (DIRS[k] && !hidden) wakeControls(p);
    }
    if (k === 'Enter' && inField) {
      // The keyboard's Done / Search key: close the keyboard and continue to the results below.
      var field = document.activeElement;
      setTimeout(function () { field.blur(); setTimeout(function () { move('down'); }, 250); }, 0);
      return;
    }
    if (DIRS[k]) {
      if (inField && (k === 'ArrowLeft' || k === 'ArrowRight')) return; // move the text caret
      if (p && !popupOpen() && Date.now() - (p.state.lastMove || 0) > PLAYER_KEYS_SHOW_MS) return;
      if (move(DIRS[k])) { e.preventDefault(); e.stopImmediatePropagation(); }
      return;
    }
    if (k === 'Enter' && current && document.body.contains(current) && !inField) {
      e.preventDefault(); e.stopImmediatePropagation();
      // A text field opens the on-screen keyboard on key release, or the keyboard receives this OK
      // press and types its first key.
      if (isTextField(current)) { if (!current.getAttribute('enterkeyhint')) current.setAttribute('enterkeyhint', /search/i.test(current.placeholder || '') ? 'search' : 'done'); pendingField = current; return; }
      // OK acts on release; held down it opens the item's menu (the design's right-click menu).
      if (!e.repeat && !okPress) {
        var target = current;
        okPress = { el: target, long: false, timer: setTimeout(function () { okPress.long = true; contextMenu(target); }, LONG_PRESS_MS) };
      }
      return;
    }
    if ((k === 'ContextMenu' || k === 'ColorF0Red') && current) { e.preventDefault(); e.stopImmediatePropagation(); contextMenu(current); return; }
    if (k === 'Escape' && !e.__tvShell && e.isTrusted) { /* some remotes send Escape for Back */ if (back()) { e.preventDefault(); e.stopImmediatePropagation(); } }
  }, true);

  var pendingField = null, okPress = null, LONG_PRESS_MS = 550;
  function contextMenu(el) {
    var r = el.getBoundingClientRect();
    el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, view: window, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, button: 2 }));
  }
  window.addEventListener('keyup', function (e) {
    if (e.key === 'Enter' && okPress) {
      var press = okPress; okPress = null;
      clearTimeout(press.timer);
      e.preventDefault();
      if (!press.long && document.body.contains(press.el)) activate(press.el);
      return;
    }
    if (e.key !== 'Enter' || !pendingField) return;
    var field = pendingField; pendingField = null;
    e.preventDefault();
    setTimeout(function () { field.focus(); }, 50);
  }, true);

  // Hardware Back (Capacitor App plugin): close the top layer, else history, else leave the app.
  document.addEventListener('DOMContentLoaded', function () {
    document.body.classList.add('relay-tv');
    if (WEB_TV) document.body.classList.add('relay-tv-' + PLATFORM);
    var C = window.Capacitor, App = C && C.Plugins && C.Plugins.App;
    if (App && App.addListener) App.addListener('backButton', function () { if (!back() && App.exitApp) App.exitApp(); });
    // First focus once the design has rendered.
    var tries = 0;
    (function first() {
      if (current || ++tries > 200) return;
      var list = root() ? candidates() : [];
      if (list.length) setFocus(firstOnScreen(list)); else setTimeout(first, 150);
    })();
  });
  // When the focused element disappears (screen change), pick the nearest thing on the new screen.
  // Remote users take longer than a mouse: player controls stay up for 5 s after the last key press
  // (the design hides them 2.6 s after the last pointer move).
  var TV_CONTROLS_MS = 5000;
  setInterval(function () {
    var p = playerOpen();
    if (!p || Date.now() - lastKeyAt > TV_CONTROLS_MS - PLAYER_KEYS_SHOW_MS) return;
    if (Date.now() - (p.state.lastMove || 0) > 800 && Date.now() - (p.state.lastMove || 0) < PLAYER_KEYS_SHOW_MS) p.setState({ lastMove: Date.now(), now: Date.now() });
  }, 500);

  // Screens fill in after they open (posters, episodes): for a moment after focus was placed
  // automatically, and until the user presses a key, it moves to the better first item once it exists.
  var SETTLE_MS = 6000, autoFocusAt = 0, lastKeyAt = 0;
  // Layers (menus, sheets, panels, the player): remember what had focus when one opens and return
  // there when it closes, so Back puts the user where they were.
  var layerStack = []; // [{ layer, opener }]
  function trackLayers(layer) {
    var top = layerStack.length ? layerStack[layerStack.length - 1].layer : null;
    if (layer === top) return null;
    if (layer && layerStack.every(function (x) { return x.layer !== layer; })) { layerStack.push({ layer: layer, opener: current }); return null; }
    // A layer closed (or an outer one is on top again): pop to it and restore its opener.
    var restore = null;
    while (layerStack.length && layerStack[layerStack.length - 1].layer !== layer) {
      var gone = layerStack.pop();
      if (!document.body.contains(gone.layer) || !shown(gone.layer)) restore = gone.opener;
    }
    return restore && document.body.contains(restore) && restore.getBoundingClientRect().width ? restore : null;
  }
  setInterval(function () {
    var layer = topLayer();
    var back = trackLayers(layer);
    if (back) { setFocus(back); return; }
    var settled = current && document.body.contains(current) && current.getBoundingClientRect().width && (!layer || layer.contains(current));
    var settling = Date.now() - autoFocusAt < SETTLE_MS && lastKeyAt < autoFocusAt;
    if (settled && !settling) return;
    var list = candidates();
    if (!list.length) return;
    var best = firstOnScreen(list);
    if (best === current) return;
    if (!settled) autoFocusAt = Date.now();
    setFocus(best);
  }, 400);

  // Downloads are a phone/computer feature: on TV the design's Download buttons explain that instead
  // of starting the design's demo download.
  (function patchDownloads() {
    var c = root();
    if (!c) return setTimeout(patchDownloads, 300);
    c.download = function () { c.flash('Downloads are available in the Relay TV phone and computer apps.'); };
  })();

  window.__relayTv = Object.freeze({ candidates: function () { return candidates().map(function (c) { return [(c.el.innerText || c.el.getAttribute('title') || c.el.className || '').trim().slice(0, 24), Math.round(c.r.left), Math.round(c.r.top), Math.round(c.r.width), Math.round(c.r.height), c.onScreen]; }); }, diagnose: function () { var l = candidates(), b = l.length ? firstOnScreen(l) : null, layer = topLayer(); return { count: l.length, layer: layer && (layer.getAttribute('data-screen-label') || layer.className), first: b && (b.innerText || '').trim().slice(0, 30) }; }, move: move, activate: function () { if (current) activate(current); }, back: back, platform: function () { return PLATFORM; }, focused: function () { return current; }, focus: setFocus });
})();
