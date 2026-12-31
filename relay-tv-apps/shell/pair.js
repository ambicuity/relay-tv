// Setting up a TV from a phone or computer on the same Wi-Fi. The TV shows a QR code and a one-time
// code (shell/pair-ui.js, native RelayPair server); a sender — the TV's own setup page in any browser,
// or the Relay TV phone / computer app — delivers a setup bundle:
//   { v: 1, from, connection: {name, url, user, pass} | {name, link}, keys, xmltv, library, progress, trakt }
// This file parses and validates bundles, builds them on the sending side and applies them on the TV.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RelayPair = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  var VERSION = 1;
  var KEY_NAMES = ['subsource', 'opensubtitles', 'tmdb'];
  var MAX_SESSION = 8192, MAX_TEXT = 512, MAX_XMLTV = 20, MAX_PROGRESS = 200, MAX_LIBRARY_CHARS = 400000;

  function text(v, max) {
    if (typeof v !== 'string') return '';
    var s = v.trim();
    if (s.length > (max || MAX_TEXT)) throw new Error('A setup value is too long.');
    return s;
  }
  function object(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
  function httpUrl(v) {
    try { var u = new URL(String(v).trim()); return /^https?:$/.test(u.protocol) ? u : null; } catch (e) { return null; }
  }

  /** A provider "get.php" link → { url, user, pass }. */
  function parseAccountLink(link) {
    var raw = String(link || '').trim(), u;
    try { u = new URL(raw); } catch (e) { throw new Error('That is not a valid playlist link.'); }
    if (!/^https?:$/.test(u.protocol)) throw new Error('Playlist links must start with http:// or https://.');
    var user = u.searchParams.get('username'), pass = u.searchParams.get('password');
    if (!user || !pass) throw new Error('The link needs a username and password (a get.php link from your provider).');
    var base = u.pathname.replace(/\/[^/]*$/, '');
    return { url: u.protocol + '//' + u.host + base, user: user, pass: pass };
  }

  function connectionOf(input) {
    if (!object(input)) throw new Error('No playlist was sent.');
    var name = text(input.name, 80) || 'My Playlist';
    var c = input.link ? parseAccountLink(text(input.link, 2048)) : { url: text(input.url), user: text(input.user), pass: typeof input.pass === 'string' ? input.pass : '' };
    var kind = text(input.type, 12);
    // A Plex, Jellyfin or Emby playlist is already signed in; its session takes the password's place.
    if (['plex', 'jellyfin', 'emby'].indexOf(kind) >= 0) {
      if (!/^(https?|plex):\/\/[^\s@]+$/i.test(c.url) || !/^relay-session:/.test(c.pass) || c.pass.length > MAX_SESSION) throw new Error('This playlist’s sign-in could not be read. Add it on the TV instead.');
      return { name: name, type: kind, url: c.url.replace(/\/+$/, ''), user: c.user, pass: c.pass };
    }
    if (c.pass.length > MAX_TEXT) throw new Error('The password is too long.');
    var u = httpUrl(c.url);
    if (!u || u.username || u.password) throw new Error('The server address must be an http:// or https:// address.');
    if (!c.user) throw new Error('The username is missing.');
    if (!c.pass) throw new Error('The password is missing.');
    return { name: name, url: c.url.replace(/\/+$/, ''), user: c.user, pass: c.pass };
  }
  function progressOf(list) {
    if (!Array.isArray(list)) return [];
    return list.filter(function (p) {
      return object(p) && (p.kind === 'movie' || p.kind === 'episode') && Number.isSafeInteger(Number(p.sid)) && Number(p.sid) > 0 && Number(p.duration) > 0 && Number(p.position) >= 0;
    }).slice(0, MAX_PROGRESS).map(function (p) {
      return { kind: p.kind, sid: Number(p.sid), ext: text(p.ext, 8), seriesId: Number(p.seriesId) || 0, title: text(p.title, 200), sub: text(p.sub, 200), art: httpUrl(p.art) ? String(p.art) : '', position: Math.round(Number(p.position)), duration: Math.round(Number(p.duration)), updatedAt: Number(p.updatedAt) || 0 };
    });
  }

  /** Throws a user-facing error, or returns a clean bundle. */
  function validateBundle(input) {
    if (!object(input)) throw new Error('The setup data could not be read.');
    if (input.v !== VERSION) throw new Error(Number(input.v) > VERSION ? 'This setup came from a newer version of Relay TV. Update the TV app and try again.' : 'The setup data could not be read.');
    var out = { v: VERSION, from: text(input.from, 80) || 'another device', connection: connectionOf(input.connection) };
    if (object(input.keys)) {
      var keys = {};
      KEY_NAMES.forEach(function (k) { var v = text(input.keys[k], 200); if (v) keys[k] = v; });
      if (Object.keys(keys).length) out.keys = keys;
    }
    if (Array.isArray(input.xmltv)) {
      var guides = input.xmltv.map(function (x) { return httpUrl(x) ? String(x).trim() : ''; }).filter(Boolean).slice(0, MAX_XMLTV);
      if (guides.length) out.xmltv = guides;
    }
    if (object(input.library)) {
      var json = JSON.stringify(input.library);
      if (json.length <= MAX_LIBRARY_CHARS) out.library = JSON.parse(json);
    }
    var progress = progressOf(input.progress);
    if (progress.length) out.progress = progress;
    if (object(input.trakt) && typeof input.trakt.access_token === 'string' && input.trakt.access_token) {
      out.trakt = JSON.parse(JSON.stringify(input.trakt));
    }
    return out;
  }

  /** Sending side: what the phone / computer app shares. Built-in API keys are not copied. */
  function buildBundle(snapshot) {
    var keys = {};
    (snapshot.keys || []).forEach(function (k) { if (k && k.source === 'saved' && KEY_NAMES.indexOf(k.name) >= 0 && k.value) keys[k.name] = k.value; });
    var library = null;
    try { library = typeof snapshot.library === 'string' ? JSON.parse(snapshot.library) : snapshot.library || null; } catch (e) { library = null; }
    return {
      v: VERSION,
      from: snapshot.from || 'Relay TV',
      connection: snapshot.connection,
      keys: keys,
      xmltv: (snapshot.xmltv || []).map(function (s) { return s && s.url; }).filter(Boolean),
      library: object(library) ? library : undefined,
      // Trakt resume points come back from Trakt itself; only this device's own positions travel.
      progress: (snapshot.progress || []).filter(function (p) { return p && p.source !== 'trakt' && (p.kind === 'movie' || p.kind === 'episode'); }),
      trakt: object(snapshot.trakt) ? snapshot.trakt : undefined,
    };
  }

  /**
   * Receiving side. env: { connect(connection), saveKey(name, value), addXmltv(url), saveTrakt(tokens),
   * saveLibrary(library), queueProgress(list) }. The playlist import must succeed; the extras are best
   * effort and reported in the returned summary.
   */
  async function applyBundle(bundle, env) {
    await env.connect(bundle.connection);
    var done = ['playlist “' + bundle.connection.name + '”'], failed = [];
    async function step(label, fn) { try { await fn(); return true; } catch (e) { failed.push(label); return false; } }
    var keyNames = Object.keys(bundle.keys || {});
    var keysOk = 0;
    for (var i = 0; i < keyNames.length; i++) if (env.saveKey && await step('API keys', function () { return env.saveKey(keyNames[i], bundle.keys[keyNames[i]]); })) keysOk++;
    if (keysOk) done.push(keysOk + ' API key' + (keysOk === 1 ? '' : 's'));
    var guidesOk = 0;
    for (var j = 0; j < (bundle.xmltv || []).length; j++) if (env.addXmltv && await step('guide sources', function () { return env.addXmltv(bundle.xmltv[j]); })) guidesOk++;
    if (guidesOk) done.push(guidesOk + ' guide source' + (guidesOk === 1 ? '' : 's'));
    if (bundle.trakt && env.saveTrakt && await step('Trakt sign-in', function () { return env.saveTrakt(bundle.trakt); })) done.push('Trakt sign-in');
    if (bundle.library && env.saveLibrary && await step('favorites', function () { return env.saveLibrary(bundle.library); })) done.push('favorites and layout');
    if (bundle.progress && env.queueProgress && await step('Continue Watching', function () { return env.queueProgress(bundle.progress); })) done.push('Continue Watching');
    var unique = failed.filter(function (x, k) { return failed.indexOf(x) === k; });
    return 'Set up ' + done.join(', ') + '.' + (unique.length ? ' ' + unique.join(', ') + ' could not be copied.' : '');
  }

  // ---- TV address shown on the setup screen ("192.168.1.20:41235", or the QR URL) ----------------------
  function privateIPv4(host) {
    var m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
    if (!m) return false;
    var a = +m[1], b = +m[2];
    if ([m[1], m[2], m[3], m[4]].some(function (x) { return +x > 255; })) return false;
    return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
  }
  function parseTvAddress(input) {
    var hint = 'Enter the TV address shown on the TV, for example 192.168.1.20:41235.';
    var m = /^(?:https?:\/\/)?(\d{1,3}(?:\.\d{1,3}){3})(?::(\d{1,5}))?(?:\/[^\s]*)?$/i.exec(String(input || '').trim());
    if (!m) throw new Error(hint);
    if (!privateIPv4(m[1])) throw new Error('The TV must be on your local network (an address like 192.168.x.x).');
    var port = Number(m[2]);
    if (!m[2] || !(port > 0 && port < 65536)) throw new Error('The TV address needs its port, for example 192.168.1.20:41235.');
    var out = { host: m[1], port: port };
    var code = /[?&]code=(\d{6})(?:&|$)/.exec(String(input).trim());
    if (code) out.code = code[1];
    return out;
  }
  function validCode(code) { return /^\d{6}$/.test(String(code || '').trim()); }

  return { VERSION: VERSION, KEY_NAMES: KEY_NAMES, parseAccountLink: parseAccountLink, validateBundle: validateBundle, buildBundle: buildBundle, applyBundle: applyBundle, parseTvAddress: parseTvAddress, validCode: validCode };
});
