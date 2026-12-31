// What the iPhone's app settings do: theme, app icon and guide colours, the first screen after opening the app,
// updating the playlist and guide by themselves, preferred audio, and the user agent. Values: shell/ios-prefs.js.
(function () {
  'use strict';
  var LAUNCH = { 'Live TV': 'live', Series: 'series', Movies: 'movies' }, OPENED = 'relay.phone.opened', UPDATED = 'relay.phone.updated';
  var UPDATE_AFTER_MS = 20000, RETURN_MS = 3000, CODES = { English: 'en', French: 'fr', Spanish: 'es', German: 'de', Italian: 'it', Portuguese: 'pt', Arabic: 'ar', Turkish: 'tr', Russian: 'ru', Hindi: 'hi' };
  var ALIASES = { en: 'eng', fr: 'fra|fre', es: 'spa', de: 'deu|ger', it: 'ita', pt: 'por', ar: 'ara', tr: 'tur', ru: 'rus', hi: 'hin' };
  var root = null, dark = window.matchMedia('(prefers-color-scheme: dark)'), chosenFor = '', prepared = null, isUpdating = false;
  var THEMED = ['--ix-accent', '--ix-accent-rgb', '--ix-link', '--ix-ink', '--ix-now', '--ix-now-past', '--ix-rest', '--ix-lifted', '--ix-chip'];
  function O() { return window.__relayIosPrefs; }

  // ---- look ----------------------------------------------------------------------------------------
  function L() { return window.RelayProLooks; }
  function isDark() { var t = O().get('theme'); return t === 'Dark' || t === 'System' && dark.matches; }
  function look() {
    var el = document.documentElement.classList;
    el.toggle('ix-night', isDark()); el.toggle('ix-plain-guide', O().get('epgStyle') === 'Greyscale');
    var theme = L().theme(O().get('accent')), vars = L().variables(theme, isDark()), style = document.documentElement.style;
    THEMED.forEach(function (name) { if (vars[name]) style.setProperty(name, vars[name]); else style.removeProperty(name); });
    if (root) { root.acc = function () { return theme.color; }; root.setState({}); }
  }
  var isIconSet = false;
  /** Without Relay Pro only the free look stays: also after a refund. */
  function keepFree(shop) {
    if (!window.__relayPro.isChecked()) return;
    if (window.__relayPro.isUnlocked()) { if (!isIconSet && shop && O().get('appIcon') !== 'Standard') { isIconSet = true; setIcon(shop, O().get('appIcon')).catch(function (e) { console.warn('[relay-ios] icon', e && e.message); }); } return; } // after a restored backup
    ['theme', 'accent'].forEach(function (key) { O().set(key, window.RelayIosPrefs.DEFAULTS[key]); });
    if (O().get('appIcon') !== 'Standard') setIcon(shop, 'Standard').catch(function (e) { console.warn('[relay-ios] icon', e && e.message); });
  }
  function setIcon(shop, id) { return (shop ? shop.setIcon({ name: id }) : Promise.resolve()).then(function () { O().set('appIcon', id); }); }
  /** What "Themes and icons" (shell/pro-picker.js) reads and changes. */
  function looks(shop) {
    window.__relayPro.onChange(function () { keepFree(shop); });
    return { theme: function () { return O().get('accent'); }, setTheme: function (id) { O().set('accent', id); }, icon: function () { return O().get('appIcon'); }, setIcon: function (id) { return setIcon(shop, id); } };
  }
  look(); dark.addEventListener('change', look);

  // ---- requests to the provider --------------------------------------------------------------------
  /** Read by the code that talks to the provider; '' keeps the app's own name. */
  window.__relayUserAgent = function () { return O().get('userAgent'); };
  /** 'm3u8', 'ts' or '' for automatic. Only the relay can send another user agent, and it carries TS. */
  window.__relayLiveFormat = function () { var f = O().get('streamFormat'); return f === 'Automatic' ? O().get('userAgent') ? 'ts' : '' : f.toLowerCase(); };

  // ---- opening the app -----------------------------------------------------------------------------
  /** Once per start of the app, not after its own reloads; waits for "Who's watching?". */
  function launch(c) {
    var action = O().get('launch'), L = window.__relayLive;
    try { if (!L || sessionStorage.getItem(OPENED)) return; sessionStorage.setItem(OPENED, '1'); } catch (e) { return; }
    if (action === 'Home') return;
    (function wait() {
      if (window.__relayProfilesUI && window.__relayProfilesUI.isOpen()) { setTimeout(wait, 400); return; }
      if (c.state.player || c.state.detail || c.state.settings || c.state.tab !== 'home') return;
      if (LAUNCH[action]) return c.setTab(LAUNCH[action]);
      var last = window.__relayIosStore.recents(window.RelayIosData.libraryKey())[0], ch = last && L.channels.filter(function (x) { return String(x.sid) === last.sid; })[0];
      if (ch) c.playLive(ch.i);
    })();
  }
  /** Nothing open that a reload would lose. */
  function isIdle(s) {
    return !s.player && !s.settings && !s.add && !s.detail && !s.cust && !s.alert && !s.menu && !s.q && !document.querySelector('.rd-form, .rd-sheet') && !(window.__relayProfilesUI && window.__relayProfilesUI.isOpen());
  }
  /** "Every launch" means once per start of the app, not every return to it. */
  function isDue() {
    var often = O().get('update');
    if (!window.RelayIosPrefs.isStale(often, window.__relayLive.importedAt)) return false;
    return often !== 'Every launch' || !sessionStorage.getItem(UPDATED);
  }
  /** Downloads an out-of-date playlist quietly. It is put in place when the app is next in the background. */
  function update(c) {
    var provider = window.relayShell && window.relayShell.provider;
    if (!window.__relayLive || !provider || isUpdating || prepared || !isDue()) return;
    isUpdating = true; sessionStorage.setItem(UPDATED, '1');
    provider.prepare().then(function (next) {
      prepared = next;
      if (next) c.toastMsg('Playlist updated. New titles appear the next time you open the app.');
    }).catch(function (err) { console.warn('[relay-ios] playlist not updated', err && err.message); }).then(function () { isUpdating = false; });
  }
  function open(next) {
    prepared = null;
    next.commit().then(function (summary) { if (!summary) return; window.__relayLibrary.saveProvider(summary); location.reload(); })
      .catch(function (err) { console.warn('[relay-ios] updated playlist not saved', err && err.message); });
  }
  document.addEventListener('visibilitychange', function () {
    if (!root) return;
    if (!document.hidden) { setTimeout(function () { update(root); }, RETURN_MS); return; }
    if (prepared && isIdle(root.state)) open(prepared);
  });

  // ---- preferred audio -----------------------------------------------------------------------------
  function matches(track, code) { return new RegExp('^(?:' + code + '|' + ALIASES[code] + ')(?:-|$)', 'i').test(String(track.code || '')) || String(track.label || '').toLowerCase().indexOf(Object.keys(CODES).filter(function (n) { return CODES[n] === code; })[0].toLowerCase()) >= 0; }
  /** Once per title, as soon as its tracks are known; a later choice in the player stays. */
  function audio() {
    var P = window.__relayPlayer, p = root && root.state.player, code = CODES[O().get('audioLang')]; if (!P || !p || !code) return;
    var key = [p.kind, p.sid, p.ch].join(':'); if (key === chosenFor) return;
    var list = P.tracks().audio; if (list.length < 2) return;
    chosenFor = key;
    var want = list.filter(function (t) { return matches(t, code); })[0]; if (want && !want.current) want.select();
  }
  setInterval(function () { if (root && root.state.player) audio(); else chosenFor = ''; }, 500);

  function install(c) {
    if (root) return; root = c; look();
    O().onChange(function (key) { if (key === 'theme' || key === 'epgStyle' || key === 'accent') look(); else c.setState({}); });
    setTimeout(function () { launch(c); }, 0); setTimeout(function () { update(c); }, UPDATE_AFTER_MS);
  }
  window.__relayIosOptions = Object.freeze({ install: install, looks: looks, isDark: isDark, matches: matches });
})();
