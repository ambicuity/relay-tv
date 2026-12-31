// Glue between the phone design and its iPhone front end (scripts/ios-templates.mjs): adds the values the
// templates draw, the playlist sheets, Home section editing and the touch gestures.
(function () {
  'use strict';
  var HOLD_MS = 450, HOLD_SLOP = 10, ROW_STEP = 64, DISMISS_PX = 90, ACCOUNT_TTL_MS = 60000, TICK_MS = 50;
  var zapping = 0, held = 0, lastHome = null, server = { at: 0, id: '', data: null, error: '' };
  document.documentElement.classList.add('relay-iphone');

  function S() { return window.__relayIosStore; }
  function A() { return window.__relayIosAccounts; }
  var OWN_ICONS = { settings: 'gear', 'sliders-horizontal': 'sliders', 'trash-2': 'trash', 'circle-help': 'question' };
  function icon(name) { return OWN_ICONS[name] ? './shell/ios-icons/' + OWN_ICONS[name] + '.svg' : new URL('vendor/lucide/icons/' + name + '.svg', document.baseURI).href; }

  // Listeners sit on the touched element: it keeps receiving its touch even if a redraw removes it.
  // ---- touch: tap, press and hold ------------------------------------------------------------------
  /** A click handler that ignores the click ending a press and hold. */
  function tap(run) { return function (e) { if (Date.now() - held < 700) return; run(e); }; }
  /** A touchstart handler: holding still opens `menu()` ({ title, items: [{ label, run }] }). */
  function hold(menu) {
    return function (e) {
      var t = e.touches && e.touches[0]; if (!t) return;
      var el = e.target, x = t.clientX, y = t.clientY, opened = false;
      var timer = setTimeout(function () { opened = true; held = Date.now(); choose(menu()); }, HOLD_MS);
      function moved(ev) { var m = ev.touches[0]; if (Math.abs(m.clientX - x) > HOLD_SLOP || Math.abs(m.clientY - y) > HOLD_SLOP) stop(); }
      // Lifting the finger after the menu opened must not click: not the row, and not the menu's backdrop.
      function lift(ev) { if (opened) { held = Date.now(); if (ev.cancelable) ev.preventDefault(); } stop(); }
      function stop() { clearTimeout(timer); el.removeEventListener('touchmove', moved); el.removeEventListener('touchend', lift); el.removeEventListener('touchcancel', stop); }
      el.addEventListener('touchmove', moved, { passive: true }); el.addEventListener('touchend', lift, { passive: false }); el.addEventListener('touchcancel', stop);
    };
  }
  function choose(menu) {
    window.__relayDropdown.open({ style: 'sheet', title: menu.title, options: menu.items.map(function (x, i) { return { label: x.label, value: i }; }), onPick: function (i) { menu.items[i].run(); } });
  }
  // Pulling a sheet down closes it, as sheets do on iOS (from its top edge, or once its list is at the top).
  document.addEventListener('touchstart', function (e) {
    var sheet = e.target.closest && e.target.closest('[data-ios-sheet]');
    if (!sheet || e.target.closest('[data-ios-drag]') || e.touches.length !== 1) return;
    var el = e.target, body = el.closest('[data-ios-scroll]'), startY = e.touches[0].clientY, dy = 0;
    if (body && body.scrollTop > 0) return;
    function move(ev) { dy = ev.touches[0].clientY - startY; sheet.style.transform = dy > 0 ? 'translateY(' + dy + 'px)' : ''; }
    function end() {
      el.removeEventListener('touchmove', move); el.removeEventListener('touchend', end); el.removeEventListener('touchcancel', end);
      if (dy > DISMISS_PX && sheet.previousElementSibling) sheet.previousElementSibling.click(); // leaves from where the finger left it
      else window.__relayIosMotion.settle(sheet);
    }
    el.addEventListener('touchmove', move, { passive: true }); el.addEventListener('touchend', end); el.addEventListener('touchcancel', end);
  }, { passive: true });
  /** Featured follows the finger sideways; its neighbours' pictures wait beside it. */
  function heroSwipe(hero) {
    return function (e) {
      var el = e.target, box = e.currentTarget || el.closest('.ix-hero'), track = box.querySelector('.ix-hero-track'), text = box.querySelector('.ix-hero-text');
      var x = e.touches[0].clientX, y = e.touches[0].clientY, dx = 0, isSideways = null, width = box.clientWidth, isStill = window.__relayIosMotion.isOff();
      if (box.__ixMoving) return;
      function at(d) { track.style.transform = d ? 'translate3d(' + d + 'px,0,0)' : ''; text.style.transform = d ? 'translate3d(' + d * 0.6 + 'px,0,0)' : ''; text.style.opacity = d ? String(Math.max(0, 1 - Math.abs(d) / width * 1.6)) : ''; }
      function move(ev) {
        var t = ev.touches[0]; dx = t.clientX - x;
        if (isSideways === null && Math.max(Math.abs(dx), Math.abs(t.clientY - y)) > HOLD_SLOP) isSideways = Math.abs(dx) > Math.abs(t.clientY - y);
        if (!isSideways) return;
        if (ev.cancelable) ev.preventDefault();
        if (!isStill) at(dx);
      }
      function end(ev) {
        ['touchmove', 'touchend', 'touchcancel'].forEach(function (n) { el.removeEventListener(n, n === 'touchmove' ? move : end); });
        if (!isSideways) return;
        var go = ev.type === 'touchend' && Math.abs(dx) > 50, change = function () { (dx < 0 ? hero.next : hero.previous)(); };
        if (isStill) { if (go) change(); return; }
        var to = go ? (dx < 0 ? -width : width) : 0, time = { duration: 300, easing: 'cubic-bezier(.32,.72,0,1)', fill: 'forwards' }; box.__ixMoving = true;
        var slide = track.animate([{ transform: 'translate3d(' + dx + 'px,0,0)' }, { transform: 'translate3d(' + to + 'px,0,0)' }], time);
        var fade = text.animate([{ transform: text.style.transform, opacity: text.style.opacity || 1 }, { transform: 'translate3d(' + to * 0.6 + 'px,0,0)', opacity: go ? 0 : 1 }], time);
        slide.onfinish = function () {
          if (go) change();
          Promise.resolve().then(function () { at(0); slide.cancel(); fade.cancel(); box.__ixMoving = false; if (go) text.animate([{ opacity: 0, transform: 'translate3d(' + (dx < 0 ? 36 : -36) + 'px,0,0)' }, { opacity: 1, transform: 'none' }], { duration: 260, easing: 'ease-out' }); });
        };
      }
      el.addEventListener('touchmove', move, { passive: false }); el.addEventListener('touchend', end); el.addEventListener('touchcancel', end);
    };
  }

  // ---- files ---------------------------------------------------------------------------------------
  /** WKWebView has no downloads: files (backups, reports) go through the iOS share sheet. */
  window.__relayShareFile = function (name, text, type) {
    var file = new File([text], name, { type: type });
    if (!navigator.canShare || !navigator.canShare({ files: [file] })) throw new Error('Sharing files is not available on this device.');
    return navigator.share({ files: [file] }).catch(function (err) { if (err && err.name !== 'AbortError') throw err; });
  };

  // ---- playlists -----------------------------------------------------------------------------------
  function failed(c, title) { return function (err) { c.setState({ iosBusy: '' }); c.confirm(title, err && err.message || 'Please try again.', 'OK', function () {}); }; }
  function reopened(summary) { if (window.__relayLibrary && summary) window.__relayLibrary.saveProvider(summary); location.reload(); }
  function stopPlayer() { if (window.__relayPlayer) window.__relayPlayer.stop(); }
  function nameOf(id) { return (A().list().filter(function (a) { return a.id === id; })[0] || {}).name || 'playlist'; }
  function switchPlaylist(c, id, onFail) {
    c.setState({ menu: null, settings: false, sub: null, subStack: [], iosBusy: 'Opening ' + nameOf(id) + '…' });
    stopPlayer();
    A().switchTo(id).then(reopened, function (err) { if (onFail) onFail(); failed(c, 'Couldn’t open ' + nameOf(id))(err); });
  }
  function deletePlaylist(c, id) {
    var name = nameOf(id);
    c.setState({ menu: null });
    c.confirm('Delete “' + name + '”?', 'The playlist and its login are removed from this iPhone.', 'Delete', function () {
      var open = A().active() && A().active().id === id;
      if (open) { stopPlayer(); c.setState({ iosBusy: 'Deleting ' + name + '…' }); }
      A().remove(id).then(function (r) {
        if (r.next === null) { c.setState({ sub: null, subStack: [] }); return c.toastMsg(name + ' deleted'); }
        if (r.next === '') { window.__relayLibrary.clear(); window.__relayOnboarding.replayOnNextLaunch(); }
        reopened(r.summary);
      }).catch(failed(c, 'Couldn’t delete ' + name));
    }, true);
  }
  function editPlaylist(c, id) {
    var d = A().details(id), m3u = d.type === 'm3u', plex = d.type === 'plex', signsIn = d.type === 'jellyfin' || d.type === 'emby';
    c.setState({ menu: null });
    window.__relayDropdown.dialog({ style: 'sheet', title: 'Edit details', message: m3u ? '' : plex ? 'To use another Plex server or account, add it as a new playlist.' : signsIn ? 'Leave the password empty to stay signed in. A new username signs in again.' : 'Leave the password empty to keep the current one.',
      fields: [{ name: 'name', label: 'Name', value: d.name }, { name: 'url', label: m3u ? 'Playlist URL' : 'Server', value: d.url }].filter(function (x) { return !plex || x.name === 'name'; }).concat(m3u || plex ? [] : [{ name: 'user', label: 'Username', value: d.user }, { name: 'pass', label: 'Password', secret: true }]),
      primary: { label: 'Save', run: function (v, update) { update({ status: 'Checking the playlist…' }); return A().edit(id, v).then(reopened); } } });
  }
  function loadServer(c) {
    var active = A().active(), id = active ? active.id : '';
    if (server.id === id && Date.now() - server.at < ACCOUNT_TTL_MS) return;
    server = { at: Date.now(), id: id, data: server.id === id ? server.data : null, error: '' };
    window.relayShell.provider.account().then(function (data) { server.data = data; }, function (err) { server.error = err && err.message || 'Unavailable'; }).then(function () { c.setState({}); });
  }
  function serverRows() {
    var d = server.data, wait = server.error ? 'Unavailable' : '…', date = d && d.expires ? new Date(d.expires).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : 'Never';
    var status = { icon: icon('wifi'), label: 'Status:', value: d ? String(d.status || 'Unknown').toUpperCase() : wait };
    if (d && d.typeLabel) return [status, { icon: icon('list'), label: 'Type:', value: d.typeLabel }].concat(d.typeLabel === 'M3U' ? [] : [{ icon: icon('server'), label: 'Server:', value: d.server }]);
    return [status, { icon: icon('waypoints'), label: 'Connections:', value: d ? d.activeConnections + '/' + d.maxConnections : wait }, { icon: icon('calendar-days'), label: 'Expiration date:', value: d ? date : wait }];
  }
  function sheets(c) {
    var menu = c.state.menu, list = A() ? A().list() : [], active = A() && A().active();
    if (menu === 'more') loadServer(c);
    var page = function (sub) { return function () { c.setState({ menu: null, settings: true, sub: sub, subStack: [] }); }; };
    var act = function (label, name, run) { return { label: label, icon: icon(name), run: run }; };
    return {
      pickerOpen: menu === 'playlists', infoOpen: menu === 'more', close: function () { window.__relayIosMotion.leave(menu === 'playlists' ? '[data-screen-label="My playlists"]' : '[data-screen-label="Playlist"]', function () { c.setState({ menu: null }); }); },
      accounts: list.map(function (a, i) { return { name: a.name, icon: icon(a.icon), color: a.color, on: a.active, line: i > 0, select: function () { if (a.active) c.setState({ menu: null }); else switchPlaylist(c, a.id); } }; }),
      add: function () { c.openAdd(); }, name: active ? active.name : 'Playlist', server: menu === 'more' ? serverRows() : [],
      actions: [act('Reload', 'rotate-cw', function () { c.setState({ menu: null }); window.__relayCatalogUI.refresh(c); })].concat(active ? [act('Edit details', 'pencil', function () { editPlaylist(c, active.id); })] : [],
        [act('Manage content', 'list-checks', page('Manage content')), act('Manage EPG', 'book-open', page('EPG'))], active ? [act('Delete', 'trash-2', function () { deletePlaylist(c, active.id); })] : []).map(function (x, i) { return Object.assign(x, { line: i > 0 }); }),
    };
  }

  // ---- Home sections -------------------------------------------------------------------------------
  function dragSection(c, id) {
    return function (e) {
      var el = e.target, y = e.touches[0].clientY; c.setState({ iosDrag: id });
      function move(ev) {
        ev.preventDefault();
        var steps = Math.trunc((ev.touches[0].clientY - y) / (ROW_STEP * 0.6)); if (!steps) return;
        var step = steps > 0 ? 1 : -1, at = S().sections().map(function (s) { return s.id; }).indexOf(id), to = at + step;
        if (to < 0 || to >= S().sections().length) return;
        y += step * ROW_STEP; S().move(id, to);
      }
      function end() { el.removeEventListener('touchmove', move); el.removeEventListener('touchend', end); el.removeEventListener('touchcancel', end); c.setState({ iosDrag: '' }); }
      el.addEventListener('touchmove', move, { passive: false }); el.addEventListener('touchend', end); el.addEventListener('touchcancel', end);
    };
  }
  function customize(c) {
    var list = S().sections(), missing = S().missing();
    return {
      rows: list.map(function (s, i) {
        var pinned = s.id === 'featured';
        return { label: s.label, sub: s.id === 'disc' ? s.option + ' • Discover' : s.id === 'guide' ? s.option : '', hasSub: s.id === 'disc' || s.id === 'guide', pinned: pinned, movable: !pinned, hasOptions: s.options.length > 0, cls: c.state.iosDrag === s.id ? 'ix-pill ix-lift' : 'ix-pill',
          drag: dragSection(c, s.id),
          move: function () { choose({ title: s.label, items: [{ label: 'Move up', run: function () { S().move(s.id, Math.max(0, i - 1)); } }, { label: 'Move down', run: function () { S().move(s.id, i + 1); } }] }); },
          settings: function () { window.__relayDropdown.open({ style: 'sheet', title: s.label, current: s.option, options: s.options, onPick: function (o) { S().setOption(s.id, o); } }); },
          remove: function () { S().remove(s.id); } };
      }),
      add: function () { if (!missing.length) return c.toastMsg('Every section is already on Home'); window.__relayDropdown.open({ style: 'sheet', title: 'Add section', options: missing.map(function (m) { return { label: m.label, value: m.id }; }), onPick: function (id) { S().add(id); } }); },
    };
  }

  // ---- add playlist --------------------------------------------------------------------------------
  function addPlaylist(c, v) {
    var a = c.state.add; if (!a) return {};
    var T = window.__relayPlaylistTypes, filled = T.isFilled(a.type, a.f || {}), done = a.prog >= 100;
    var ready = a.step === 1 ? !!a.iosPicked : a.step === 2 ? filled : done;
    var type = function (id, label, i) { return { label: label, on: !!a.iosPicked && a.type === id, line: i > 0, select: function () { c.setState({ add: Object.assign({}, c.state.add, { type: id, iosPicked: true }) }); } }; };
    return { types: T.phoneRows.map(function (t, i) { return type(t.id, t.short, i); }), cls: ready ? 'ix-save ix-ready' : 'ix-save', label: a.step === 3 ? done ? 'Open Playlist' : 'Importing…' : 'Save', next: function () { if (ready) v.addNext(); }, back: a.step === 2 ? v.addBack : v.closeAdd };
  }

  // ---- values --------------------------------------------------------------------------------------
  function favorite(c, v) {
    var d = c.state.detail; if (!d) return {};
    var lib = window.RelayIosData.libraryKey(), kind = window.RelayIosData.kindKey(d), on = S().isFavorite(lib, kind, d.sid);
    return { favGlyph: on ? '♥' : '♡', favFg: on ? '#ff375f' : '#fff', toggleFav: function () { S().toggleFavorite(lib, kind, d.sid); } };
  }
  /** Closing drops the page or sheet away before it goes. */
  function closing(v) {
    var by = function (selector, name) { return v[name] ? window.__relayIosMotion.leaving(selector, v[name]) : v[name]; };
    return { closeDetail: by('[data-screen-label="Detail"]', 'closeDetail'), closeSettings: by('[data-screen-label="Settings"]', 'closeSettings'), closeCust: by('[data-screen-label="Customize"]', 'closeCust'), closeAdd: by('[data-screen-label="Add playlist"]', 'closeAdd') };
  }
  /** Called at the end of the design's renderVals (scripts/ios-templates.mjs). */
  function values(c, v) {
    install(c);
    window.__relayIosMotion.watch(c);
    window.__relayIosAds.watch(c);
    var L = window.__relayLive, D = window.RelayIosData, active = A() && A().active(), look = active || window.RelayIosAccounts.LOOKS[0];
    // Behind the player nothing changes: its progress ticks must not rebuild the page.
    var isCovered = !!c.state.player;
    var home = isCovered && lastHome ? lastHome : L && v.isHome ? D.home(c, v) : { hero: { dots: [] }, hasHero: false, noHero: true, sections: [] };
    if (!isCovered) lastHome = v.isHome ? home : null;
    var onHero = v.isHome && home.hasHero && !c.state.scrolled, overlay = c.state.detail || c.state.player;
    var ios = {
      rightIcon: icon(v.isHome ? 'settings' : 'ellipsis'), header: onHero ? 'ix-head ix-dark' : 'ix-head', edge: onHero ? 0 : 1, lookIcon: icon(look.icon), lookColor: look.color,
      home: Object.assign({}, home, { swipe: home.hasHero ? heroSwipe(home.hero) : function () {} }), lib: L && v.isLib ? D.library(c, v) : { sections: [], cats: [], hasCats: false, isEmpty: false },
      sheet: sheets(c), cust: c.state.cust ? customize(c) : { rows: [] }, add: addPlaylist(c, v), busy: c.state.iosBusy || '', isBusy: !!c.state.iosBusy,
      tabs: v.tabs.map(function (t, i) { return { label: t.label, icon: icon(['house', 'radio-tower', 'tv', 'film'][i]), cls: t.bg === 'transparent' ? 'ix-tab' : 'ix-tab ix-on', select: t.select }; }),
      sTitle: window.__relayIosSettings.title(c, v.sTitle), play: window.__relayIosPlayer.values(c, v),
    };
    var status = overlay ? v.sbFg : onHero || window.__relayIosOptions.isDark() ? '#fff' : '#000';
    return Object.assign({}, v, L ? D.lists(c, v) : {}, L ? favorite(c, v) : {}, closing(v), { openSources: function (e) { if (c.state.detail) window.__relayIosSources.open(c, c.state.detail, e.currentTarget && e.currentTarget.getBoundingClientRect ? e.currentTarget : e.target); }, ios: ios, menuOpen: c.state.menu === 'home', sbFg: status });
  }

  // ---- start ---------------------------------------------------------------------------------------
  function install(c) {
    if (c.__relayIphone) return;
    c.__relayIphone = true;
    var play = c.playLive.bind(c), update = function () { c.setState({}); };
    c.playLive = function (i) {
      var ch = window.__relayLive && window.__relayLive.channels[i], wait = window.__relayIosPrefs.get('zapDelay'), isZapping = c.state.player && c.state.player.live;
      if (ch) S().addRecent(window.RelayIosData.libraryKey(), ch.sid);
      clearTimeout(zapping);
      if (!wait || !isZapping) return play(i);
      var from = c.state.player;
      zapping = setTimeout(function () { if (c.state.player === from) play(i); }, wait);
    };
    window.__relayIosSources.resume(c); // before the first screen of the settings is chosen
    window.__relayIosOptions.install(c);
    window.__relayIosAds.install(c);
    S().onChange(update);
    if (A()) {
      A().onChange(update);
      A().onChange(function () { try { localStorage.setItem(window.RelayIosAccounts.ORIGINS_KEY, JSON.stringify(A().origins())); } catch (e) { console.warn('[relay-ios] could not save playlist ids', e && e.message); } });
      A().sync(window.__relayLive ? window.__relayLive.libraryId : '').catch(function (err) { console.warn('[relay-ios] saved playlists unavailable', err && err.message); });
    }
    var timer = setInterval(function () { // the settings pages are composed by shell/mobile-features.js
      if (!c.__relayMobileFeatures) return;
      clearInterval(timer);
      var groups = c.settingsGroups.bind(c);
      c.__relayMainGroups = function () { var state = c.state; c.state = Object.assign({}, state, { sub: null }); try { return groups(); } finally { c.state = state; } };
      c.settingsGroups = function () { return window.__relayIosSettings.arrange(c, groups()); };
      update();
    }, TICK_MS);
  }
  window.__relayIosUI = Object.freeze({ values: values, icon: icon, tap: tap, hold: hold, switchPlaylist: switchPlaylist, deletePlaylist: deletePlaylist, editPlaylist: editPlaylist });
})();
