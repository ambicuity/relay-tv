// Manual channel-logo and guide-id overrides. Providers often ship a wrong or missing logo, or an
// EPG id that matches no XMLTV channel. A user override (per playlist, keyed by the provider's
// stream id) replaces the logo the badges show (shell/channel-logos.js) and the id XMLTV
// matching uses (shell/live-data.js guideChannels → shell/xmltv-sources.js). Stored in
// localStorage; only stream ids, http(s) logo URLs and guide ids — never credentials.
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.RelayChannelOverrides = api; api.install(); }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var STORE = 'relay.channel-overrides.v1';
  var MAX_OVERRIDES = 2000;
  var MAX_URL = 2048, MAX_EPG = 128;

  function cleanLogo(value) {
    var v = String(value || '').trim();
    if (!v) return '';
    if (v.length > MAX_URL) throw new Error('That logo address is too long.');
    var u;
    try { u = new URL(v); } catch (e) { throw new Error('Enter a full logo address starting with https://'); }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('The logo address must start with http:// or https://');
    return u.href;
  }
  function cleanEpg(value) {
    var v = String(value || '').trim();
    if (v.length > MAX_EPG) throw new Error('That guide id is too long.');
    if (/[\u0000-\u001f<>]/.test(v)) throw new Error('That guide id contains characters XMLTV ids cannot have.');
    return v;
  }

  /** A registry over a { load(): map, save(map) } backend. map: sid -> { logo, epg }. */
  function createOverrides(backend) {
    var listeners = [];
    function read() { var m = backend.load(); return m && typeof m === 'object' && !Array.isArray(m) ? m : {}; }
    function emit() { listeners.slice().forEach(function (fn) { try { fn(); } catch (e) {} }); }
    function get(sid) { var e = read()[String(sid)]; return e ? { logo: e.logo || '', epg: e.epg || '' } : null; }
    function set(sid, input) {
      var key = String(sid || '').trim();
      if (!key || key.length > 64) throw new Error('Choose a channel first.');
      var entry = { logo: cleanLogo(input && input.logo), epg: cleanEpg(input && input.epg) };
      var map = Object.assign({}, read());
      if (!entry.logo && !entry.epg) delete map[key];
      else {
        if (!map[key] && Object.keys(map).length >= MAX_OVERRIDES) throw new Error('Too many channel overrides. Remove some first.');
        map[key] = entry;
      }
      backend.save(map); emit();
      return get(key);
    }
    function remove(sid) { var map = Object.assign({}, read()); delete map[String(sid)]; backend.save(map); emit(); }
    function list() { var map = read(); return Object.keys(map).map(function (sid) { return { sid: sid, logo: map[sid].logo || '', epg: map[sid].epg || '' }; }); }
    function logoFor(sid, fallback) { var e = get(sid); return e && e.logo ? e.logo : fallback; }
    function epgFor(sid, fallback) { var e = get(sid); return e && e.epg ? e.epg : fallback; }
    return Object.freeze({ get: get, set: set, remove: remove, list: list, logoFor: logoFor, epgFor: epgFor, onChange: function (fn) { listeners.push(fn); } });
  }

  // ---- app wiring ------------------------------------------------------------------------------
  function library() { var L = window.__relayLive; return L && L.playlist ? String(L.libraryId || L.playlist.host || L.playlist.name || 'default') : 'default'; }
  function readAll() { try { var v = JSON.parse(localStorage.getItem(STORE) || '{}'); return v && typeof v === 'object' ? v : {}; } catch (e) { return {}; } }

  // Re-points the badges of overridden channels at their custom logo.
  function applyLogos(api) {
    var L = window.__relayLive, logos = window.__relayLogos;
    if (!L || !logos) return;
    var chans = (L.allChannels || L.channels || []);
    chans.forEach(function (ch) {
      var custom = api.logoFor(ch.sid, '');
      if (!custom && !ch.__relayOriginalIcon) return;
      if (ch.__relayOriginalIcon === undefined) Object.defineProperty(ch, '__relayOriginalIcon', { value: ch.icon || '', writable: true, enumerable: false });
      ch.icon = custom || ch.__relayOriginalIcon;
      logos.attach(ch, ch.icon);
    });
  }

  function install() {
    if (typeof window === 'undefined' || typeof localStorage === 'undefined' || window.__relayChannelOverrides) return;
    var api = createOverrides({
      load: function () { return readAll()[library()] || {}; },
      save: function (map) {
        try { var all = readAll(); all[library()] = map; localStorage.setItem(STORE, JSON.stringify(all)); }
        catch (e) { throw new Error('The override could not be saved: storage is full.'); }
      },
    });
    window.__relayChannelOverrides = Object.freeze(Object.assign({}, api, { apply: function () { applyLogos(api); } }));
    api.onChange(function () { applyLogos(api); });
    // Apply once the catalog has loaded (and again whenever it is rebuilt).
    var last = null, lastChannels = null;
    setInterval(function () {
      var L = window.__relayLive, chans = L && (L.allChannels || L.channels);
      if (chans && (L !== last || chans !== lastChannels)) { last = L; lastChannels = chans; applyLogos(api); }
    }, 1000);
  }

  return { install: install, createOverrides: createOverrides, cleanLogo: cleanLogo, cleanEpg: cleanEpg };
});
