// Channel-number entry and favourite-first channel order for the desktop design (desktop and TV).
// Typing digits (remote number keys or 0-9 on a keyboard) in Live TV, the guide or the live player
// shows a small overlay, collects up to 4 digits and, 1.5 s after the last one (or on OK/Enter),
// tunes to the channel with that number. With "Favorites first" on (default on TV), favourite
// channels lead Live TV category lists and the channel up/down order.
// Pure logic is exported for Node tests; in a browser the module also wires itself to the design.
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else {
    root.RelayChannelNumber = api;
    if (root.document && root.addEventListener) api.install(root);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var MAX_DIGITS = 4, COMMIT_MS = 1500, MESSAGE_MS = 1600, TUNED_MS = 1200, ROOT_POLL_MS = 300;
  var ENTRY_ROUTES = { live: true, guide: true };

  // ---- pure logic ------------------------------------------------------------------------------------
  // A digit from a key event: the key itself, or the keyCode on TV remotes (48-57) and the numpad (96-105).
  function digitOf(e) {
    if (!e || e.metaKey || e.ctrlKey || e.altKey) return null;
    if (typeof e.key === 'string' && /^[0-9]$/.test(e.key)) return e.key;
    var code = e.keyCode || e.which || 0;
    if (code >= 48 && code <= 57 && !e.shiftKey) return String(code - 48);
    if (code >= 96 && code <= 105) return String(code - 96);
    return null;
  }
  // "007" and "7" are the same channel; non-numeric numbers compare as written.
  function normalNum(v) {
    var s = String(v == null ? '' : v).trim();
    return /^\d+$/.test(s) ? String(Number(s)) : s;
  }
  function findChannel(channels, num) {
    var want = normalNum(num);
    if (!want || !channels) return null;
    for (var i = 0; i < channels.length; i++) {
      var c = channels[i];
      if (c && c.num !== undefined && normalNum(c.num) === want) return c;
    }
    return null;
  }
  function indexOfItem(x) { return x && typeof x === 'object' ? x.i : x; }
  // Stable: favourites keep their relative order at the top, everything else follows unchanged.
  function favoritesFirst(items, favs, indexOf) {
    var list = Array.isArray(items) ? items : [];
    if (!favs) return list.slice();
    var idx = indexOf || indexOfItem, top = [], rest = [];
    list.forEach(function (x) { (favs[idx(x)] ? top : rest).push(x); });
    return top.concat(rest);
  }
  function sameOrder(a, b) {
    if (a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }
  // An explicit preference wins; otherwise on for TV, off elsewhere.
  function favoritesFirstEnabled(prefs, isTv) {
    var v = prefs && prefs.favFirst;
    return typeof v === 'boolean' ? v : !!isTv;
  }

  // Digit accumulator: commits after `timeoutMs` without a new digit, at `maxDigits`, or on commit().
  function createEntry(options) {
    var o = options || {};
    var max = o.maxDigits || MAX_DIGITS, wait = o.timeoutMs || COMMIT_MS;
    var setT = o.setTimeout || setTimeout, clearT = o.clearTimeout || clearTimeout;
    var onChange = o.onChange || function () {}, onCommit = o.onCommit || function () {};
    var digits = '', timer = null;
    function stop() { if (timer !== null) { clearT(timer); timer = null; } }
    function commit() {
      stop();
      var value = digits;
      digits = '';
      onChange('');
      if (value) onCommit(value);
      return value;
    }
    function push(d) {
      var digit = String(d);
      if (!/^[0-9]$/.test(digit)) return false;
      stop();
      digits += digit;
      onChange(digits);
      if (digits.length >= max) commit();
      else timer = setT(commit, wait);
      return true;
    }
    function cancel() { var had = !!digits; stop(); digits = ''; if (had) onChange(''); return had; }
    return { push: push, commit: commit, cancel: cancel, value: function () { return digits; }, active: function () { return digits.length > 0; } };
  }

  // ---- browser wiring --------------------------------------------------------------------------------
  var STYLE = [
    '#relay-chnum{position:fixed;top:44px;right:52px;z-index:2147483600;min-width:150px;padding:14px 22px 16px;border-radius:16px;',
    'background:rgba(24,24,30,.97);-webkit-backdrop-filter:blur(24px) saturate(190%);backdrop-filter:blur(24px) saturate(190%);',
    'border:.5px solid rgba(255,255,255,.22);box-shadow:inset 0 1px 0 rgba(255,255,255,.2),0 6px 20px rgba(0,0,0,.3);',
    'color:#f2f2f4;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","Helvetica Neue",Helvetica,sans-serif;',
    'text-align:right;pointer-events:none;opacity:0;transform:translateY(-6px);transition:opacity .12s,transform .12s;}',
    '#relay-chnum.rcn-show{opacity:1;transform:none;}',
    '#relay-chnum .rcn-num{font-size:40px;font-weight:700;line-height:1;letter-spacing:.04em;font-variant-numeric:tabular-nums;}',
    '#relay-chnum .rcn-num .rcn-slot{color:rgba(255,255,255,.22);}',
    '#relay-chnum .rcn-name{margin-top:6px;font-size:13px;font-weight:500;color:#b4b4bb;max-width:320px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
    '#relay-chnum.rcn-miss .rcn-name{color:#ff453a;}',
    '#relay-chnum .rcn-bar{margin-top:10px;height:3px;border-radius:2px;background:rgba(255,255,255,.14);overflow:hidden;}',
    '#relay-chnum .rcn-bar>div{height:100%;width:100%;background:var(--relay-accent,#ff9f0a);transform-origin:left;}',
    '#relay-chnum.rcn-run .rcn-bar>div{animation:rcn-drain linear forwards;}',
    '@keyframes rcn-drain{from{transform:scaleX(1)}to{transform:scaleX(0)}}',
    '@media (prefers-reduced-motion:reduce){#relay-chnum{transition:none;}#relay-chnum.rcn-run .rcn-bar>div{animation:none;}}'
  ].join('');

  function install(win) {
    if (win.__relayChannelNumber) return win.__relayChannelNumber;
    var doc = win.document, overlay = null, hideTimer = null, rootCache = null;

    function designRoot() {
      if (rootCache && rootCache.state) return rootCache;
      var D = win.__relayDesign;
      rootCache = (D && D.findRoot(function (c) { return !!(c.state && c.state.win); })) || null;
      return rootCache;
    }
    function isTv() { return !!win.__relayTvPlatform || !!(doc.body && doc.body.classList.contains('relay-tv')); }
    function allChannels() { var L = win.__relayLive; return (L && L.allChannels) || win.__relayAllChannels || []; }
    function isTextField(el) { return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable); }
    function shellLayerOpen() {
      if (win.__relayProfilesUI && win.__relayProfilesUI.isOpen()) return true;
      if (win.__relayDropdown && win.__relayDropdown.isOpen()) return true;
      if (win.__relayPairUI && win.__relayPairUI.isOpen && win.__relayPairUI.isOpen()) return true;
      var ob = doc.getElementById('relay-onboarding');
      return !!(ob && !ob.hidden);
    }
    // The design root when number entry applies here, else null.
    function entryContext() {
      if (isTextField(doc.activeElement) || shellLayerOpen()) return null;
      var c = designRoot();
      if (!c) return null;
      var s = c.state;
      if (s.alert || s.pin || s.sheet || s.settings || s.menu || s.about) return null;
      if (s.player) return s.player.live ? c : null;
      var v = typeof c.route === 'function' ? c.route().v : null;
      return ENTRY_ROUTES[v] ? c : null;
    }

    // ---- overlay ----
    function ensureOverlay() {
      if (overlay) return overlay;
      if (!doc.getElementById('relay-chnum-style')) {
        var st = doc.createElement('style');
        st.id = 'relay-chnum-style';
        st.textContent = STYLE;
        (doc.head || doc.documentElement).appendChild(st);
      }
      overlay = doc.createElement('div');
      overlay.id = 'relay-chnum';
      overlay.setAttribute('role', 'status');
      overlay.setAttribute('aria-live', 'polite');
      overlay.innerHTML = '<div class="rcn-num"></div><div class="rcn-name"></div><div class="rcn-bar"><div></div></div>';
      doc.body.appendChild(overlay);
      return overlay;
    }
    function show(digits, name, mode, ms) {
      var el = ensureOverlay();
      clearTimeout(hideTimer);
      var num = el.querySelector('.rcn-num'), slots = mode === 'typing' ? MAX_DIGITS - digits.length : 0;
      num.textContent = digits;
      if (slots > 0) { var pad = doc.createElement('span'); pad.className = 'rcn-slot'; pad.textContent = new Array(slots + 1).join('–'); num.appendChild(pad); }
      el.querySelector('.rcn-name').textContent = name || '';
      el.classList.toggle('rcn-miss', mode === 'miss');
      // Restart the commit countdown bar on each digit.
      var bar = el.querySelector('.rcn-bar');
      bar.style.display = mode === 'typing' ? '' : 'none';
      el.classList.remove('rcn-run');
      if (mode === 'typing') { void el.offsetWidth; bar.firstChild.style.animationDuration = COMMIT_MS + 'ms'; el.classList.add('rcn-run'); }
      el.classList.add('rcn-show');
      el.setAttribute('data-state', mode);
      if (ms) hideTimer = setTimeout(hide, ms);
    }
    function hide() { clearTimeout(hideTimer); if (overlay) { overlay.classList.remove('rcn-show', 'rcn-run'); overlay.setAttribute('data-state', 'hidden'); } }

    function lookup(digits) {
      var L = win.__relayLive, list = allChannels();
      if (L && typeof L.findByNum === 'function') { var hit = L.findByNum(digits, list); if (hit) return hit; }
      return findChannel(list, digits);
    }
    function tune(digits) {
      var c = designRoot(), ch = lookup(digits);
      if (!c || !ch) { show(digits, 'No channel ' + digits, 'miss', MESSAGE_MS); return; }
      show(digits, ch.name || '', 'tuned', TUNED_MS);
      try { c.playChannel(ch.i); } catch (err) { console.warn('[relay-chnum] could not tune ' + digits + ': ' + (err && err.message)); show(digits, 'No channel ' + digits, 'miss', MESSAGE_MS); }
    }
    var entry = createEntry({
      onChange: function (digits) { if (digits) { var ch = lookup(digits); show(digits, ch ? ch.name : '', 'typing', 0); } },
      onCommit: tune
    });

    function handleKey(e) {
      if (e.__relayChannelNumber) return false;
      var d = digitOf(e);
      if (d !== null) {
        if (!entry.active() && !entryContext()) return false;
        entry.push(d);
      } else if (entry.active() && (e.key === 'Enter' || e.keyCode === 13)) {
        entry.commit();
      } else if (entry.active() && (e.key === 'Escape' || e.key === 'Backspace')) {
        entry.cancel(); hide();
      } else return false;
      e.__relayChannelNumber = true;
      e.preventDefault();
      e.stopImmediatePropagation();
      return true;
    }
    win.addEventListener('keydown', handleKey, true);

    // ---- favourites first ----
    function enabled(c) { return favoritesFirstEnabled(c.state.prefs, isTv()); }
    function wire(c) {
      if (c.__relayFavFirst) return;
      c.__relayFavFirst = true;
      if (c.state.prefs && c.state.prefs.favFirst === undefined) c.setState(function (st) { return st.prefs.favFirst === undefined ? { prefs: Object.assign({}, st.prefs, { favFirst: isTv() }) } : null; });
      var render = c.renderVals.bind(c);
      c.renderVals = function () {
        var v = render();
        if (!v || !Array.isArray(v.liveRows) || !enabled(c)) return v;
        var rows = favoritesFirst(v.liveRows, c.state.favs);
        return sameOrder(rows, v.liveRows) ? v : Object.assign({}, v, { liveRows: rows });
      };
      // Channel up/down walk the player's list: keep favourites at its front.
      var play = c.playChannel;
      c.playChannel = function (i, list) {
        var result = play.call(this, i, list && enabled(c) ? favoritesFirst(list, c.state.favs) : list);
        if (enabled(c)) c.setState(function (st) {
          var p = st.player;
          if (!p || !p.live || !Array.isArray(p.list)) return null;
          var ordered = favoritesFirst(p.list, st.favs);
          return sameOrder(ordered, p.list) ? null : { player: Object.assign({}, p, { list: ordered }) };
        });
        return result;
      };
      if (typeof c.forceUpdate === 'function') c.forceUpdate();
    }
    (function waitForRoot() {
      var c = designRoot();
      if (!c || typeof c.renderVals !== 'function' || typeof c.playChannel !== 'function') return setTimeout(waitForRoot, ROOT_POLL_MS);
      wire(c);
    })();

    var api = Object.freeze({
      handleKey: handleKey,
      active: function () { return entry.active(); },
      value: function () { return entry.value(); },
      cancel: function () { var had = entry.cancel(); hide(); return had; },
      commit: function () { return entry.commit(); },
      favoritesFirst: function () { var c = designRoot(); return !!c && enabled(c); },
      setFavoritesFirst: function (on) { var c = designRoot(); if (c) c.setPref ? c.setPref('favFirst', !!on) : c.setState(function (st) { return { prefs: Object.assign({}, st.prefs, { favFirst: !!on }) }; }); }
    });
    win.__relayChannelNumber = api;
    return api;
  }

  return {
    MAX_DIGITS: MAX_DIGITS, COMMIT_MS: COMMIT_MS,
    digitOf: digitOf, normalNum: normalNum, findChannel: findChannel, favoritesFirst: favoritesFirst,
    favoritesFirstEnabled: favoritesFirstEnabled, createEntry: createEntry, install: install
  };
});
