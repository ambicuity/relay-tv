// The iPhone's video screen: one stage that is upright or turned to full screen (the video never moves in
// the page), its controls, scrubbing, jumps and subtitles. Playback itself is shell/player.js.
(function () {
  'use strict';
  var M = window.RelayIosScrub;
  var HIDE_MS = 3500, PAINT_MS = 200, DOUBLE_MS = 320, SLOP_PX = 8, SWIPE_S = 120, SETTLE_S = 1.5, SETTLE_MS = 10000, FLIP_MS = 420, NEXT_S = 40;
  var EASE = 'cubic-bezier(.32,.72,0,1)', PORTRAIT_CUES = 0.72;
  var c = null, isShown = true, lastUse = 0, drag = null, target = null, lastTap = { at: 0, side: 0 }, draggedAt = 0, flash = 0, nextFor = null, cueText = '';

  function P() { return window.__relayPlayer; }
  function stage() { return document.querySelector('.ixp-stage'); }
  function part(name) { var s = stage(); return s && s.querySelector('.ixp-' + name); }
  function isFull() { return !!(c && c.state.land); }
  function isLive() { return !!(c && c.state.player && c.state.player.live); }
  function isMotionOff() { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; }
  function clock(seconds) { var s = Math.max(0, Math.floor(seconds)), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), two = function (n) { return (n < 10 ? '0' : '') + n; }; return (h ? h + ':' + two(m) : m) + ':' + two(s % 60); }
  /** Where the title is, or is on its way to: a jump or scrub counts from the moment the finger lifts. */
  function position() { return drag && drag.at !== undefined ? drag.at : target ? target.at : P().position(); }

  // ---- showing and hiding the controls -------------------------------------------------------------
  function show(on) { isShown = on; lastUse = Date.now(); paint(); }
  function used() { lastUse = Date.now(); }
  function isPanelOpen() { return !!document.querySelector('.rp-panel.rp-show'); }

  // ---- seeking -------------------------------------------------------------------------------------
  function go(seconds) { target = { at: seconds, until: Date.now() + SETTLE_MS }; P().seekTo(seconds); paint(); }
  function jump(direction) {
    used();
    if (isLive()) return;
    var step = P().skipSeconds(), to = M.jump(position(), direction, step, P().duration());
    if (to === null) P().skip(direction); else go(to);
    var hint = part('hint'); if (!hint) return;
    hint.textContent = (direction < 0 ? '−' : '+') + step + ' s'; hint.setAttribute('data-side', direction < 0 ? 'back' : 'forward'); hint.setAttribute('data-on', '1');
    clearTimeout(flash); flash = setTimeout(function () { hint.removeAttribute('data-on'); }, 600);
  }
  function settle() { if (target && (Math.abs(P().position() - target.at) < SETTLE_S || Date.now() > target.until)) target = null; }

  // ---- touch: scrub on the bar, swipe on the picture -------------------------------------------------
  document.addEventListener('pointerdown', function (e) {
    var s = e.target.closest && e.target.closest('.ixp-stage'); if (!s || !P() || drag) return;
    used();
    var bar = e.target.closest('.ixp-bar'), hasTime = !isLive() && P().duration() > 0;
    if (!bar && e.target.closest('[role="button"], .rp-panel, .rp-panel-backdrop, .rp-lock, .ixp-err')) return;
    drag = { id: e.pointerId, bar: bar, rect: (bar || s).getBoundingClientRect(), x: 0, y: 0, hasTime: hasTime, brightness: P().brightness() };
    var at = local(e); drag.x = drag.startX = at.x; drag.y = drag.startY = at.y;
    if (!bar || !hasTime) return;
    drag.mode = 'seek'; drag.fraction = M.clamp(at.x / at.width, 0, 1); drag.at = drag.fraction * P().duration();
    s.setAttribute('data-scrub', '1'); isShown = true; paint();
  });
  function local(e) { return M.toLocal(e.clientX, e.clientY, drag.rect, isFull()); }
  document.addEventListener('pointermove', function (e) {
    if (!drag || e.pointerId !== drag.id) return;
    var at = local(e), dx = at.x - drag.startX, dy = at.y - drag.startY;
    used();
    if (!drag.mode) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < SLOP_PX) return;
      drag.mode = Math.abs(dx) > Math.abs(dy) ? drag.hasTime ? 'swipe' : 'none' : isFull() && drag.startX < at.width / 2 ? 'light' : 'none';
      drag.from = position();
      if (drag.mode === 'swipe') stage().setAttribute('data-scrub', '1');
    }
    draggedAt = Date.now();
    var total = P().duration();
    if (drag.mode === 'seek') { drag.fraction = M.step(drag.fraction, at.x - drag.x, at.width, Math.abs(at.y - at.height / 2)); drag.at = drag.fraction * total; }
    if (drag.mode === 'swipe') drag.at = M.clamp(drag.from + dx / at.width * SWIPE_S, 0, total);
    if (drag.mode === 'light') P().setBrightness(drag.brightness - dy / at.height);
    drag.x = at.x; drag.y = at.y;
    paint();
  });
  function lift(e) {
    if (!drag || e.pointerId !== drag.id) return;
    var done = drag; drag = null;
    if (stage()) stage().removeAttribute('data-scrub');
    if (e.type === 'pointerup' && done.at !== undefined) go(M.jump(done.at, 0, 0, P().duration())); else paint();
  }
  document.addEventListener('pointerup', lift); document.addEventListener('pointercancel', lift);
  /** A tap on the picture: shows or hides the controls at once; a second one at a side jumps. */
  function tap(e) {
    if (Date.now() - draggedAt < 300 || e.target.closest('.ixp-bar, .rp-panel, .rp-panel-backdrop, .rp-lock')) return;
    var at = M.toLocal(e.clientX, e.clientY, stage().getBoundingClientRect(), isFull()), side = M.side(at.x, at.width), now = Date.now();
    var isDouble = side !== 0 && side === lastTap.side && now - lastTap.at < DOUBLE_MS;
    lastTap = { at: now, side: side };
    if (isDouble) return jump(side);
    show(!isShown);
  }

  // ---- full screen ---------------------------------------------------------------------------------
  /** Turns the picture between its place on the page and the whole screen, in one movement. */
  function turn(full) {
    if (isFull() === full) return;
    if (window.__relayPlayerUI) window.__relayPlayerUI.close();
    var el = stage(), from = el.getBoundingClientRect(); used(); isShown = true; drag = null;
    c.setState({ land: full, landCtl: true }, function () {
      paint();
      if (isMotionOff() || !el.animate) return;
      var to = el.getBoundingClientRect(), dx = from.left + from.width / 2 - to.left - to.width / 2, dy = from.top + from.height / 2 - to.top - to.height / 2;
      var scale = full ? from.height / to.width : from.width / to.height; // turned boxes report swapped sides
      el.animate([{ transform: 'translate(' + dx + 'px,' + dy + 'px) rotate(' + (full ? 0 : 90) + 'deg) scale(' + scale + ')' }, { transform: full ? 'rotate(90deg)' : 'none' }], { duration: FLIP_MS, easing: EASE });
    });
  }

  // ---- subtitles -----------------------------------------------------------------------------------
  // Drawn here rather than by the system: its own placement runs under the screen's edges when turned.
  // The tracks taken over, held here on purpose: WebKit frees a track's script object while the track lives
  // on, and anything noted on the object goes with it.
  var taken = [];
  function take(t) { if (taken.indexOf(t) >= 0) return; taken = taken.concat([t]); t.addEventListener('cuechange', cues); }
  function isElsewhere(video) { return document.pictureInPictureElement === video || video.webkitPresentationMode === 'picture-in-picture' || !!video.webkitCurrentPlaybackTargetIsWireless; }
  function cues() {
    var box = part('cues'), video = P().video(); if (!box) return;
    var lines = [], elsewhere = video && isElsewhere(video);
    Array.prototype.forEach.call(video ? video.textTracks : [], function (t) {
      if (t.kind !== 'subtitles' && t.kind !== 'captions') return;
      if (elsewhere) { if (taken.indexOf(t) >= 0 && t.mode === 'hidden') t.mode = 'showing'; return; }
      if (t.mode === 'showing') { t.mode = 'hidden'; take(t); }
      if (t.mode === 'hidden' && taken.indexOf(t) >= 0) Array.prototype.push.apply(lines, Array.prototype.slice.call(t.activeCues || []));
    });
    var text = lines.map(function (cue) { return cue.text; }).join('\n');
    if (text === cueText && !!box.childNodes.length === !!text) return;
    cueText = text;
    while (box.firstChild) box.removeChild(box.firstChild);
    lines.forEach(function (cue) {
      var line = document.createElement('div'), body = document.createElement('span');
      if (cue.getCueAsHTML) body.appendChild(cue.getCueAsHTML()); else body.textContent = window.RelayNativeCues ? window.RelayNativeCues.plain(cue.text) : cue.text;
      line.appendChild(body); box.appendChild(line);
    });
  }

  // ---- drawing -------------------------------------------------------------------------------------
  function flag(el, name, on) { if (on) el.setAttribute(name, '1'); else el.removeAttribute(name); }
  function write(name, text) { var el = part(name); if (el && el.textContent !== text) el.textContent = text; }
  function paint() {
    var s = stage(); if (!s || !P() || !c || !c.state.player) return;
    settle();
    if (isShown && !drag && !c.state.paused && !isPanelOpen() && Date.now() - lastUse > HIDE_MS) isShown = false;
    var total = isLive() ? 0 : P().duration(), at = position(), share = total > 0 ? M.clamp(at / total, 0, 1) : 0, video = P().video();
    flag(s, 'data-on', isShown && !P().locked()); flag(s, 'data-busy', P().isBuffering());
    flag(s, 'data-next', nextFor && nextFor.sid === c.state.player.sid && total > 0 && total - at < NEXT_S);
    var bar = part('bar');
    if (bar) {
      var ahead = video && total > 0 && video.buffered.length ? M.clamp(share + (video.buffered.end(video.buffered.length - 1) - video.currentTime) / total, share, 1) : 0;
      bar.style.setProperty('--at', share.toFixed(5)); bar.style.setProperty('--ahead', ahead.toFixed(4));
      bar.setAttribute('aria-valuenow', String(Math.round(share * 100))); bar.setAttribute('aria-valuetext', clock(at) + ' of ' + clock(total));
    }
    write('now', total > 0 ? clock(at) : isLive() ? '' : clock(at)); write('left', total > 0 ? '−' + clock(total - at) : ''); write('bubble', clock(at));
    var prefs = window.__relayPlayerPrefs, size = prefs ? prefs.get().subtitleSize : 22;
    s.style.setProperty('--cue', Math.round(size * (isFull() ? 1 : PORTRAIT_CUES)) + 'px');
    cues();
  }
  setInterval(paint, PAINT_MS);
  var shownId = '';

  // ---- values for the template ---------------------------------------------------------------------
  function stopping(run) { return function (e) { if (e && e.stopPropagation) e.stopPropagation(); used(); run(e); }; }
  function panel(section) { return stopping(function () { if (window.__relayPlayerUI) window.__relayPlayerUI.open(section); }); }
  function canPip() { var v = P() && P().video(); return !!v && !v.isRelayNative && !!(document.pictureInPictureEnabled || v.webkitSupportsPresentationMode && v.webkitSupportsPresentationMode('picture-in-picture')); }
  function values(component, v) {
    c = component;
    var p = c.state.player, icon = window.__relayIosUI.icon, prefs = window.__relayIosPrefs;
    if (!p) { taken = []; target = null; drag = null; nextFor = null; isShown = true; lastUse = Date.now(); return { stage: 'Stage', cls: 'ixp' }; }
    if (shownId !== p.sid + ':' + p.ch) { shownId = p.sid + ':' + p.ch; target = null; drag = null; taken = []; } // these belong to their title
    var full = isFull(), page = window.RelayIosWatch.page(c, p), hasNext = !!page.next && (!prefs || prefs.get('nextButton'));
    nextFor = hasNext ? { sid: p.sid } : null;
    return Object.assign({
      cls: full ? 'ixp ixp-full' : 'ixp', stage: full ? 'Landscape player' : 'Stage', isFull: full, isUpright: !full, isLive: !!p.live, isTitle: !p.live, hasNext: hasNext,
      captionCls: prefs && prefs.get('captionStyle') === 'Outline' ? 'ixp-cues ixp-outline' : 'ixp-cues',
      playIcon: './shell/ios-icons/' + (c.state.paused ? 'play' : 'pause') + '.svg', playLabel: c.state.paused ? 'Play' : 'Pause', step: P() ? P().skipSeconds() : 10, sizeIcon: icon(full ? 'minimize' : 'maximize'), sizeLabel: full ? 'Exit full screen' : 'Full screen',
      canPip: canPip(), canCast: !!(P() && P().cast() && P().cast().available()),
      tap: tap, toggle: stopping(function () { P().togglePlay(); }), back10: stopping(function () { jump(-1); }), forward10: stopping(function () { jump(1); }),
      more: panel('speed'), captions: panel('subtitles'), audio: panel('audio'), pip: stopping(function () { P().pictureInPicture(); }), cast: stopping(function () { P().castPrompt(); }), lock: stopping(function () { P().setLocked(true); }),
      size: stopping(function () { turn(!isFull()); }), upright: stopping(function () { turn(false); }), close: stopping(function () { window.__relayIosMotion.leave('.ixp', v.closePlayer); }),
    }, page, { playNext: stopping(function () { if (page.next) page.next.open(); }) });
  }
  window.__relayIosPlayer = Object.freeze({ values: values, position: position, turn: turn, isShown: function () { return isShown; } });
})();
