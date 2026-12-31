// "Other sources" on the iPhone's title page: a panel grows out of the button and lists every version of the
// title in the saved playlists (matching: shell/ios-source-match.js, looks: shell/ios-sources.css). A version of
// the open playlist slides in as its own page; one of another playlist opens that playlist first.
(function () {
  'use strict';
  var EDGE = 12, MAX_HEIGHT = 430, MIN_HEIGHT = 220, OPEN_MS = 300, CLOSE_MS = 180, EASE = 'cubic-bezier(.2,.9,.25,1)', NEXT_KEY = 'relay.phone.open-title';
  var ADULT = /adult|xxx|18\+/i;
  var panel = null; // { root, box, asked }

  function el(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; }
  function motion() { return window.__relayIosMotion; }
  function accounts() { return window.__relayIosAccounts; }
  function kindOf(item) { return String(item.kind).toLowerCase() === 'series' ? 'series' : 'movie'; }

  // ---- finding -------------------------------------------------------------------------------------
  function openLibrary() { return window.relayShell.catalog.get(); }
  /** The saved playlists with their lists of titles, one after another: each can be very large. */
  function search(item) {
    var A = accounts(), active = A && A.active(), list = A ? A.list() : [], P = window.__relayProfiles, isKids = !!P && P.isKids(), out = { same: [], similar: [], missing: [] }, title = item.title;
    if (!active) list = [{ id: '', name: window.__relayLive.playlist.name, color: 'var(--ix-accent)', active: true }];
    var sorted = list.filter(function (a) { return a.active; }).concat(list.filter(function (a) { return !a.active; }));
    return sorted.reduce(function (before, a) {
      return before.then(function () { return a.active ? openLibrary() : A.library(a.id); }).then(function (catalog) {
        if (!catalog || !catalog.movies) { if (a.type !== 'm3u') out.missing.push(a.name); return; }
        var hidden = window.__relayIosStore.hidden(String(catalog.libraryId || catalog.playlist.host || 'default'), kindOf(item) === 'series' ? 'series' : 'movies');
        var allow = function (_, category) { return !window.RelayIosSourceMatch.isHidden(hidden, category) && !ADULT.test(category) && (!isKids || P.kidsCategory(category)); };
        if (a.active) title = window.RelayIosSourceMatch.nameIn(catalog, kindOf(item), item.sid) || title;
        var found = window.RelayIosSourceMatch.find({ title: title, kind: kindOf(item), library: sorted[0].id, sid: item.sid, year: item.year }, [{ id: a.id, catalog: catalog }], { allow: allow });
        var named = function (x) { return Object.assign({ account: a }, x); };
        out.same = out.same.concat(found.same.map(named)); out.similar = out.similar.concat(found.similar.map(named));
      });
    }, Promise.resolve()).then(function () { return out; });
  }

  // ---- the panel -----------------------------------------------------------------------------------
  /** Beside the button, on the side with more room, above the ad and inside the screen. */
  function place(box, button) {
    var r = button.getBoundingClientRect(), page = button.closest('[data-screen-label="Detail"]').getBoundingClientRect(), top = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--ix-top')) || 47;
    var above = r.bottom - page.top - top, below = page.bottom - r.top - EDGE, isUp = above >= below, room = Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, isUp ? above : below));
    box.style.left = page.left + EDGE + 'px'; box.style.maxHeight = room + 'px';
    if (isUp) box.style.bottom = window.innerHeight - r.bottom + 'px'; else box.style.top = r.top + 'px';
    box.style.transformOrigin = '70% ' + (isUp ? '100%' : '0%');
  }
  function badge(text, cls) { return el('span', cls ? 'ixs-badge ' + cls : 'ixs-badge', text); }
  function row(c, item, x) {
    var b = el('button', 'ixs-row'), tags = el('span', 'ixs-tags'); b.type = 'button';
    b.append(el('b', '', window.RelayIosFormat.cleanTitle(x.name)), el('span', 'ixs-cat', x.category));
    var home = badge(x.account.name, 'ixs-home'); home.style.setProperty('--c', x.account.color); tags.append(home);
    if (x.quality) tags.append(badge(x.quality));
    if (x.language) { var flag = el('span', 'ixs-flag', x.language.flag); flag.setAttribute('role', 'img'); flag.setAttribute('aria-label', x.language.name); tags.append(flag); }
    b.append(tags);
    if (x.isCurrent) { b.setAttribute('aria-current', 'true'); var tick = el('i', 'ixs-tick ix-i'), url = 'url("' + window.__relayIosUI.icon('check') + '")'; tick.style.webkitMaskImage = url; tick.style.maskImage = url; b.append(tick); }
    b.addEventListener('click', function () { close(function () { if (!x.isCurrent) choose(c, item, x); }); });
    return b;
  }
  function note(found) {
    if (found.missing.length) return 'Not searched: ' + found.missing.join(', ') + '. Open it once to include its titles.';
    return found.same.length < 2 && !found.similar.length ? 'No other version in your playlists.' : '';
  }
  function fill(c, item, found) {
    var list = el('div', 'ixs-list'), text = note(found);
    found.same.forEach(function (x) { list.append(row(c, item, x)); });
    if (found.similar.length) { list.append(el('div', 'ixs-head', 'Similar titles')); found.similar.forEach(function (x) { list.append(row(c, item, x)); }); }
    if (text) list.append(el('div', 'ixs-note', text));
    grow(list);
  }
  /** The spinner's small panel becomes the list. */
  function grow(content) {
    var box = panel.box, from = box.getBoundingClientRect().height; box.replaceChildren(content); box.removeAttribute('aria-busy');
    if (motion().isOff()) return;
    var to = box.getBoundingClientRect().height, time = { duration: OPEN_MS, easing: EASE };
    box.animate([{ height: from + 'px' }, { height: to + 'px' }], time); content.animate([{ opacity: 0 }, { opacity: 1 }], time);
  }
  function close(then) {
    var p = panel; if (!p) return; panel = null; document.removeEventListener('keydown', onKey, true);
    var isDone = false, done = function () { if (isDone) return; isDone = true; p.root.remove(); if (typeof then === 'function') then(); };
    if (motion().isOff()) return done();
    p.root.style.pointerEvents = 'none';
    p.box.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(.94)' }], { duration: CLOSE_MS, easing: 'ease-in', fill: 'forwards' }).onfinish = done; setTimeout(done, CLOSE_MS + 120);
  }
  function onKey(e) { if (e.key === 'Escape') { e.stopPropagation(); close(); } }
  function open(c, item, button) {
    if (panel || !button) return;
    var root = el('div', 'ixs-root'), away = el('div', 'ixs-away'), box = el('div', 'ixs'); box.tabIndex = -1;
    box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true'); box.setAttribute('aria-label', 'Other sources'); box.setAttribute('aria-busy', 'true');
    var wait = el('div', 'ixs-wait'); wait.append(el('div', 'ix-spin')); box.append(wait); root.append(away, box);
    var mine = panel = { root: root, box: box }; place(box, button); document.body.appendChild(root);
    away.addEventListener('click', function () { close(); }); document.addEventListener('keydown', onKey, true); box.focus({ preventScroll: true });
    if (!motion().isOff()) box.animate([{ opacity: 0, transform: 'scale(.86)' }, { opacity: 1, transform: 'none' }], { duration: OPEN_MS, easing: EASE });
    // The spinner is on screen before a large library keeps the phone busy.
    new Promise(function (r) { requestAnimationFrame(function () { setTimeout(r, 0); }); }).then(function () { return search(item); }).then(function (found) { if (panel === mine) fill(c, item, found); }, function (err) {
      console.warn('[relay-ios] other sources unavailable', err && err.message); if (panel === mine) grow(el('div', 'ixs-note', 'Your playlists could not be searched. Try again.'));
    });
  }

  // ---- opening a version ---------------------------------------------------------------------------
  function choose(c, item, x) {
    if (x.account.active) {
      var next = window.RelayIosData.titleById(kindOf(item), x.sid); if (!next) return c.toastMsg('That version is no longer in ' + x.account.name);
      return motion().swap(document.querySelector('[data-screen-label="Detail"]'), function () { window.__relayCatalogUI.openMobile(c, next); });
    }
    sessionStorage.setItem(NEXT_KEY, JSON.stringify({ account: x.account.id, kind: kindOf(item), sid: x.sid }));
    window.__relayIosUI.switchPlaylist(c, x.account.id, function () { sessionStorage.removeItem(NEXT_KEY); });
  }
  /** After another playlist was opened for one of its titles: shows that title. */
  function resume(c) {
    var saved = sessionStorage.getItem(NEXT_KEY); if (!saved || !window.__relayLive) return; sessionStorage.removeItem(NEXT_KEY);
    var want = null; try { want = JSON.parse(saved); } catch (e) { return; }
    var item = want && window.RelayIosData.titleById(want.kind === 'series' ? 'series' : 'movie', want.sid);
    if (item) window.__relayCatalogUI.openMobile(c, item); else c.toastMsg('That version is no longer in ' + window.__relayLive.playlist.name);
  }
  window.__relayIosSources = Object.freeze({ open: open, resume: resume });
})();
