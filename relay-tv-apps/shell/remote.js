// Phone-as-remote protocol. A TV (native RelayRemote service on the local network) pairs a phone once
// with the 6-digit code it shows; the phone then sends remote commands with its token:
//   POST /remote/pair   { code, name }          -> { ok, token, tv }
//   POST /remote/cmd    { token, cmd }          -> { ok }        cmd: { type: 'key', key } | { type: 'text', text }
//   POST /remote/state  { token }               -> { ok, state: { title, sub, playing, live } }
// Bodies are sent as text/plain JSON (no CORS preflight from a browser). This file validates commands,
// applies them on the TV (as the remote's own key events) and is the phone-side client.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RelayRemote = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var KEYS = ['Up', 'Down', 'Left', 'Right', 'Enter', 'Back', 'Home', 'Menu', 'PlayPause', 'Stop', 'Rewind', 'FastForward', 'ChannelUp', 'ChannelDown',
    'Digit0', 'Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8', 'Digit9'];
  var MAX_TEXT = 100, MAX_NAME = 40;
  var STORE = 'relay.remote.v1';
  var TIMEOUT_MS = 6000;

  // KeyboardEvent { key, code, keyCode } the TV shell already understands (shell/tv-shell.js).
  var KEY_EVENTS = {
    Up: ['ArrowUp', 38], Down: ['ArrowDown', 40], Left: ['ArrowLeft', 37], Right: ['ArrowRight', 39], Enter: ['Enter', 13],
    Menu: ['ContextMenu', 93], PlayPause: ['MediaPlayPause', 179], Stop: ['MediaStop', 178], Rewind: ['MediaRewind', 227], FastForward: ['MediaFastForward', 228],
    ChannelUp: ['ChannelUp', 427], ChannelDown: ['ChannelDown', 428],
  };

  /** A command from the network, validated, or an Error thrown. */
  function validateCommand(cmd) {
    if (!cmd || typeof cmd !== 'object') throw new Error('No command.');
    if (cmd.type === 'key') {
      if (KEYS.indexOf(cmd.key) < 0) throw new Error('Unknown key.');
      return { type: 'key', key: cmd.key };
    }
    if (cmd.type === 'text') {
      var text = String(cmd.text === undefined ? '' : cmd.text).replace(/[\u0000-\u001f\u007f]/g, '').slice(0, MAX_TEXT);
      return { type: 'text', text: text };
    }
    throw new Error('Unknown command.');
  }
  function cleanName(name) { return String(name || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, MAX_NAME) || 'Phone'; }

  /** The TV's address: a local network IPv4 (or loopback for development) with its port. */
  function parseAddress(input) {
    var m = /^(?:https?:\/\/)?(\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})(?:\/[^\s]*)?$/i.exec(String(input || '').trim());
    if (!m) throw new Error('Enter the address shown on the TV, for example 192.168.1.20:47820.');
    var p = m[1].split('.').map(Number), port = Number(m[2]);
    if (p.some(function (x) { return x > 255; }) || !(port > 0 && port < 65536)) throw new Error('That address is not valid.');
    var local = p[0] === 10 || (p[0] === 192 && p[1] === 168) || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) || p[0] === 127;
    if (!local) throw new Error('The TV must be on your local network (an address like 192.168.x.x).');
    var out = { host: m[1], port: port };
    var code = /[?&]code=(\d{6})(?:&|$)/.exec(String(input));
    if (code) out.code = code[1];
    return out;
  }

  // ---- TV side: apply a command ------------------------------------------------------------------
  /**
   * env: { dispatchKey(key, code, keyCode), back(), home(), typeText(text) }.
   * Returns a short description of what happened (for logs/tests).
   */
  function apply(cmd, env) {
    var c = validateCommand(cmd);
    if (c.type === 'text') { env.typeText(c.text); return 'text'; }
    if (c.key === 'Back') { env.back(); return 'back'; }
    if (c.key === 'Home') { env.home(); return 'home'; }
    if (/^Digit\d$/.test(c.key)) { var d = c.key.slice(5); env.dispatchKey(d, c.key, 48 + Number(d)); return 'digit'; }
    var k = KEY_EVENTS[c.key];
    env.dispatchKey(k[0], k[0], k[1]);
    return 'key';
  }

  // ---- phone side: client ---------------------------------------------------------------------------
  /** A client over { post(url, bodyText) -> Promise<{ status, data }> } and a { load, save } store. */
  function createClient(options) {
    var post = options.post, store = options.store;
    function saved() { var v = store.load(); return v && v.host && v.port && v.token ? v : null; }
    function url(t, path) { return 'http://' + t.host + ':' + t.port + path; }
    function call(t, path, body) {
      return post(url(t, path), JSON.stringify(body)).then(function (r) {
        var data = r && r.data && typeof r.data === 'object' ? r.data : {};
        if (r.status === 401 || r.status === 403) throw Object.assign(new Error(data.error || 'The TV no longer accepts this phone. Pair it again.'), { unpaired: r.status === 401 });
        if (r.status < 200 || r.status >= 300 || data.ok === false) throw new Error(data.error || 'The TV answered ' + r.status + '.');
        return data;
      }, function () { throw new Error('The TV could not be reached. Make sure Relay TV is open on the TV and both are on the same Wi-Fi.'); });
    }
    function pair(address, code, name) {
      var t = parseAddress(address);
      var c = String(code || t.code || '').trim();
      if (!/^\d{6}$/.test(c)) return Promise.reject(new Error('Enter the 6-digit code shown on the TV.'));
      return call(t, '/remote/pair', { code: c, name: cleanName(name) }).then(function (data) {
        if (typeof data.token !== 'string' || data.token.length < 32) throw new Error('The TV did not accept the pairing.');
        var entry = { host: t.host, port: t.port, token: data.token, tv: cleanName(data.tv || 'TV') };
        store.save(entry);
        return entry;
      });
    }
    function send(cmd) {
      var t = saved();
      if (!t) return Promise.reject(new Error('Pair with a TV first.'));
      var valid;
      try { valid = validateCommand(cmd); } catch (err) { return Promise.reject(err); }
      return call(t, '/remote/cmd', { token: t.token, cmd: valid }).catch(function (err) { if (err.unpaired) store.save(null); throw err; });
    }
    function state() {
      var t = saved();
      if (!t) return Promise.resolve(null);
      return call(t, '/remote/state', { token: t.token }).then(function (d) { return d.state || null; });
    }
    function forget() { store.save(null); }
    return Object.freeze({ pair: pair, send: send, state: state, forget: forget, paired: saved, KEYS: KEYS });
  }

  // HTTP for the client: the native plugin on phones (no CORS), fetch elsewhere.
  function defaultPost() {
    var C = typeof window !== 'undefined' && window.Capacitor;
    var http = C && C.isNativePlatform && C.isNativePlatform() && C.Plugins && C.Plugins.CapacitorHttp;
    return function (u, body) {
      if (http) return http.request({ method: 'POST', url: u, headers: { 'Content-Type': 'text/plain' }, data: body, readTimeout: TIMEOUT_MS, connectTimeout: TIMEOUT_MS })
        .then(function (r) { var d = r.data; if (typeof d === 'string') { try { d = JSON.parse(d); } catch (e) { d = {}; } } return { status: r.status, data: d }; });
      var ctrl = typeof AbortController === 'function' ? new AbortController() : null;
      var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, TIMEOUT_MS) : null;
      return fetch(u, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: body, signal: ctrl && ctrl.signal })
        .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { return { status: r.status, data: d }; }); })
        .finally(function () { if (timer) clearTimeout(timer); });
    };
  }
  function localStore() {
    return {
      load: function () { try { return JSON.parse(localStorage.getItem(STORE) || 'null'); } catch (e) { return null; } },
      save: function (v) { try { if (v) localStorage.setItem(STORE, JSON.stringify(v)); else localStorage.removeItem(STORE); } catch (e) { /* storage full */ } },
    };
  }

  return { KEYS: KEYS, validateCommand: validateCommand, parseAddress: parseAddress, apply: apply, createClient: createClient, defaultPost: defaultPost, localStore: localStore, cleanName: cleanName };
});
