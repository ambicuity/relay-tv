// Settings ▸ Integrations for both apps: API keys (SubSource, OpenSubtitles, TMDB — shell/keys.js) and
// Trakt (shell/trakt.js: device-code sign-in, tokens in protected storage via shell/secrets.js). The
// designs' own Integrations rows and pages are filled from here by desktop-features.js / mobile-features.js.
(function () {
  'use strict';
  // Each profile has its own Trakt sign-in (shell/profiles.js).
  function traktSlot() { return window.__relayProfiles ? window.__relayProfiles.slot('trakt') : 'trakt'; }
  var KEYS = [
    { name: 'subsource', label: 'SubSource API key', icon: 'captions', help: 'Subtitles from subsource.net. Create a key in the API tab of your SubSource account.' },
    { name: 'opensubtitles', label: 'OpenSubtitles API key', icon: 'languages', help: 'More subtitles from opensubtitles.com. A free key is at opensubtitles.com/consumers.' },
    { name: 'tmdb', label: 'TMDB API key', icon: 'users', help: 'Cast photos and IMDb ids (for subtitle matching) from themoviedb.org. A free key is under Settings ▸ API there.' },
  ];
  var listeners = [];
  function changed() { listeners.slice().forEach(function (fn) { try { fn(); } catch (e) {} }); }
  function sheetStyle() { return window.relayShell && window.relayShell.kind === 'electron' ? 'menu' : 'sheet'; }
  function dialog(config) { return window.__relayDropdown ? window.__relayDropdown.dialog(Object.assign({ style: sheetStyle() }, config)) : null; }

  // ---- API keys ------------------------------------------------------------------------------------
  function keyStatus(name) {
    var K = window.__relayKeys, source = K ? K.source(name) : '';
    return source === 'saved' ? 'Your key' : source === 'built-in' ? 'Built in' : 'Not set';
  }
  function editKey(name) {
    var spec = KEYS.filter(function (k) { return k.name === name; })[0], K = window.__relayKeys;
    if (!spec || !K) return;
    var source = K.source(name);
    dialog({
      title: spec.label,
      message: spec.help + (source === 'built-in' ? '\nThis app has a built-in key; a key you save replaces it.' : source === 'saved' ? '\nYour key is saved. Save an empty field to remove it.' : ''),
      fields: [{ name: 'key', label: 'API key', placeholder: source ? 'Leave empty to remove your key' : 'Paste your key', secret: true }],
      primary: { label: 'Save', run: function (v) { return K.save(name, v.key).then(changed); } },
    });
  }

  // ---- Trakt ---------------------------------------------------------------------------------------
  var traktState = { signedIn: false, username: '', code: '', url: '', expiresAt: 0, status: '', busy: false };
  var trakt = null;
  function traktClient() {
    if (trakt) return trakt;
    var T = window.RelayTrakt, clientId = window.__relayConfig && window.__relayConfig.traktClientId;
    if (!T || !clientId || !window.__relaySecrets) return null;
    trakt = T.createTrakt({
      clientId: clientId,
      request: function (req) {
        return fetch(req.url, { method: req.method || 'GET', headers: req.headers, body: req.body }).then(function (r) {
          return r.text().then(function (t) { var data = t; try { data = t ? JSON.parse(t) : null; } catch (e) {} return { status: r.status, data: data }; });
        });
      },
      store: { load: function () { return window.__relaySecrets.getJson(traktSlot()); }, save: function (tokens) { return window.__relaySecrets.setJson(traktSlot(), tokens); } },
    });
    return trakt;
  }
  function refreshTrakt() {
    var t = traktClient();
    if (!t) return Promise.resolve();
    return t.status().then(function (s) { traktState.signedIn = s.signedIn; traktState.username = s.username || ''; changed(); if (s.signedIn) syncResumePoints(); });
  }
  // Trakt resume points join Continue Watching (shell/progress.js) once the library is loaded.
  function syncResumePoints() {
    var t = traktClient(), P = window.__relayProgress;
    if (!t || !P) return;
    var tries = 0;
    (function whenLibrary() {
      if (!window.__relayLive) { if (++tries < 60) setTimeout(whenLibrary, 1000); return; }
      t.playbackProgress().then(P.mergeTrakt).catch(function (err) { console.warn('[relay-trakt] resume points unavailable: ' + (err && err.message)); });
    })();
  }
  function traktConnect() {
    var t = traktClient();
    if (!t) return Promise.resolve();
    traktState = Object.assign({}, traktState, { busy: true, status: 'Getting a code…', code: '' }); changed();
    return t.beginSignIn().then(function (start) {
      traktState = Object.assign({}, traktState, { code: start.userCode, url: start.verificationUrl, expiresAt: start.expiresAt, status: 'Waiting for you to approve Relay TV on Trakt…' }); changed();
      return t.waitForSignIn({ onTick: function (tick) { traktState.status = 'Waiting for approval · code expires in ' + Math.max(1, Math.ceil(tick.secondsLeft / 60)) + ' min'; changed(); } });
    }).then(function (result) {
      traktState = Object.assign({}, traktState, { busy: false, code: '', status: result.ok ? '' : result.message });
      if (result.ok) { traktState.signedIn = true; traktState.username = result.username || ''; syncResumePoints(); }
      changed();
      return result;
    }).catch(function (err) { traktState = Object.assign({}, traktState, { busy: false, code: '', status: err && err.message || 'Trakt sign-in failed.' }); changed(); });
  }
  function traktCancel() { var t = traktClient(); if (t) t.cancelSignIn(); }
  function traktSignOut() {
    var t = traktClient();
    if (!t) return Promise.resolve();
    return t.signOut().then(function () { traktState = Object.assign({}, traktState, { signedIn: false, username: '', status: 'Signed out of Trakt.' }); changed(); });
  }
  function traktSummary() {
    if (!traktClient()) return 'Not configured';
    return traktState.signedIn ? (traktState.username ? 'Connected as ' + traktState.username : 'Connected') : 'Not connected';
  }
  // Opens the Trakt sign-in as a dialog (code + link) — used where no settings page exists.
  function traktDialog() {
    var d = dialog({ title: 'Connect Trakt', message: 'Getting a code…', link: { label: 'Open trakt.tv/activate', url: 'https://auth.trakt.tv/activate' }, secondary: { label: 'Cancel', run: function () { traktCancel(); } } });
    var off = function () {
      if (!d) return;
      d.update({ code: traktState.code, message: traktState.code ? 'Enter this code on Trakt to connect Relay TV:' : traktState.signedIn ? 'Connected' + (traktState.username ? ' as ' + traktState.username : '') + '.' : '', status: traktState.status });
      if (traktState.signedIn && !traktState.busy) { var close = d.close; d = null; setTimeout(close, 1200); }
    };
    listeners.push(off);
    traktConnect().then(function () { var i = listeners.indexOf(off); if (i >= 0) listeners.splice(i, 1); });
  }

  refreshTrakt().catch(function () {});
  if (window.__relayKeys) window.__relayKeys.onChange(changed);
  window.__relayIntegrations = Object.freeze({
    KEYS: KEYS, keyStatus: keyStatus, editKey: editKey, onChange: function (fn) { listeners.push(fn); },
    trakt: Object.freeze({ client: traktClient, state: function () { return traktState; }, connect: traktConnect, cancel: traktCancel, signOut: traktSignOut, summary: traktSummary, dialog: traktDialog, refresh: refreshTrakt }),
  });
})();
