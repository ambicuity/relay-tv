// The tab bar's glass: it rests under the selected tab, and lifts, slides and settles when another is chosen,
// magnifying the icons it passes. It can also be dragged along the bar.
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else if (root.document) root.__relayIosPill = api.mount(root);
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  var MOVE_MS = 520, STEPS = 30, LIFT = 1.16, SLOP_PX = 7, STRAY_MS = 60, FOLLOW = 0.35;
  /** A lightly damped spring from 0 to 1: a small overshoot, then rest. */
  function spring(t) { return t >= 1 ? 1 : 1 - Math.exp(-6.5 * t) * (Math.cos(5.5 * t) + 6.5 / 5.5 * Math.sin(5.5 * t)); }
  /** 0 at rest, 1 while travelling. */
  function lift(t) { return Math.min(1, t / 0.18) * Math.min(1, Math.max(0, (1 - t) / 0.42)); }
  /** Positions of the glass from x to `to`: [{ x, scale }], starting at the scale it already has. */
  function path(from, to, scale) {
    var out = [];
    for (var i = 0; i <= STEPS; i++) { var t = i / STEPS; out.push({ x: from + (to - from) * spring(t), scale: Math.max(1 + (LIFT - 1) * lift(t), 1 + (scale - 1) * (1 - t)) }); }
    return out;
  }
  function nearest(x, centres) { return centres.reduce(function (best, v, i) { return Math.abs(v - x) < Math.abs(centres[best] - x) ? i : best; }, 0); }

  function mount(window) {
    var document = window.document, current = -1, at = { x: 0, scale: 1 }, anims = [], drag = null, frame = 0, endedAt = 0;
    function bar() { return document.querySelector('.ix-tabs'); }
    function glass() { return document.querySelector('.ix-lens'); }
    function tabs() { return Array.prototype.slice.call(document.querySelectorAll('.ix-tabs > .ix-tab')); }
    function isOff() { return !window.Element.prototype.animate || window.matchMedia('(prefers-reduced-motion: reduce)').matches; }
    function outer(p) { return 'translate3d(' + p.x + 'px,0,0) scale(' + p.scale + ')'; }
    function inner(p) { return 'translate3d(' + -p.x + 'px,0,0)'; }
    function put(p) { var g = glass(); at = p; if (!g) return; g.style.transform = outer(p); g.firstElementChild.style.transform = inner(p); }
    /** Where the glass is on screen now, also halfway through a movement. */
    function seen() {
      var g = glass(); if (!anims.length || !g) return at;
      var m = new window.DOMMatrix(window.getComputedStyle(g).transform); return { x: m.e, scale: m.a };
    }
    function stop() { anims.forEach(function (a) { a.cancel(); }); anims = []; }
    function size() {
      var g = glass(), b = bar(), t = tabs(); if (!g || !b || !t.length) return false;
      g.style.width = t[0].offsetWidth + 'px'; g.firstElementChild.style.width = b.clientWidth + 'px'; return true;
    }
    function move(index) {
      var t = tabs()[index], g = glass(); if (!t || !g) return;
      var from = seen(), to = { x: t.offsetLeft, scale: 1 }; stop(); put(to);
      if (isOff() || Math.abs(from.x - to.x) < 1 && from.scale < 1.01) { g.removeAttribute('data-up'); return; }
      var points = path(from.x, to.x, from.scale); g.setAttribute('data-up', '1');
      anims = [g.animate(points.map(function (p) { return { transform: outer(p) }; }), { duration: MOVE_MS }), g.firstElementChild.animate(points.map(function (p) { return { transform: inner(p) }; }), { duration: MOVE_MS })];
      var mine = anims; anims[0].onfinish = function () { if (anims === mine) anims = []; };
      window.setTimeout(function () { if (anims === mine || !anims.length && !drag) g.removeAttribute('data-up'); }, MOVE_MS * 0.6);
    }
    /** The selected tab, told on every redraw; the glass moves once the page has it. */
    function show(index) {
      if (index === current || index < 0) return;
      var isFirst = current < 0; current = index;
      window.Promise.resolve().then(function () { if (!size()) { current = -1; return; } if (isFirst) put({ x: tabs()[index].offsetLeft, scale: 1 }); else if (!drag) move(index); });
    }
    function follow() {
      frame = 0; if (!drag || !drag.isOn) return;
      var want = Math.max(0, Math.min(bar().clientWidth - glass().offsetWidth, drag.x - drag.grip)), next = { x: at.x + (want - at.x) * FOLLOW, scale: at.scale + (LIFT - at.scale) * FOLLOW };
      put(next); if (Math.abs(want - next.x) > 0.3 || LIFT - next.scale > 0.002) frame = window.requestAnimationFrame(follow);
    }
    document.addEventListener('touchstart', function (e) {
      var b = e.target.closest && e.target.closest('.ix-tabs'); if (!b || e.touches.length !== 1 || drag) return;
      var el = e.target, left = b.getBoundingClientRect().left, x = e.touches[0].clientX - left;
      drag = { x: x, start: x, grip: glass().offsetWidth / 2, isOn: false };
      function moved(ev) {
        drag.x = ev.touches[0].clientX - left;
        if (!drag.isOn && Math.abs(drag.x - drag.start) > SLOP_PX) { drag.isOn = true; var now = seen(); stop(); put(now); glass().setAttribute('data-up', '1'); }
        if (drag.isOn && !frame) frame = window.requestAnimationFrame(follow);
      }
      function end(ev) {
        el.removeEventListener('touchmove', moved); el.removeEventListener('touchend', end); el.removeEventListener('touchcancel', end);
        var d = drag; drag = null; if (!d.isOn) return;
        endedAt = Date.now(); if (ev.cancelable) ev.preventDefault();
        var index = ev.type === 'touchend' ? nearest(d.x, tabs().map(function (t) { return t.offsetLeft + t.offsetWidth / 2; })) : current;
        if (index === current) return move(index);
        endedAt = 0; tabs()[index].click(); endedAt = Date.now();
      }
      el.addEventListener('touchmove', moved, { passive: true }); el.addEventListener('touchend', end, { passive: false }); el.addEventListener('touchcancel', end);
    }, { passive: true });
    // The click a finished drag may leave behind must not choose the tab under the finger's start.
    document.addEventListener('click', function (e) { if (Date.now() - endedAt < STRAY_MS && e.target.closest && e.target.closest('.ix-tabs')) { endedAt = 0; e.stopPropagation(); e.preventDefault(); } }, true);
    window.addEventListener('resize', function () { if (current >= 0 && size()) { stop(); put({ x: tabs()[current].offsetLeft, scale: 1 }); } });
    return Object.freeze({ show: show });
  }
  return Object.freeze({ mount: mount, path: path, spring: spring, nearest: nearest });
});
