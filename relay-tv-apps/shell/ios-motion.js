// Movement on the iPhone screens. Pages slide sideways: tabs in their order, opened pages in from the right.
// The old page is a lifeless copy that leaves while the real one arrives. Sheets and the player drop away on
// closing. Only transform and opacity change; with Reduce Motion on, everything switches at once.
(function () {
  'use strict';
  var PAGE_MS = 380, LEAVE_MS = 280, EASE = 'cubic-bezier(.32,.72,0,1)', PARALLAX = 0.28, EDGE_PX = 24, HEAD_PX = 90, BACK_PX = 70;
  var TABS = ['home', 'live', 'series', 'movies'];
  var last = Object.create(null), running = Object.create(null);

  function isOff() { return !Element.prototype.animate || window.matchMedia('(prefers-reduced-motion: reduce)').matches; }

  // ---- pages ---------------------------------------------------------------------------------------
  /** How the page `b` follows the page `a`: { dir: 1 forward or -1 back, isPush }, or null for no movement. */
  function step(a, b) {
    if (!a || a.id === b.id) return null;
    if (a.tab !== b.tab) return { dir: TABS.indexOf(b.tab) > TABS.indexOf(a.tab) ? 1 : -1, isPush: false };
    return a.depth === b.depth ? null : { dir: b.depth > a.depth ? 1 : -1, isPush: true };
  }
  function lifeless(node) {
    ['id', 'role', 'aria-label', 'data-screen-label', 'data-ios-scroll', 'tabindex'].forEach(function (name) { node.removeAttribute(name); });
    Array.prototype.forEach.call(node.children, lifeless);
  }
  /** A copy of what `scroller` shows now, without anything below its visible part. */
  function ghostOf(scroller) {
    var ghost = document.createElement('div'), inner = scroller.cloneNode(false), bottom = scroller.getBoundingClientRect().bottom;
    (function copy(from, to, depth) {
      Array.prototype.forEach.call(from.childNodes, function (n) {
        if (n.nodeType === 1 && depth < 4 && n.getBoundingClientRect().top > bottom) return;
        var isDeep = n.nodeType !== 1 || depth >= 3, twin = n.cloneNode(isDeep); to.appendChild(twin);
        if (!isDeep) copy(n, twin, depth + 1);
      });
    })(scroller, inner, 0);
    var rows = scroller.querySelectorAll('.ix-row'), twins = inner.querySelectorAll('.ix-row'), top = scroller.scrollTop;
    lifeless(inner); ghost.className = 'ix-ghost'; ghost.setAttribute('aria-hidden', 'true'); ghost.appendChild(inner);
    return { el: ghost, place: function () {
      scroller.parentElement.insertBefore(ghost, scroller.nextSibling); inner.scrollTop = top;
      Array.prototype.forEach.call(twins, function (r, i) { if (rows[i].scrollLeft) r.scrollLeft = rows[i].scrollLeft; });
    } };
  }
  /** A copy of a sheet's title and back button; it leaves with the old page while the new ones arrive. */
  function headOf(scroller) {
    var head = scroller.previousElementSibling; if (!head || !head.classList.contains('ix-fhead')) return null;
    var copy = document.createElement('div'); copy.className = 'ix-head-ghost'; copy.setAttribute('aria-hidden', 'true');
    Array.prototype.forEach.call(head.children, function (n) { if (!n.classList.contains('ix-head-ghost')) copy.appendChild(n.cloneNode(true)); });
    lifeless(copy);
    return { head: head, copy: copy };
  }
  /** The two headers change places. Returns the animations, or none for a page without its own header. */
  function swapHeads(h, dir, time) {
    if (!h || !h.head.isConnected) return [];
    var own = function (box, cls) { return Array.prototype.filter.call(box.children, function (n) { return n.classList.contains(cls); })[0]; };
    var at = function (px, opacity) { return { transform: 'translate3d(' + px + 'px,0,0)', opacity: opacity }; }, out = [];
    var title = own(h.head, 'ix-ftitle'), old = own(h.copy, 'ix-ftitle'), back = own(h.head, 'ix-back'), oldBack = own(h.copy, 'ix-back');
    h.head.appendChild(h.copy);
    if (title) out.push(title.animate([at(dir * HEAD_PX, 0), at(0, 1)], time));
    if (old) out.push(old.animate([at(0, 1), at(-dir * HEAD_PX, 0)], time));
    if (back && oldBack) oldBack.remove(); // it stays where it is
    else if (back) out.push(back.animate([{ opacity: 0 }, { opacity: 1 }], time));
    else if (oldBack) out.push(oldBack.animate([{ opacity: 1 }, { opacity: 0 }], time));
    return out;
  }
  function slide(name, scroller, ghost, how, head) {
    if (running[name]) running[name]();
    var away = how.isPush ? PARALLAX : 1, inFrom = how.dir > 0 ? 100 : -100 * away, outTo = how.dir > 0 ? -100 * away : 100, x = function (v) { return 'translate3d(' + v + '%,0,0)'; };
    var time = { duration: PAGE_MS, easing: EASE };
    ghost.place(); var heads = swapHeads(head, how.dir, time);
    ghost.el.style.zIndex = how.isPush && how.dir > 0 ? '0' : '2'; scroller.style.zIndex = '1';
    scroller.setAttribute('data-ix-moving', '1');
    var enter = scroller.animate([{ transform: x(inFrom) }, { transform: x(0) }], time), exit = ghost.el.animate([{ transform: x(0) }, { transform: x(outTo) }], time);
    function done() { if (running[name] !== done) return; delete running[name]; enter.cancel(); exit.cancel(); ghost.el.remove(); heads.forEach(function (a) { a.cancel(); }); if (head) head.copy.remove(); scroller.style.zIndex = ''; scroller.removeAttribute('data-ix-moving'); }
    running[name] = done; enter.onfinish = done; exit.onfinish = done;
  }
  /** Called while the next screen is being drawn: the page still shows the old one. */
  function track(name, scroller, page) {
    var how = step(last[name], page); last[name] = page;
    if (!how || !scroller || !scroller.isConnected || isOff()) return;
    var ghost = ghostOf(scroller), head = headOf(scroller);
    Promise.resolve().then(function () { if (scroller.isConnected) { scroller.scrollTop = 0; slide(name, scroller, ghost, how, head); } });
  }
  function watch(c) {
    var s = c.state;
    if (s.player || s.q) { lens(s.tab); return; }
    var name = s.screen ? 'screen:' + s.screen : s.cat !== null && s.cat !== undefined ? 'cat:' + s.cat : '';
    track('page', c.sEl, { id: s.tab + '/' + name, tab: s.tab, depth: name ? 1 : 0 });
    if (s.settings) track('settings', document.querySelector('[data-screen-label="Settings"] .ix-body'), { id: 'settings/' + (s.sub || ''), tab: '', depth: s.sub ? (s.subStack || []).length + 1 : 0 });
    else delete last.settings;
    lens(s.tab);
  }

  // ---- leaving: sheets, title pages, the player ----------------------------------------------------
  /** Moves the element off the bottom (from wherever a finger left it), then runs `then`. */
  function leave(selector, then) {
    var el = typeof selector === 'string' ? document.querySelector(selector) : selector;
    if (!el || isOff()) { if (el) el.style.transform = ''; return then(); }
    if (el.__ixLeaving) return;
    el.__ixLeaving = true;
    var dim = el.previousElementSibling, from = el.style.transform || 'none', isDone = false;
    var move = el.animate([{ transform: from }, { transform: 'translate3d(0,105%,0)' }], { duration: LEAVE_MS, easing: 'cubic-bezier(.4,0,.9,.6)', fill: 'forwards' });
    if (dim && dim.classList.contains('ix-dim')) dim.animate([{ opacity: 1 }, { opacity: 0 }], { duration: LEAVE_MS, fill: 'forwards' });
    function done() { if (isDone) return; isDone = true; then(); setTimeout(function () { el.__ixLeaving = false; if (el.isConnected) { move.cancel(); el.style.transform = ''; } }, 60); }
    move.onfinish = done; setTimeout(done, LEAVE_MS + 120); // the page may be in the background
  }
  /** One title page follows another: the old one, as a lifeless copy, makes way to the left. */
  function swap(el, change) {
    if (!el || isOff()) { change(); if (el) toTop(el); return; }
    var ghost = el.cloneNode(true), from = scrollers(el); lifeless(ghost); ghost.setAttribute('aria-hidden', 'true'); ghost.classList.add('ix-page-ghost'); el.parentElement.insertBefore(ghost, el);
    scrollers(ghost).forEach(function (n, i) { n.scrollTop = from[i].scrollTop; });
    change(); toTop(el);
    var time = { duration: PAGE_MS, easing: EASE }, isDone = false;
    var enter = el.animate([{ transform: 'translate3d(100%,0,0)' }, { transform: 'none' }], time); ghost.animate([{ transform: 'none' }, { transform: 'translate3d(' + -100 * PARALLAX + '%,0,0)' }], Object.assign({ fill: 'forwards' }, time));
    function done() { if (isDone) return; isDone = true; ghost.remove(); }
    enter.onfinish = done; setTimeout(done, PAGE_MS + 200);
  }
  function scrollers(el) { return Array.prototype.filter.call(el.children, function (n) { return n.style.overflowY === 'auto'; }); }
  function toTop(el) { scrollers(el).forEach(function (n) { n.scrollTop = 0; }); }
  function leaving(selector, then) { return function () { leave(selector, then); }; }
  /** A sheet let go before it was pulled far enough. */
  function settle(el) { var from = el.style.transform; el.style.transform = ''; if (from && !isOff()) el.animate([{ transform: from }, { transform: 'none' }], { duration: 260, easing: EASE }); }

  // A swipe from the left edge goes back, as everywhere on iOS.
  document.addEventListener('touchstart', function (e) {
    var t = e.touches[0]; if (e.touches.length !== 1 || t.clientX > EDGE_PX || e.target.closest('.ixp-stage')) return; // the picture has its own gestures
    var el = e.target, y = t.clientY;
    function end(ev) {
      el.removeEventListener('touchend', end); el.removeEventListener('touchcancel', end);
      var u = ev.changedTouches[0]; if (ev.type !== 'touchend' || u.clientX - t.clientX < BACK_PX || Math.abs(u.clientY - y) > u.clientX - t.clientX) return;
      var back = Array.prototype.filter.call(document.querySelectorAll('[role="button"][aria-label="Back"]'), function (b) { var r = b.getBoundingClientRect(); return r.width && b.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); })[0];
      if (back) back.click();
    }
    el.addEventListener('touchend', end); el.addEventListener('touchcancel', end);
  }, { passive: true });

  function lens(tab) { if (window.__relayIosPill) window.__relayIosPill.show(TABS.indexOf(tab)); }
  window.__relayIosMotion = Object.freeze({ watch: watch, leave: leave, swap: swap, leaving: leaving, settle: settle, step: step, isOff: isOff });
})();
