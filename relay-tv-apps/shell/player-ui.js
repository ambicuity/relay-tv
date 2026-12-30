// Shared player overlay for the desktop, mobile portrait and mobile landscape players: gestures
// (double-tap skip, vertical swipe/wheel for brightness and volume, horizontal swipe to seek), a
// lock layer, the settings panel (speed, aspect, subtitles incl. OpenSubtitles, audio, video,
// stream info, sleep timer, shortcuts), extra buttons, a one-button fullscreen toggle and keyboard shortcuts.
// It only talks to `window.__relayPlayer` (shell/player.js), `window.__relaySleepTimer`, `window.__relayI18n`
// and the design's own state. Text and layout follow the interface language (right-to-left for Arabic and
// Hebrew), but media timelines (scrubbers, seek times, skip zones) stay left-to-right, as on every platform.
(function () {
  'use strict';
  var TAG = '[relay-player-ui]';
  // Absolute icon base: a relative url() inside a custom property resolves against the stylesheet
  // that consumes it (shell/player-ui.css), not the page, so the path is made absolute up front.
  var ICONS = (function () { try { return new URL('./vendor/lucide/icons/', document.baseURI).href; } catch (e) { return './vendor/lucide/icons/'; } })();
  var SLEEP_TICK_MS = 1000, ENSURE_MS = 250, TAP_MS = 280, DRAG_PX = 10, INDICATOR_MS = 900, LOCK_PEEK_MS = 2500, LANDSCAPE_IDLE_MS = 3500, TOAST_MS = 2200, INFO_MS = 1000;
  var SWIPE_SECONDS = 180; // a full-width horizontal swipe scrubs this far
  var PARTIAL_CUES = 60; // fewer lines than this for a movie or episode means a forced/partial track
  var LANGS = [['auto', 'Auto'], ['en', 'EN'], ['fr', 'FR'], ['es', 'ES'], ['de', 'DE'], ['it', 'IT'], ['pt', 'PT'], ['ar', 'AR'], ['tr', 'TR'], ['ru', 'RU'], ['hi', 'HI']];
  var P = function () { return window.__relayPlayer; };
  var prefsApi = function () { return window.__relayPlayerPrefs; };
  var isTouch = !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches) || 'ontouchstart' in window;
  var ui = { host: null, kind: null, els: null, panel: { open: false, section: 'speed' }, lastInteraction: Date.now(), fullScreen: false, timers: {}, subs: { status: '', error: false, results: null, busy: false } };
  function warn(m) { console.warn(TAG + ' ' + m); }
  // ---- language (shell/i18n.js; English defaults when it is not loaded) ---------------------------
  function i18n() { var I = window.__relayI18n; return I && typeof I.t === 'function' ? I : null; }
  function fill(text, vars) { return String(text).replace(/\{(\w+)\}/g, function (m, k) { return vars && vars[k] != null ? String(vars[k]) : m; }); }
  function pluralFallback(forms, vars) { return typeof forms === 'string' ? forms : vars && Number(vars.count) === 1 && forms.one ? forms.one : forms.other; }
  function tr(key, fallback, vars) { var I = i18n(); return I ? I.t(key, vars, fallback) : fill(pluralFallback(fallback, vars), vars); }
  function joinTwo(list) { return list.length === 2 ? tr('p.list.two', '{a} and {b}', { a: list[0], b: list[1] }) : list.join(', '); }
  // Latin digits in every language, so counts match the clock and the scrubber times next to them.
  function locale() { var I = i18n(); return (I ? I.locale() : 'en') + '-u-nu-latn'; }
  function applyDirection() { var I = i18n(); if (!I || !ui.els) return; I.apply(ui.els.wrap); I.apply(ui.els.lock); }
  function mask(name) { return 'url(' + ICONS + name + '.svg)'; }
  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k === 'class') node.className = attrs[k];
      else if (k === 'text') node.textContent = attrs[k];
      else if (k === 'icon') node.style.setProperty('--rp-mask', mask(attrs[k]));
      else if (k.indexOf('on') === 0) { node.addEventListener(k.slice(2), attrs[k]); if (k === 'onclick') node.setAttribute('data-tv-focus', ''); } // remote-focusable (shell/tv-shell.js)
      else node.setAttribute(k, attrs[k]);
    });
    (children || []).forEach(function (c) { if (c) node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return node;
  }
  function icon(name, cls) { return el('div', { class: 'rp-icon' + (cls ? ' ' + cls : ''), icon: name }); }
  function button(name, title, handler, label) { return el('button', { type: 'button', class: 'rp-btn', title: title, 'aria-label': title, onclick: function (e) { e.stopPropagation(); interact(); handler(e); }, onmousedown: function (e) { e.stopPropagation(); } }, [name ? icon(name) : null, label ? el('span', { text: label }) : null]); }
  function clock(seconds) { var s = Math.max(0, Math.round(seconds)), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), sec = s % 60; return (h ? h + ':' + String(m).padStart(2, '0') : String(m)) + ':' + String(sec).padStart(2, '0'); }
  function root() { var p = P(); return p ? p.design() : null; }
  function interact() { ui.lastInteraction = Date.now(); var r = root(); if (r && ui.kind === 'desktop') r.setState({ lastMove: Date.now(), now: Date.now() }); }
  function isMobile() { return ui.kind === 'portrait' || ui.kind === 'landscape'; }
  function toast(message) {
    var r = root();
    if (r && typeof r.flash === 'function') return r.flash(message);
    if (r && typeof r.toastMsg === 'function') return r.toastMsg(message);
    if (!ui.els) return;
    ui.els.toast.textContent = message; ui.els.toast.classList.add('rp-show');
    clearTimeout(ui.timers.toast); ui.timers.toast = setTimeout(function () { ui.els.toast.classList.remove('rp-show'); }, TOAST_MS);
  }

  // ---- fullscreen (one button, real state) --------------------------------------------------------
  var shellWindow = window.relayShell && window.relayShell.window;
  if (shellWindow && typeof shellWindow.isFullScreen === 'function') {
    Promise.resolve(shellWindow.isFullScreen()).then(function (on) { ui.fullScreen = !!on; refreshClusters(); }).catch(function () {});
    if (typeof shellWindow.onFullScreen === 'function') shellWindow.onFullScreen(function (on) { ui.fullScreen = !!on; refreshClusters(); });
  }
  document.addEventListener('fullscreenchange', function () { if (!shellWindow) { ui.fullScreen = !!document.fullscreenElement; refreshClusters(); } });
  function isFullScreen() {
    if (isMobile()) { var r = root(); return !!(r && r.state.land); }
    return ui.fullScreen;
  }
  function toggleFullScreen() {
    var r = root(); if (!r) return;
    if (isMobile()) { closePanel(); r.setState({ land: !r.state.land, landCtl: true }); return; }
    if (shellWindow && typeof shellWindow.toggleFullScreen === 'function') { shellWindow.toggleFullScreen().catch(function (err) { warn('fullscreen failed ' + err); }); return; }
    var doc = document;
    if (doc.fullscreenElement) { if (doc.exitFullscreen) doc.exitFullscreen().catch(function () {}); }
    else if (doc.documentElement.requestFullscreen) doc.documentElement.requestFullscreen().catch(function () { toast(tr('p.fsUnavailable', 'Full screen is not available here')); });
  }

  // ---- mounting -------------------------------------------------------------------------------------
  function lockScope(host, kind) {
    if (kind === 'landscape') return host;
    if (kind === 'portrait') { var s = host; while (s && !(s.getAttribute && s.getAttribute('data-screen-label') === 'Player')) s = s.parentElement; return s || host; }
    return host.parentElement || host;
  }
  function mount(host, kind) {
    unmount();
    // No z-index on the wrapper: it must not open a stacking context, so the gesture layer (z 1)
    // stays under the designs' control bars (z 5) while the cluster/panel/lock (z 6+) rise above them.
    // The scrubber and the seek tooltip are timelines: always left-to-right, whatever the language.
    var wrap = el('div', { class: 'rp-root rp-' + kind, style: 'position:absolute;inset:0;pointer-events:none;' });
    var gestures = el('div', { class: 'rp-gestures', style: 'pointer-events:auto;' });
    var indicator = el('div', { class: 'rp-indicator' }, [icon('sun'), el('div', { class: 'rp-text', dir: 'auto' }), el('div', { class: 'rp-bar' }, [el('div')])]);
    var rippleL = el('div', { class: 'rp-ripple rp-left', dir: 'ltr' }, [icon('rotate-ccw'), el('span')]);
    var rippleR = el('div', { class: 'rp-ripple rp-right', dir: 'ltr' }, [icon('rotate-cw'), el('span')]);
    var cluster = el('div', { class: 'rp-cluster rp-extras', style: 'pointer-events:auto;' });
    var panelBackdrop = el('div', { class: 'rp-panel-backdrop', style: 'pointer-events:auto;', onclick: function (e) { e.stopPropagation(); closePanel(); } });
    var panel = el('div', { class: 'rp-panel', style: 'pointer-events:auto;', onclick: function (e) { e.stopPropagation(); }, onmousedown: function (e) { e.stopPropagation(); }, onpointerdown: function () { interact(); } });
    var scrub = kind === 'portrait' ? el('div', { class: 'rp-scrub', dir: 'ltr', style: 'pointer-events:auto;' }, [el('div', { class: 'rp-track' }, [el('div', { class: 'rp-fill' }), el('div', { class: 'rp-knob' })]), el('div', { class: 'rp-time' })]) : null;
    var toastEl = el('div', { class: 'rp-toast' });
    var seekTip = el('div', { class: 'rp-seek-tip', dir: 'ltr' });
    var spinner = el('div', { class: 'rp-spinner', role: 'status', 'aria-label': tr('p.loading', 'Loading video') });
    [gestures, indicator, rippleL, rippleR, cluster, scrub, panelBackdrop, panel, toastEl, seekTip, spinner].forEach(function (c) { if (c) wrap.appendChild(c); });
    host.appendChild(wrap);
    var scope = lockScope(host, kind);
    var lock = el('div', { class: 'rp-lock' }, [el('div', { class: 'rp-btn', title: tr('p.unlock', 'Unlock'), onclick: function (e) { e.stopPropagation(); P().setLocked(false); } }, [icon('lock-open'), el('span', { text: tr('p.unlock', 'Unlock') })])]);
    scope.appendChild(lock);
    ui.host = host; ui.kind = kind;
    ui.els = { wrap: wrap, gestures: gestures, indicator: indicator, rippleL: rippleL, rippleR: rippleR, cluster: cluster, panel: panel, panelBackdrop: panelBackdrop, scrub: scrub, toast: toastEl, lock: lock, scope: scope, seekTip: seekTip, spinner: spinner };
    spinner.classList.toggle('rp-show', !!(P() && P().isBuffering && P().isBuffering()));
    applyDirection();
    bindGestures(gestures, host, kind);
    bindLock(lock);
    if (scrub) bindScrub(scrub);
    renderClusters();
    applyLocked(P().locked());
    if (ui.panel.open) openPanel(ui.panel.section);
  }
  function unmount() {
    if (!ui.els) return;
    try { ui.els.wrap.remove(); } catch (e) {}
    try { ui.els.lock.remove(); } catch (e) {}
    ui.els = null; ui.host = null; ui.kind = null;
    document.body.classList.remove('rp-locked');
    clearInterval(ui.timers.info);
  }
  function ensure() {
    var p = P(); if (!p) return;
    var r = p.design();
    if (!r || !r.state.player) { if (ui.els) { ui.panel.open = false; unmount(); } return; }
    var host = p.host(), kind = p.hostKind();
    if (!host) return;
    if (host !== ui.host || kind !== ui.kind || !ui.els || !ui.els.wrap.isConnected) mount(host, kind);
    if (kind === 'landscape') {
      var landCtl = !!r.state.landCtl;
      ui.els.cluster.classList.toggle('rp-hidden', !landCtl || p.locked());
      if (landCtl && !ui.panel.open && !p.locked() && Date.now() - ui.lastInteraction > LANDSCAPE_IDLE_MS) r.setState({ landCtl: false });
    }
    if (ui.els.scrub) updateScrub();
  }

  // ---- gestures -----------------------------------------------------------------------------------
  function forwardTap(x, y, type) {
    var layer = ui.els.gestures;
    layer.style.pointerEvents = 'none';
    var target = document.elementFromPoint(x, y);
    layer.style.pointerEvents = 'auto';
    if (!target) return;
    var host = ui.host, r = root();
    // Hidden landscape controls stay in the DOM: a tap must only reveal them, never press one.
    if (ui.kind === 'landscape' && r && !r.state.landCtl) { r.setState({ landCtl: true }); return; }
    if (ui.kind === 'landscape' && (target === host || (target.parentElement === host && !/relay-video/.test(target.className || '')))) {
      if (r) r.setState(function (st) { return { landCtl: !st.landCtl }; });
      return;
    }
    target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, view: window }));
  }
  function showIndicator(iconName, text, fraction) {
    var ind = ui.els.indicator;
    ind.querySelector('.rp-icon').style.setProperty('--rp-mask', mask(iconName));
    ind.querySelector('.rp-text').textContent = text;
    var bar = ind.querySelector('.rp-bar');
    bar.style.display = fraction === null ? 'none' : '';
    if (fraction !== null) bar.firstChild.style.width = Math.round(Math.max(0, Math.min(1, fraction)) * 100) + '%';
    ind.classList.toggle('rp-seek', fraction === null);
    ind.classList.add('rp-show');
    clearTimeout(ui.timers.indicator); ui.timers.indicator = setTimeout(function () { ind.classList.remove('rp-show'); }, INDICATOR_MS);
  }
  function ripple(side, seconds) {
    var r = side < 0 ? ui.els.rippleL : ui.els.rippleR;
    r.querySelector('span').textContent = (side < 0 ? '−' : '+') + seconds + 's';
    r.classList.add('rp-show');
    clearTimeout(ui.timers['ripple' + side]); ui.timers['ripple' + side] = setTimeout(function () { r.classList.remove('rp-show'); }, 450);
  }
  function adjustBrightness(delta) { var p = P(); var v = p.setBrightness(p.brightness() + delta); showIndicator(v < 0.5 ? 'sun-dim' : 'sun', Math.round(v * 100) + '%', (v - 0.2) / 0.8); return v; }
  function adjustVolume(delta) { var p = P(); var v = p.setVolume(p.volume() + delta); showIndicator(v === 0 ? 'volume-x' : v < 0.5 ? 'volume-1' : 'volume-2', Math.round(v * 100) + '%', v); return v; }
  function doubleTap(x, host) {
    var p = P(), box = host.getBoundingClientRect(), rel = (x - box.left) / box.width;
    if (rel < 0.34 && !p.isLive()) { p.skip(-1); ripple(-1, p.skipSeconds()); }
    else if (rel > 0.66 && !p.isLive()) { p.skip(1); ripple(1, p.skipSeconds()); }
    else if (ui.kind === 'desktop') toggleFullScreen();
    else p.togglePlay();
    interact();
  }
  function bindGestures(layer, host, kind) {
    var drag = null, lastTap = 0, pendingTap = null;
    layer.addEventListener('pointerdown', function (e) {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      interact();
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, t: Date.now(), mode: null, brightness: P().brightness(), volume: P().volume(), position: P().position(), type: e.pointerType };
      try { layer.setPointerCapture(e.pointerId); } catch (err) {}
    });
    layer.addEventListener('pointermove', function (e) {
      if (!drag || e.pointerId !== drag.id) return;
      var dx = e.clientX - drag.x, dy = e.clientY - drag.y, box = host.getBoundingClientRect();
      if (!drag.mode) {
        if (Math.abs(dx) < DRAG_PX && Math.abs(dy) < DRAG_PX) return;
        if (Math.abs(dy) >= Math.abs(dx)) drag.mode = (drag.x - box.left) / box.width < 0.5 ? 'brightness' : 'volume';
        else drag.mode = drag.type === 'mouse' || P().isLive() ? 'none' : 'seek';
        layer.classList.add('rp-dragging');
      }
      if (drag.mode === 'brightness') { var b = drag.brightness + (-dy / (box.height * 0.6)); var v = P().setBrightness(b); showIndicator(v < 0.5 ? 'sun-dim' : 'sun', Math.round(v * 100) + '%', (v - 0.2) / 0.8); }
      else if (drag.mode === 'volume') { var vol = P().setVolume(drag.volume + (-dy / (box.height * 0.6))); showIndicator(vol === 0 ? 'volume-x' : vol < 0.5 ? 'volume-1' : 'volume-2', Math.round(vol * 100) + '%', vol); }
      else if (drag.mode === 'seek') { var target = Math.max(0, Math.min(P().duration() || 0, drag.position + dx / box.width * SWIPE_SECONDS)); drag.seekTo = target; showIndicator(dx < 0 ? 'rotate-ccw' : 'rotate-cw', clock(target) + ' (' + (dx < 0 ? '−' : '+') + Math.round(Math.abs(target - drag.position)) + 's)', null); }
    });
    function finish(e) {
      if (!drag || e.pointerId !== drag.id) return;
      var d = drag; drag = null;
      layer.classList.remove('rp-dragging');
      try { layer.releasePointerCapture(e.pointerId); } catch (err) {}
      if (d.mode === 'seek' && d.seekTo !== undefined) { P().seekTo(d.seekTo); return; }
      if (d.mode) return;
      if (e.type === 'pointercancel') return;
      var now = Date.now(), x = e.clientX, y = e.clientY;
      if (d.type === 'mouse') { forwardTap(x, y, 'click'); return; } // dblclick arrives natively below
      if (now - lastTap < TAP_MS) { lastTap = 0; clearTimeout(pendingTap); pendingTap = null; doubleTap(x, host); return; }
      lastTap = now;
      pendingTap = setTimeout(function () { pendingTap = null; forwardTap(x, y, 'click'); }, TAP_MS);
    }
    layer.addEventListener('pointerup', finish);
    layer.addEventListener('pointercancel', finish);
    layer.addEventListener('dblclick', function (e) { e.stopPropagation(); if (e.pointerType === 'touch') return; var box = host.getBoundingClientRect(), rel = (e.clientX - box.left) / box.width; if ((rel < 0.34 || rel > 0.66) && !P().isLive()) doubleTap(e.clientX, host); else forwardTap(e.clientX, e.clientY, 'dblclick'); });
    layer.addEventListener('wheel', function (e) {
      e.preventDefault(); e.stopPropagation(); interact();
      var box = host.getBoundingClientRect(), step = (e.deltaY > 0 ? -1 : 1) * 0.05;
      if ((e.clientX - box.left) / box.width < 0.5) adjustBrightness(step); else adjustVolume(step);
    }, { passive: false });
    layer.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    // On touch layouts this layer forwards each tap itself (after the double-tap window); the
    // browser's own click must not also reach the design, or one tap acts twice (e.g. in full
    // screen it revealed the controls and then pressed the pause button under the finger).
    if (kind !== 'desktop') layer.addEventListener('click', function (e) { e.stopPropagation(); });
  }

  // ---- desktop seek bar: drag to scrub, hover for time -------------------------------------------------
  // The design's bar only seeks on click (and each seek restarted the stream). Here the bar follows the
  // pointer and the stream seeks once, on release; a tooltip shows the time under the pointer.
  function bindSeekbar() {
    var drag = null, frame = 0, pendingPct = null;
    function bar(target) { return target && target.closest ? target.closest('[data-relay-seekbar]') : null; }
    function fraction(el, x) { var r = el.getBoundingClientRect(); return Math.max(0, Math.min(1, (x - r.left) / r.width)); }
    function usable() { var p = P(); return ui.kind === 'desktop' && p && !p.isLive() && p.duration() > 0; }
    function tip(el, x, pct) {
      var t = ui.els && ui.els.seekTip; if (!t || !ui.host) return;
      var host = ui.host.getBoundingClientRect(), r = el.getBoundingClientRect();
      t.textContent = clock(pct * P().duration());
      t.style.left = Math.max(28, Math.min(host.width - 28, x - host.left)) + 'px';
      t.style.top = (r.top - host.top - 30) + 'px';
      t.classList.add('rp-show');
    }
    function hideTip() { if (ui.els && ui.els.seekTip) ui.els.seekTip.classList.remove('rp-show'); }
    function preview(pct) { pendingPct = pct; if (frame) return; frame = requestAnimationFrame(function () { frame = 0; if (pendingPct !== null) P().scrubPreview(pendingPct); }); }
    document.addEventListener('pointerdown', function (e) {
      var el = bar(e.target); if (!el || !usable() || e.button !== 0) return;
      e.preventDefault(); e.stopPropagation(); interact();
      drag = { el: el, id: e.pointerId };
      try { el.setPointerCapture(e.pointerId); } catch (err) {}
      var pct = fraction(el, e.clientX); preview(pct); tip(el, e.clientX, pct);
    }, true);
    document.addEventListener('pointermove', function (e) {
      if (drag && e.pointerId === drag.id) { var pct = fraction(drag.el, e.clientX); preview(pct); tip(drag.el, e.clientX, pct); interact(); return; }
      var el = bar(e.target);
      if (el && usable()) tip(el, e.clientX, fraction(el, e.clientX)); else hideTip();
    }, true);
    function end(e) {
      if (!drag || e.pointerId !== drag.id) return;
      var el = drag.el; drag = null;
      try { el.releasePointerCapture(e.pointerId); } catch (err) {}
      if (frame) { cancelAnimationFrame(frame); frame = 0; }
      pendingPct = null; hideTip();
      if (e.type !== 'pointercancel') P().scrubCommit(fraction(el, e.clientX));
      else P().scrubCommit(P().duration() ? (P().position() / P().duration()) : 0);
    }
    document.addEventListener('pointerup', end, true);
    document.addEventListener('pointercancel', end, true);
    // The release already seeked: keep the design's own click-to-seek from seeking a second time.
    document.addEventListener('click', function (e) { if (bar(e.target) && usable()) { e.stopPropagation(); e.preventDefault(); } }, true);
  }

  // ---- portrait scrubber ------------------------------------------------------------------------------
  function bindScrub(scrub) {
    var track = scrub.querySelector('.rp-track'), active = null;
    function pctFrom(e) { var box = track.getBoundingClientRect(); return Math.max(0, Math.min(1, (e.clientX - box.left) / box.width)); }
    scrub.addEventListener('pointerdown', function (e) { if (P().isLive()) return; e.stopPropagation(); interact(); active = e.pointerId; scrub.classList.add('rp-active'); try { scrub.setPointerCapture(e.pointerId); } catch (err) {} paint(pctFrom(e)); });
    scrub.addEventListener('pointermove', function (e) { if (active !== e.pointerId) return; paint(pctFrom(e)); });
    function end(e) { if (active !== e.pointerId) return; active = null; scrub.classList.remove('rp-active'); if (e.type !== 'pointercancel') P().seekTo(pctFrom(e) * (P().duration() || 0)); }
    scrub.addEventListener('pointerup', end); scrub.addEventListener('pointercancel', end);
    function paint(pct) { scrub.querySelector('.rp-fill').style.width = (pct * 100).toFixed(1) + '%'; scrub.querySelector('.rp-knob').style.left = (pct * 100).toFixed(1) + '%'; scrub.querySelector('.rp-time').textContent = clock(pct * (P().duration() || 0)); }
    scrub.__paint = paint; scrub.__isActive = function () { return active !== null; };
  }
  function updateScrub() {
    var p = P(), s = ui.els.scrub; if (!s) return;
    if (p.isLive()) { s.style.display = 'none'; return; }
    s.style.display = '';
    if (s.__isActive()) return;
    var d = p.duration(); if (!d) return;
    var pct = Math.max(0, Math.min(1, p.position() / d));
    s.querySelector('.rp-fill').style.width = (pct * 100).toFixed(1) + '%'; s.querySelector('.rp-knob').style.left = (pct * 100).toFixed(1) + '%';
    s.querySelector('.rp-time').textContent = clock(p.position()) + ' / ' + clock(d);
  }

  // ---- lock ---------------------------------------------------------------------------------------------
  function bindLock(lock) {
    var peek = function () { lock.classList.add('rp-peek'); clearTimeout(ui.timers.peek); ui.timers.peek = setTimeout(function () { lock.classList.remove('rp-peek'); }, LOCK_PEEK_MS); };
    ['pointerdown', 'click', 'dblclick', 'wheel', 'contextmenu', 'touchstart'].forEach(function (type) { lock.addEventListener(type, function (e) { e.stopPropagation(); if (type !== 'wheel' && type !== 'touchstart') e.preventDefault(); if (type === 'pointerdown') peek(); }, { passive: false }); });
    ['pointermove', 'mousemove'].forEach(function (type) { lock.addEventListener(type, function (e) { e.stopPropagation(); }); });
    lock.__peek = peek;
  }
  function applyLocked(on) {
    if (!ui.els) return;
    ui.els.lock.classList.toggle('rp-show', !!on);
    document.body.classList.toggle('rp-locked', !!on);
    ui.els.cluster.classList.toggle('rp-hidden', !!on);
    if (on) { closePanel(); ui.els.lock.__peek(); var r = root(); if (r && ui.kind === 'landscape') r.setState({ landCtl: false }); }
    renderClusters();
  }

  // ---- button clusters -----------------------------------------------------------------------------------
  function renderClusters() {
    if (!ui.els) return;
    var p = P(), c = ui.els.cluster, live = p.isLive();
    while (c.firstChild) c.removeChild(c.firstChild);
    var items = [];
    ui.els.sleepBtn = sleepIndicator();
    items.push(ui.els.sleepBtn);
    if (ui.kind !== 'portrait') {
      items.push(button(null, tr('p.btn.speed', 'Playback Speed'), function () { openPanel('speed'); }, (live ? 1 : p.rate()) + '×'));
      items.push(button('ratio', tr('p.btn.aspect', 'Aspect Ratio (A)'), function () { openPanel('aspect'); }));
    }
    items.push(button(p.locked() ? 'lock' : 'lock-open', tr('p.btn.lock', 'Lock Controls (L)'), function () { p.setLocked(!p.locked()); }));
    if (ui.kind !== 'portrait') items.push(button('info', tr('p.btn.info', 'Stream Info (I)'), function () { openPanel('info'); }));
    items.push(button('settings-2', tr('p.btn.settings', 'Player Settings'), function () { openPanel(ui.panel.section); }));
    if (ui.kind === 'desktop') items.push(button(isFullScreen() ? 'minimize' : 'maximize', isFullScreen() ? tr('p.btn.fsExitKey', 'Exit Full Screen (F)') : tr('p.btn.fsEnterKey', 'Full Screen (F)'), toggleFullScreen));
    if (ui.kind === 'landscape') items.push(button('minimize', tr('p.btn.fsExit', 'Exit Full Screen'), toggleFullScreen));
    items.forEach(function (b) { if (b) c.appendChild(b); });
  }
  function refreshClusters() { if (ui.els) renderClusters(); }

  // ---- panel -----------------------------------------------------------------------------------------------
  var SECTIONS = [['speed', 'Speed'], ['aspect', 'Aspect'], ['subtitles', 'Subtitles'], ['audio', 'Audio'], ['video', 'Video'], ['sleep', 'Sleep'], ['info', 'Info'], ['keys', 'Keys']];
  function tabLabel(s) { return tr('p.tab.' + s[0], s[1]); }
  function openPanel(section) {
    ui.panel.open = true; ui.panel.section = section || ui.panel.section;
    if (!ui.els) return; // not mounted yet: mount() opens the remembered section
    ui.els.panel.classList.add('rp-show'); ui.els.panelBackdrop.classList.add('rp-show');
    renderPanel();
    clearInterval(ui.timers.info);
    if (ui.panel.section === 'info') ui.timers.info = setInterval(function () { if (ui.panel.open && ui.panel.section === 'info') renderPanel(); }, INFO_MS);
    interact();
  }
  function closePanel() {
    ui.panel.open = false; clearInterval(ui.timers.info);
    if (ui.els) { ui.els.panel.classList.remove('rp-show'); ui.els.panelBackdrop.classList.remove('rp-show'); }
  }
  function section(title, children) { return el('div', { class: 'rp-section' }, [title ? el('div', { class: 'rp-section-title', text: title }) : null].concat(children)); }
  function row(label, hint, on, handler, options) {
    options = options || {};
    return el('div', { class: 'rp-row' + (on ? ' rp-on' : '') + (options.static ? ' rp-static' : ''), onclick: function (e) { e.stopPropagation(); if (handler) handler(e); } }, [
      options.icon ? icon(options.icon) : null,
      el('div', { class: 'rp-grow' }, [el('div', { class: 'rp-label', text: label }), hint ? el('div', { class: 'rp-hint', text: hint }) : null]),
      options.static ? null : el('div', { class: 'rp-check', icon: 'check' }),
    ]);
  }
  function chips(options, current, pick) { return el('div', { class: 'rp-chips' }, options.map(function (o) { return el('div', { class: 'rp-chip' + (o.id === current ? ' rp-on' : ''), title: o.hint || '', text: o.label, onclick: function (e) { e.stopPropagation(); pick(o.id); renderPanel(); } }); })); }
  function stepper(value, format, dec, inc) { return el('div', { class: 'rp-stepper' }, [el('div', { class: 'rp-chip', text: '−', onclick: function (e) { e.stopPropagation(); dec(); renderPanel(); } }), el('div', { class: 'rp-label', text: format(value) }), el('div', { class: 'rp-chip', text: '+', onclick: function (e) { e.stopPropagation(); inc(); renderPanel(); } })]); }
  function status(text, error) { return text ? el('div', { class: 'rp-status' + (error ? ' rp-error' : ''), text: text }) : null; }
  function renderPanel() {
    if (!ui.els || !ui.panel.open) return;
    var p = P(), panel = ui.els.panel, sec = ui.panel.section;
    while (panel.firstChild) panel.removeChild(panel.firstChild);
    var sections = SECTIONS.filter(function (s) { return s[0] !== 'keys' || ui.kind === 'desktop'; });
    panel.appendChild(el('div', { class: 'rp-panel-head' }, [el('div', { text: tr('p.panel.title', 'Player') }), el('div', { class: 'rp-grow' }), button('x', tr('p.close', 'Close (Esc)'), closePanel)]));
    panel.appendChild(el('div', { class: 'rp-panel-tabs' }, sections.map(function (s) { return el('div', { class: 'rp-tab' + (s[0] === sec ? ' rp-on' : ''), 'data-tab': s[0], text: tabLabel(s), onclick: function (e) { e.stopPropagation(); openPanel(s[0]); } }); })));
    var body = el('div', { class: 'rp-panel-body' });
    var builders = { speed: speedSection, aspect: aspectSection, subtitles: subtitlesSection, audio: audioSection, video: videoSection, sleep: sleepSection, info: infoSection, keys: keysSection };
    (builders[sec] || speedSection)(p).forEach(function (node) { if (node) body.appendChild(node); });
    panel.appendChild(body);
    panel.classList.toggle('rp-tall', sec === 'subtitles' || sec === 'info');
  }
  function speedSection(p) {
    var speeds = (window.RelayPlayerPrefs && window.RelayPlayerPrefs.SPEEDS) || [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
    var title = tr('p.speed.title', 'Playback speed');
    if (p.isLive()) return [section(title, [status(tr('p.speed.live', 'Live TV always plays at 1×. Speed applies to movies and series.'))])];
    return [section(title, [chips(speeds.map(function (s) { return { id: s, label: s + '×' }; }), p.rate(), function (id) { p.setRate(id); toast(tr('p.speed.toast', 'Speed {rate}×', { rate: id })); refreshClusters(); })])];
  }
  function aspectSection(p) {
    var aspects = (window.RelayPlayerPrefs && window.RelayPlayerPrefs.ASPECTS) || [];
    return [section(tr('p.aspect.title', 'Aspect ratio'), aspects.map(function (a) { return row(aspectLabel(a.id), tr('p.aspect.' + a.id + '.hint', a.hint), p.aspect() === a.id, function () { p.setAspect(a.id); renderPanel(); }); }))];
  }
  // Ratios like 16:9 read the same in every language; named modes are translated.
  function aspectLabel(id) {
    var aspects = (window.RelayPlayerPrefs && window.RelayPlayerPrefs.ASPECTS) || [];
    var a = aspects.filter(function (x) { return x.id === id; })[0];
    var label = a ? a.label : String(id);
    return /^\d+:\d+$/.test(label) ? label : tr('p.aspect.' + id, label);
  }
  function optLabel(id) { return id === 'on' ? tr('p.opt.on', 'On') : id === 'off' ? tr('p.opt.off', 'Off') : id === 'auto' ? tr('p.opt.auto', 'Auto') : String(id); }
  function audioSection(p) {
    var list = p.tracks().audio;
    var title = tr('p.audio.title', 'Audio track');
    if (!list.length) return [section(title, [status(p.isLive() ? tr('p.audio.liveOne', 'This channel exposes one audio track. Live tracks can be switched when the shell’s media engine remuxes the stream.') : tr('p.audio.vodOne', 'This title exposes one audio track on this device.'))])];
    return [section(title, list.map(function (t) { return row(t.label, t.code, t.current, function () { t.select(); renderPanel(); }); }))];
  }
  function videoSection(p) {
    var hasEngine = !!(window.relayShell && window.relayShell.media && typeof window.relayShell.media.info === 'function');
    var deintToast = { off: tr('p.deint.toastOff', 'Deinterlacing off'), on: tr('p.deint.toastOn', 'Deinterlacing on (re-encoding video)'), auto: tr('p.deint.toastAuto', 'Deinterlacing auto (re-encoding video)') };
    var deint = hasEngine ? chips([{ id: 'auto', label: optLabel('auto'), hint: tr('p.deint.autoHint', 'When the stream reports interlaced video') }, { id: 'on', label: optLabel('on') }, { id: 'off', label: optLabel('off') }], p.deinterlace(), function (id) { p.setDeinterlace(id); toast(deintToast[id] || deintToast.auto); }) : status(tr('p.deint.noEngine', 'Deinterlacing needs the desktop media engine (ffmpeg); it is not available in this app.'));
    return [
      section(tr('p.deint.title', 'Deinterlace'), [deint, hasEngine ? status(tr('p.deint.help', 'Auto uses the probed field order of movies and series; On also applies to Live TV. The picture is re-encoded, which costs CPU.')) : null]),
      section(tr('p.brightness', 'Brightness'), [stepper(p.brightness(), function (v) { return Math.round(v * 100) + '%'; }, function () { p.setBrightness(p.brightness() - 0.1); }, function () { p.setBrightness(p.brightness() + 0.1); }), status(tr('p.brightness.help', 'Or swipe / scroll vertically on the left half of the picture.'))]),
      section(tr('p.volume', 'Volume'), [stepper(p.volume(), function (v) { return Math.round(v * 100) + '%'; }, function () { p.setVolume(p.volume() - 0.1); }, function () { p.setVolume(p.volume() + 0.1); }), status(tr('p.volume.help', 'Or swipe / scroll vertically on the right half. iOS keeps the hardware volume in charge.'))]),
    ];
  }
  function subtitlesSection(p) {
    var tracks = p.tracks().subtitles, pr = p.prefs(), st = ui.subs, out = [];
    var langName = function (code) { return window.RelaySubtitles ? window.RelaySubtitles.languageName(code) : code; };
    var trackHint = function (t) { return t.lang ? (t.external ? tr('p.subs.downloadedLang', '{lang} · downloaded', { lang: langName(t.lang) }) : langName(t.lang)) : (t.external ? tr('p.subs.downloaded', 'Downloaded') : ''); };
    out.push(section(tr('p.subs.title', 'Subtitles'), tracks.map(function (t) { return row(t.label, trackHint(t), t.current, function () { t.select(); renderPanel(); }); })));
    out.push(section(tr('p.subs.size', 'Size'), [stepper(pr.subtitleSize, function (v) { return tr('p.subs.pt', '{n} pt', { n: v }); }, function () { p.setPrefs({ subtitleSize: pr.subtitleSize - 2 }); applyCueSize(); }, function () { p.setPrefs({ subtitleSize: pr.subtitleSize + 2 }); applyCueSize(); })]));
    out.push(section(tr('p.subs.prefLang', 'Preferred language'), [chips(LANGS.map(function (l) { return { id: l[0], label: l[0] === 'auto' ? tr('p.opt.auto', 'Auto') : l[1] }; }), pr.subtitleLang, function (id) { p.setPrefs({ subtitleLang: id, osLang: id === 'auto' ? pr.osLang : id }); })]));
    var appLang = languageSection(); if (appLang) out.push(appLang);
    var onlineTitle = tr('p.subs.online', 'Online subtitles');
    if (p.isLive()) { out.push(section(onlineTitle, [status(tr('p.subs.onlineVodOnly', 'Online subtitles are available for movies and series.'))])); return out; }
    var config = window.__relayConfig || {};
    // Keys live in protected storage (shell/keys.js, also editable in Settings ▸ Integrations).
    var K = window.__relayKeys, keyOf = function (n) { return K ? K.get(n) : ''; }, sourceOf = function (n) { return K ? K.source(n) : ''; };
    var keyMissing = !keyOf('opensubtitles'), ssMissing = !keyOf('subsource');
    function saveKey(name, input, label) {
      if (!K) return;
      K.save(name, input.value).then(function () { toast(input.value ? tr('p.subs.keySaved', '{service} key saved', { service: label }) : tr('p.subs.keyRemoved', '{service} key removed', { service: label })); renderPanel(); }, function (err) { ui.subs.status = err.message; ui.subs.error = true; renderPanel(); });
    }
    var keyHint = function (n, missing) { return sourceOf(n) === 'built-in' ? tr('p.subs.keyBuiltIn', 'Built-in key in use (type a key to replace it)') : sourceOf(n) === 'saved' ? tr('p.subs.keyYours', 'Your key is saved (type to replace, Save empty to remove)') : missing; };
    var services = [!ssMissing && 'SubSource', !keyMissing && 'OpenSubtitles'].filter(Boolean);
    // Results the player already fetched automatically when this title started.
    var auto = p.autoSubtitles && p.autoSubtitles();
    if (!st.results && !st.busy && !st.status && auto) {
      if (auto.state === 'searching') st.status = tr('p.subs.autoSearching', 'Looking for subtitles automatically…');
      else if (auto.error) { st.status = auto.error; st.error = true; }
      else { st.results = auto.results; st.status = auto.results.length ? tr('p.subs.autoFound', { one: '1 subtitle found automatically. Searched {sources}.', other: '{count} subtitles found automatically. Searched {sources}.' }, { count: auto.results.length, sources: joinTwo(auto.sources) }) : tr('p.subs.autoNone', 'No subtitles found automatically for “{query}”.', { query: auto.query.query }); }
    }
    var online = [];
    online.push(row(tr('p.subs.auto', 'Automatic subtitles'), pr.autoSubtitles === false ? tr('p.opt.off', 'Off') : tr('p.subs.autoHint', 'Loads the best subtitle in your preferred language when a title starts'), pr.autoSubtitles !== false, function () { p.setPrefs({ autoSubtitles: pr.autoSubtitles === false }); renderPanel(); }, { icon: 'wand-sparkles', static: true }));
    var searchLabel = st.busy ? tr('p.subs.searching', 'Searching…') : services.length ? tr('p.subs.search', 'Search {services}', { services: joinTwo(services) }) : tr('p.subs.searchAny', 'Search online subtitles');
    var searchHint = services.length ? [tr('p.subs.searchHint', 'By IMDb id, file hash and title'), pr.osToken ? tr('p.subs.osSignedIn', 'OpenSubtitles signed in') : null].filter(Boolean).join(' · ') : tr('p.subs.needKey', 'Add an API key below first');
    online.push(row(searchLabel, searchHint, false, function () { if (!st.busy) searchOnline(); }, { icon: 'search', static: true }));
    if (st.status) online.push(status(st.status, st.error));
    if (st.results) st.results.slice(0, 40).forEach(function (r) {
      var source = r.provider === 'subsource' ? 'SubSource' : 'OpenSubtitles';
      var downloads = r.downloads ? tr('p.subs.downloads', { one: '{count} download', other: '{count} downloads' }, { count: r.downloads.toLocaleString(locale()) }) : null;
      online.push(row(r.release || r.fileName, [source, r.languageName, r.hashMatch ? tr('p.subs.exact', 'exact match') : null, r.pack ? tr('p.subs.pack', 'season pack') : null, r.forced ? tr('p.subs.forced', 'forced only') : null, downloads, r.hearingImpaired ? tr('p.subs.hi', 'HI') : null, r.ai ? tr('p.subs.machine', 'machine') : null].filter(Boolean).join(' · '), false, function () { applyOnline(r); }, { icon: r.hashMatch ? 'badge-check' : 'file-text', static: true }));
    });
    out.push(section(onlineTitle, online));
    var save = tr('p.save', 'Save');
    var ssInput = el('input', { type: 'password', dir: 'ltr', placeholder: keyHint('subsource', tr('p.subs.ssPlaceholder', 'SubSource API key (API tab on subsource.net)')), value: '', onkeydown: function (e) { e.stopPropagation(); } });
    out.push(section('SubSource', [
      el('div', { class: 'rp-field' }, [ssInput, el('div', { class: 'rp-chip', text: save, onclick: function (e) { e.stopPropagation(); saveKey('subsource', ssInput, 'SubSource'); } })]),
      status(ssMissing ? tr('p.subs.ssHelp', 'A SubSource API key enables subtitles from subsource.net. It is kept in this device’s secure storage.') : ''),
    ]));
    var keyInput = el('input', { type: 'password', dir: 'ltr', placeholder: keyHint('opensubtitles', tr('p.subs.osPlaceholder', 'API key (free at opensubtitles.com/consumers)')), value: '', onkeydown: function (e) { e.stopPropagation(); } });
    out.push(section(tr('p.subs.osAccount', 'OpenSubtitles account'), [
      el('div', { class: 'rp-field' }, [keyInput, el('div', { class: 'rp-chip', text: save, onclick: function (e) { e.stopPropagation(); saveKey('opensubtitles', keyInput, 'OpenSubtitles'); } })]),
      (function () { var user = el('input', { type: 'text', dir: 'auto', placeholder: tr('p.subs.user', 'Username (optional, raises the quota)'), value: pr.osUser || '', onkeydown: function (e) { e.stopPropagation(); } }); var pass = el('input', { type: 'password', dir: 'ltr', placeholder: tr('p.subs.pass', 'Password'), onkeydown: function (e) { e.stopPropagation(); } });
        return el('div', { class: 'rp-field' }, [user, pass, el('div', { class: 'rp-chip', text: pr.osToken ? tr('p.subs.signedIn', 'Signed in') : tr('p.subs.signIn', 'Sign in'), onclick: function (e) { e.stopPropagation(); p.loginSubtitles(user.value, pass.value).then(function () { toast(tr('p.subs.signedInToast', 'Signed in to OpenSubtitles')); renderPanel(); }).catch(function (err) { ui.subs.status = err.message; ui.subs.error = true; renderPanel(); }); } })]); })(),
      status(keyMissing ? tr('p.subs.osHelp', 'An OpenSubtitles API key (free) adds results from opensubtitles.com. It is stored only on this device.') : ''),
    ]));
    return out;
  }
  function searchOnline() {
    var p = P(); ui.subs = { busy: true, status: tr('p.subs.searchingOnline', 'Searching online subtitles…'), error: false, results: null }; renderPanel();
    p.searchSubtitles().then(function (r) {
      var searched = tr('p.subs.searched', 'Searched {sources}.', { sources: joinTwo(r.sources) }) + (r.failures.length ? ' ' + r.failures.join(' · ') : '');
      ui.subs = { busy: false, results: r.results, error: false, status: r.results.length ? tr('p.subs.found', { one: '1 subtitle found. {searched}', other: '{count} subtitles found. {searched}' }, { count: r.results.length, searched: searched }) : tr('p.subs.none', 'No subtitles found for “{query}”. {searched}', { query: r.query.query, searched: searched }) };
      renderPanel();
    }).catch(function (err) { ui.subs = { busy: false, results: null, error: true, status: err.message }; renderPanel(); });
  }
  function applyOnline(result) {
    var p = P(); ui.subs.status = tr('p.subs.downloading', 'Downloading {name}…', { name: result.release || tr('p.subs.aSubtitle', 'subtitle') }); ui.subs.error = false; renderPanel();
    p.applySubtitle(result).then(function (track) {
      // Forced/partial tracks (only the foreign-language lines) are often not labelled as such.
      var lines = track && typeof track.cueCount === 'number' ? track.cueCount : -1;
      var partial = lines >= 0 && lines < PARTIAL_CUES;
      var loaded = tr('p.subs.loadedLang', 'Subtitles loaded: {lang}.', { lang: result.languageName });
      ui.subs.status = partial ? loaded + ' ' + tr('p.subs.partial', { one: 'Only 1 line — this looks like a forced (foreign-parts) track; choose another for full dialogue.', other: 'Only {count} lines — this looks like a forced (foreign-parts) track; choose another for full dialogue.' }, { count: lines }) : loaded;
      ui.subs.error = partial;
      toast(partial ? tr('p.subs.partialToast', 'Partial subtitles loaded') : tr('p.subs.loaded', 'Subtitles loaded')); renderPanel();
    }).catch(function (err) { ui.subs.status = err.message; ui.subs.error = true; renderPanel(); });
  }
  // ---- app language -------------------------------------------------------------------------------------------
  function languageSection() {
    var I = i18n(); if (!I) return null;
    var options = [{ id: 'auto', label: tr('p.opt.auto', 'Auto') }].concat(I.languages().map(function (l) { return { id: l.code, label: l.name }; }));
    return section(tr('p.lang.title', 'App language'), [chips(options, I.isAuto() ? 'auto' : I.locale(), function (id) {
      try { I.setLocale(id === 'auto' ? null : id); } catch (err) { warn('language change failed ' + (err && err.message)); }
    })]);
  }

  // ---- sleep timer (shell/sleep-timer.js) -----------------------------------------------------------------
  // Updated in place (classes and text), never re-rendered per tick: a TV remote keeps its focus on a chip.
  function sleepApi() { var t = window.__relaySleepTimer; return t && typeof t.snapshot === 'function' ? t : null; }
  function sleepChoice(snap) { return !snap || !snap.active ? 'off' : snap.endOfEpisode ? 'eoe' : String(snap.minutes); }
  function sleepRemaining(snap) { return clock(Math.ceil((snap.remainingMs || 0) / 1000)); }
  function sleepChoiceLabel(id) { return id === 'off' ? tr('p.opt.off', 'Off') : id === 'eoe' ? tr('p.sleep.eoe', 'End of episode') : tr('p.sleep.minutes', '{count} min', { count: Number(id) }); }
  function sleepStatusText(snap) {
    if (!snap || !snap.active) return tr('p.sleep.inactive', 'Playback keeps going until you stop it.');
    if (snap.endOfEpisode) return tr('p.sleep.stopsEoe', 'Playback stops when this title ends');
    return tr('p.sleep.stopsIn', 'Playback stops in {time}', { time: sleepRemaining(snap) });
  }
  function chooseSleep(id) {
    var timer = sleepApi(); if (!timer) return;
    try {
      if (id === 'off') { timer.cancel(); toast(tr('p.sleep.offToast', 'Sleep timer off')); return; }
      timer.set(id === 'eoe' ? timer.END_OF_EPISODE : Number(id));
      toast(tr('p.sleep.setToast', 'Sleep timer: {label}', { label: sleepChoiceLabel(id) }));
    } catch (err) {
      warn('sleep timer failed ' + (err && err.message));
      toast(tr('p.sleep.failed', 'Could not set the sleep timer: {error}', { error: err && err.message }));
    }
  }
  function sleepSection(p) {
    var title = tr('p.sleep.title', 'Sleep timer'), timer = sleepApi();
    if (!timer) return [section(title, [status(tr('p.sleep.unavailable', 'The sleep timer is not available in this build.'))])];
    var snap = timer.snapshot(), live = p.isLive(), current = sleepChoice(snap);
    var ids = ['off'].concat(timer.PRESETS.map(String)).concat(live ? [] : ['eoe']);
    var chipRow = el('div', { class: 'rp-chips rp-sleep-chips' }, ids.map(function (id) {
      return el('div', { class: 'rp-chip' + (id === current ? ' rp-on' : ''), 'data-sleep': id, role: 'button', 'aria-pressed': id === current ? 'true' : 'false', text: sleepChoiceLabel(id), onclick: function (e) { e.stopPropagation(); interact(); chooseSleep(id); } });
    }));
    var countdown = el('div', { class: 'rp-sleep-status', role: 'timer', text: sleepStatusText(snap) });
    return [section(title, [countdown, chipRow, live ? status(tr('p.sleep.eoeLive', 'End of episode is available for movies and series.')) : null, status(tr('p.sleep.help', 'When the timer ends, playback stops and the provider connection is released.'))])];
  }
  // Cluster pill while a timer runs: moon + time left (moon only for end of episode). Opens the Sleep tab.
  function sleepIndicator() {
    var timer = sleepApi(), snap = timer && timer.snapshot();
    if (!snap || !snap.active) return null;
    var btn = button('moon', '', function () { openPanel('sleep'); }, snap.endOfEpisode ? '' : sleepRemaining(snap));
    btn.classList.add('rp-sleep-ind', 'rp-on');
    labelSleepIndicator(btn, snap);
    return btn;
  }
  function labelSleepIndicator(btn, snap) {
    var title = snap.endOfEpisode ? tr('p.btn.sleepEoe', 'Sleep timer: stops when this title ends') : tr('p.btn.sleep', 'Sleep timer: {time} left', { time: sleepRemaining(snap) });
    btn.setAttribute('title', title); btn.setAttribute('aria-label', title);
    var span = btn.querySelector('span');
    if (span) { span.textContent = snap.endOfEpisode ? '' : sleepRemaining(snap); span.setAttribute('dir', 'ltr'); }
  }
  function syncSleep() {
    if (!ui.els) return;
    var timer = sleepApi(), snap = timer ? timer.snapshot() : null, active = !!(snap && snap.active), btn = ui.els.sleepBtn;
    if (active !== !!btn || (active && snap.endOfEpisode !== !btn.querySelector('span'))) renderClusters();
    else if (active) labelSleepIndicator(btn, snap);
    if (!ui.panel.open || ui.panel.section !== 'sleep') return;
    var id = sleepChoice(snap), panel = ui.els.panel;
    Array.prototype.forEach.call(panel.querySelectorAll('[data-sleep]'), function (c) { var on = c.getAttribute('data-sleep') === id; c.classList.toggle('rp-on', on); c.setAttribute('aria-pressed', on ? 'true' : 'false'); });
    var st = panel.querySelector('.rp-sleep-status'); if (st) st.textContent = sleepStatusText(snap);
  }

  // "HDR10 · 10-bit", plus where it came from (a title-name hint before the probe answers) and how an
  // SDR screen shows it. Format names (Dolby Vision, HDR10+, HDR10, HLG, SDR) stay untranslated.
  function dynamicRangeText(i) {
    var format = i.hdr || i.hdrHint, depth = i.bitDepth > 8 ? i.bitDepth + '-bit' : '';
    if (!format) return i.probed ? ['SDR', depth].filter(Boolean).join(' · ') : '—';
    var text = [format, depth, i.hdr ? '' : tr('p.info.hdrFromTitle', 'from the title name')].filter(Boolean).join(' · ');
    return i.displayHdr ? text : tr('p.info.toneMapped', '{format} · your display is SDR, shown tone-mapped', { format: text });
  }
  function infoSection(p) {
    var i = p.info(); if (!i) return [status(tr('p.info.nothing', 'Nothing is playing.'))];
    var engineNames = { direct: tr('p.engine.direct', 'Direct'), remux: tr('p.engine.remux', 'Remux (audio → AAC)'), transcode: tr('p.engine.transcode', 'Transcode (ffmpeg)'), mpegts: 'MPEG-TS (mpegts.js)', hls: tr('p.engine.hls', 'Native HLS'), native: tr('p.engine.native', 'Native'), 'native-app': window.__relayNativeVideo ? window.__relayNativeVideo.name : 'Native' };
    var type = i.live ? tr('p.info.liveTv', 'Live TV') : i.kind === 'episode' ? tr('p.info.episode', 'Series episode') : tr('p.info.movie', 'Movie');
    var videoText = (i.width && i.height ? i.width + '×' + i.height : '—') + (i.videoCodec ? ' · ' + i.videoCodec : '') + (i.fps ? ' · ' + i.fps + ' fps' : '') + (i.interlaced ? ' · ' + tr('p.info.interlaced', 'interlaced') : '');
    var subsText = i.subtitle + (i.subtitleCount ? ' (' + tr('p.info.available', { other: '{count} available' }, { count: i.subtitleCount }) + ')' : '');
    var bitrate = [i.bitrateMbps ? tr('p.info.measured', '{n} Mb/s measured', { n: i.bitrateMbps }) : '—', i.nominalBitrateMbps ? tr('p.info.nominal', '{n} Mb/s nominal', { n: i.nominalBitrateMbps }) : null].filter(Boolean).join(' · ');
    var pairs = [
      [tr('p.info.title', 'Title'), i.title], [tr('p.info.source', 'Source'), i.source || '—'], [tr('p.info.type', 'Type'), type],
      [tr('p.info.engine', 'Engine'), engineNames[i.engine] || i.engine], [tr('p.info.container', 'Container'), i.container || '—'],
      [tr('p.info.video', 'Video'), videoText], [tr('p.info.dynamicRange', 'Dynamic range'), dynamicRangeText(i)], [tr('p.info.audio', 'Audio'), (i.audio || '—') + (i.audioCodec ? ' · ' + i.audioCodec : '')], [tr('p.info.subtitles', 'Subtitles'), subsText],
      [tr('p.info.position', 'Position'), i.live ? tr('p.info.live', 'Live') : clock(i.position) + ' / ' + clock(i.duration)], [tr('p.info.buffer', 'Buffer ahead'), tr('p.info.seconds', '{n} s', { n: i.bufferedAhead })],
      [tr('p.info.bitrate', 'Bitrate'), bitrate],
      [tr('p.info.dropped', 'Dropped frames'), i.totalFrames ? tr('p.info.of', '{a} of {b}', { a: i.droppedFrames, b: i.totalFrames }) : '—'],
      [tr('p.info.speed', 'Speed'), i.speed + '×'], [tr('p.info.aspect', 'Aspect'), aspectLabel(i.aspect)], [tr('p.brightness', 'Brightness'), Math.round(i.brightness * 100) + '%'], [tr('p.volume', 'Volume'), i.muted ? tr('p.muted', 'Muted') : Math.round(i.volume * 100) + '%'], [tr('p.deint.title', 'Deinterlace'), optLabel(i.deinterlace)], [tr('p.info.stream', 'Stream'), i.stream],
    ];
    var grid = el('div', { class: 'rp-kv' });
    pairs.forEach(function (kv) { grid.appendChild(el('div', { text: kv[0] })); grid.appendChild(el('div', { text: String(kv[1]), title: String(kv[1]), dir: 'auto' })); });
    var actions = [row(tr('p.info.copy', 'Copy stream URL'), tr('p.info.copyHint', 'Includes your playlist credentials'), false, function () { p.copyStreamUrl(); }, { icon: 'copy', static: true })];
    var castInfo = p.cast() && p.cast().available();
    var castLabel = castInfo ? (castInfo.state === 'connected' ? tr('p.info.castConnected', '{label} · connected', { label: castInfo.label }) : castInfo.label) : tr('p.info.cast', 'AirPlay / Cast');
    actions.push(row(castLabel, castInfo ? tr('p.info.chooseDevice', 'Choose a device') : tr('p.info.noCast', 'Not available on this device'), false, function () { p.castPrompt(); }, { icon: 'airplay', static: true }));
    if (p.video() && typeof p.video().requestPictureInPicture === 'function') actions.push(row(tr('p.info.pip', 'Picture in Picture'), '', false, function () { p.pictureInPicture(); }, { icon: 'picture-in-picture-2', static: true }));
    return [section(tr('p.info.heading', 'Stream information'), [grid]), section(tr('p.info.actions', 'Actions'), actions)];
  }
  function keysSection() {
    var keys = [[tr('p.key.space', 'Space'), tr('p.keys.playPause', 'Play / pause')], ['← →', tr('p.keys.skip', 'Skip back / forward')], ['↑ ↓', tr('p.keys.upDown', 'Volume (movies) · channel (live)')], ['F', tr('p.keys.fullScreen', 'Full screen')], ['M', tr('p.keys.mute', 'Mute')], ['L', tr('p.keys.lock', 'Lock / unlock controls')], ['I', tr('p.keys.info', 'Stream info')], ['C', tr('p.keys.subtitles', 'Subtitles')], ['A', tr('p.keys.aspect', 'Cycle aspect ratio')], ['< >', tr('p.keys.speed', 'Slower / faster')], ['⌘T', tr('p.keys.toggleSubs', 'Toggle subtitles')], ['⌘L', tr('p.keys.channels', 'Channel list')], ['Esc', tr('p.keys.close', 'Close panel / player')], [tr('p.key.scroll', 'Scroll'), tr('p.keys.scroll', 'Brightness (left) · volume (right)')], [tr('p.key.dblclick', 'Double-click'), tr('p.keys.dblclick', 'Edges skip · centre full screen')]];
    var grid = el('div', { class: 'rp-keys' });
    // Key names stay left-to-right (← → keep their physical meaning on the keyboard).
    keys.forEach(function (k) { grid.appendChild(el('kbd', { text: k[0], dir: 'ltr' })); grid.appendChild(el('div', { text: k[1] })); });
    return [section(tr('p.keys.title', 'Keyboard'), [grid])];
  }

  // ---- subtitle cue size ---------------------------------------------------------------------------------
  var cueStyle = null;
  function applyCueSize() {
    var p = P(); if (!p) return;
    if (!cueStyle) { cueStyle = document.createElement('style'); cueStyle.id = 'rp-cue-style'; document.head.appendChild(cueStyle); }
    cueStyle.textContent = '.relay-video::cue{font-size:' + p.prefs().subtitleSize + 'px}';
  }

  // ---- keyboard --------------------------------------------------------------------------------------------
  window.addEventListener('keydown', function (e) {
    var p = P(), r = p && p.design(); if (!r || !r.state.player) return;
    var tag = e.target && e.target.tagName; if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    var block = function () { e.preventDefault(); e.stopImmediatePropagation(); };
    if (p.locked()) { if (e.key.toLowerCase() === 'l' && !e.metaKey && !e.ctrlKey) { p.setLocked(false); block(); return; } if (ui.els) ui.els.lock.__peek(); block(); return; }
    if (e.key === 'Escape' && ui.panel.open) { closePanel(); block(); return; }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    var k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (k === 'f') { toggleFullScreen(); block(); }
    else if (k === 'm') { p.toggleMute(); showIndicator(r.state.muted ? 'volume-x' : 'volume-2', r.state.muted ? tr('p.muted', 'Muted') : tr('p.unmuted', 'Unmuted'), null); block(); }
    else if (k === 'l') { p.setLocked(true); block(); }
    else if (k === 'i') { ui.panel.open && ui.panel.section === 'info' ? closePanel() : openPanel('info'); block(); }
    else if (k === 'c') { ui.panel.open && ui.panel.section === 'subtitles' ? closePanel() : openPanel('subtitles'); block(); }
    else if (k === 'a') { var a = p.cycleAspect(); showIndicator('ratio', tr('p.aspectIs', 'Aspect: {aspect}', { aspect: aspectLabel(a) }), null); refreshClusters(); block(); }
    else if ((k === '<' || k === '>') && !p.isLive()) { var speeds = (window.RelayPlayerPrefs && window.RelayPlayerPrefs.SPEEDS) || [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]; var i = speeds.indexOf(p.rate()); var next = speeds[Math.max(0, Math.min(speeds.length - 1, (i < 0 ? 2 : i) + (k === '>' ? 1 : -1)))]; p.setRate(next); showIndicator('gauge', next + '×', null); refreshClusters(); block(); }
    else if ((k === 'ArrowUp' || k === 'ArrowDown') && !p.isLive()) { adjustVolume(k === 'ArrowUp' ? 0.05 : -0.05); block(); }
  }, true);

  // The desktop design draws AirPlay and Picture-in-Picture buttons without handlers.
  document.addEventListener('click', function (e) {
    var t = e.target && e.target.closest ? e.target.closest('[title="AirPlay"],[title="Picture in Picture"]') : null;
    if (!t || !t.closest('[data-screen-label="Player"]')) return;
    e.stopPropagation(); interact();
    if (t.getAttribute('title') === 'AirPlay') P().castPrompt(); else P().pictureInPicture();
  }, true);

  // ---- wiring -----------------------------------------------------------------------------------------------
  function init() {
    var p = P(); if (!p) { warn('player missing'); return; }
    p.on('source', function () { ensure(); applyCueSize(); });
    p.on('lock', applyLocked);
    p.on('change', refreshClusters);
    p.on('tracks', function () { if (ui.panel.open && (ui.panel.section === 'subtitles' || ui.panel.section === 'audio')) renderPanel(); });
    p.on('time', function () { if (ui.els && ui.els.scrub) updateScrub(); });
    p.on('buffering', function (on) { if (ui.els && ui.els.spinner) ui.els.spinner.classList.toggle('rp-show', !!on); });
    bindSeekbar();
    p.on('controls', function (s) { if (ui.els && ui.kind === 'desktop') ui.els.cluster.classList.toggle('rp-hidden', !s.visible || p.locked()); });
    if (prefsApi()) prefsApi().subscribe(function () { applyCueSize(); });
    var I = i18n();
    if (I) I.onChange(function () { applyDirection(); refreshClusters(); if (ui.panel.open) renderPanel(); });
    var timer = sleepApi();
    if (timer && typeof timer.onChange === 'function') timer.onChange(syncSleep);
    setInterval(function () { var t = sleepApi(); if (ui.els && t && t.snapshot().active) syncSleep(); }, SLEEP_TICK_MS);
    setInterval(ensure, ENSURE_MS);
    applyCueSize();
  }
  window.__relayPlayerUI = Object.freeze({
    open: openPanel, close: closePanel, toast: toast, isFullScreen: isFullScreen, toggleFullScreen: toggleFullScreen,
    back: function () { if (ui.panel.open) { closePanel(); return true; } if (P() && P().locked()) { if (ui.els) ui.els.lock.__peek(); return true; } return false; },
    state: function () { var I = i18n(); return { kind: ui.kind, panel: ui.panel.open ? ui.panel.section : null, locked: !!(P() && P().locked()), touch: isTouch, dir: I ? I.dir() : 'ltr' }; },
  });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
