// VPN setup flow shared by the desktop/TV and phone Settings screens (shell/desktop-features.js,
// shell/mobile-features.js draw the rows in each design's own style). Holds the provider being set
// up, which setup methods work on this device, the setup dialogs (sign in, WireGuard file, .ovpn
// file), and the location list with fastest-first ordering. State and secrets stay in shell/vpn.js.
(function () {
  'use strict';
  var V = function () { return window.__relayVpn; };
  var C = function () { return window.__relayVpnCatalog; };
  var listeners = [];
  function changed() { listeners.slice().forEach(function (fn) { try { fn(); } catch (e) {} }); }
  var RANK_TTL_MS = 5 * 60 * 1000;
  var selectedId = '';
  var ranked = { providerId: '', at: 0, ms: {}, pending: false };

  function isTv() { return !!window.__relayTv || !!window.__relayPinWindow; }
  function isDesktop() { return !!(window.relayShell && window.relayShell.kind === 'electron'); }
  function logo(providerId) {
    var p = C() && C().provider(providerId);
    return p && p.logo ? new URL(p.logo, document.baseURI).href : '';
  }
  /** CSS background for a logo tile (falls back to a neutral tile for "Other provider"). */
  function logoBackground(providerId, fallback) {
    var url = logo(providerId);
    return url ? 'url("' + url + '") center/cover no-repeat, #fff' : (fallback || 'rgba(255,255,255,.12)');
  }
  function select(providerId) { selectedId = providerId; changed(); }
  function selected() { return C() ? C().provider(selectedId) : null; }

  // ---- methods ------------------------------------------------------------------------------------
  var METHOD_INFO = {
    signin: { icon: 'log-in', label: function (p) { return 'Sign in with your ' + p.label + ' account'; }, hint: 'Username and password · Automatic or any location' },
    wireguard: { icon: 'file-key', label: function () { return 'Import a WireGuard file (.conf)'; }, hint: 'From the WireGuard or manual-setup page of your account' },
    ovpn: { icon: 'file-lock', label: function () { return 'Import an OpenVPN file (.ovpn) and sign in'; }, hint: 'Any server file from your provider plus your VPN login' },
  };
  function unavailableReason(method) {
    var caps = V() ? V().capabilities() : { bridge: false, wireguard: false, openvpn: false };
    if (!caps.bridge && !isDesktop()) return 'This version cannot open VPN tunnels. Connect with your provider’s app; Relay follows the device connection.';
    if (method === 'wireguard') {
      if (caps.wireguard) return '';
      if (isDesktop()) return 'Install the WireGuard tools first (on a Mac: brew install wireguard-tools).';
      // Android and Google TV tunnel through the official WireGuard app (shell/provider-runtime.js RelayVpn).
      return 'Install the WireGuard app from Google Play first, then come back here.';
    }
    if (caps.openvpn) return '';
    if (isDesktop()) return 'Install OpenVPN first (on a Mac: brew install openvpn), then reopen Settings.';
    return 'Works in the Mac and Windows apps. On this ' + (isTv() ? 'TV' : 'device') + ', import a WireGuard file instead.';
  }
  /** [{ id, icon, label, hint, enabled }] for a provider, in the order they should be offered. */
  function methods(p) {
    return p.methods.map(function (m) {
      var why = unavailableReason(m);
      return { id: m, icon: METHOD_INFO[m].icon, label: METHOD_INFO[m].label(p), hint: why || METHOD_INFO[m].hint, enabled: !why };
    });
  }
  function providerHint(p) {
    var parts = p.methods.map(function (m) { return m === 'signin' ? 'Sign in' : m === 'wireguard' ? 'WireGuard file' : 'OpenVPN file'; });
    return parts.join(' · ');
  }

  // ---- dialogs ------------------------------------------------------------------------------------
  function dd() { return window.__relayDropdown; }
  function style() { return isTv() || !isDesktop() ? 'sheet' : 'menu'; }
  // Saving connects straight away where the tunnel can run here, so a wrong login or a broken file
  // shows up in the dialog (which stays open with the reason) instead of later.
  function saveAndConnect(input, canConnect, onDone) {
    return V().saveSetup(input).then(function () {
      if (!canConnect) return null;
      return V().connect().catch(function (err) {
        throw new Error('Saved, but the connection failed: ' + (err && err.message || 'unknown error'));
      });
    }).then(function () { if (onDone) onDone(); });
  }
  function openSignIn(p, onDone) {
    var canConnect = !unavailableReason('signin');
    var loc = V().status().setup.source === 'catalog' && V().status().setup.providerId === p.id ? V().status().setup.location : 'auto';
    dd().dialog({ style: style(), title: 'Sign in to ' + p.label,
      message: p.loginHint + ' Relay connects to the fastest server automatically; you can pick a location afterwards.',
      fields: [
        { name: 'username', label: 'Username', placeholder: 'Username' },
        { name: 'password', label: 'Password', placeholder: 'Password', secret: true },
      ],
      link: p.help ? { label: 'Find your ' + p.label + ' login', url: p.help } : null,
      primary: { label: canConnect ? 'Sign in & connect' : 'Save', run: function (v) {
        return saveAndConnect({ providerId: p.id, method: 'signin', location: loc || 'auto', proto: V().status().setup.proto, username: v.username, password: v.password }, canConnect, onDone);
      } },
    });
  }
  function detected(text) {
    if (!/\[Peer\]/i.test(text || '')) return '';
    var m = /^\s*Endpoint\s*=\s*(\S+)/mi.exec(text || '');
    if (!m || !C()) return '';
    var d = C().describeEndpoint(m[1]);
    return 'Location: ' + C().withFlag(d.flag, d.label);
  }
  function openWireGuard(p, onDone) {
    var canConnect = !unavailableReason('wireguard');
    dd().dialog({ style: style(), title: p.label + ' · WireGuard',
      message: 'Choose the .conf file you downloaded from your ' + p.label + ' account, or paste its text. Relay names the location from the server automatically.',
      // A chosen file loads into a hidden field so its private key is never shown on screen.
      fields: [
        { name: 'conffile', label: 'WireGuard file', file: true, accept: '.conf,.txt', fill: 'filetext' },
        { name: 'filetext', label: 'File contents', multiline: true, hidden: true },
        { name: 'config', label: 'Or paste the configuration', placeholder: '[Interface]\nPrivateKey = …', multiline: true },
      ],
      link: p.help ? { label: 'Get a WireGuard file from ' + p.label, url: p.help } : null,
      onChange: function (v, update) { update({ status: detected(v.config || v.filetext), error: '' }); },
      primary: { label: canConnect ? 'Save & connect' : 'Save', run: function (v) {
        return saveAndConnect({ providerId: p.id, method: 'wireguard', configText: v.config || v.filetext }, canConnect, onDone);
      } },
    });
  }
  function openOvpn(p, onDone) {
    var canConnect = !unavailableReason('ovpn');
    dd().dialog({ style: style(), title: p.label + ' · OpenVPN',
      message: 'Choose one server file (.ovpn) from your ' + p.label + ' account, then enter your VPN login. ' + p.loginHint,
      fields: [
        { name: 'ovpnfile', label: 'OpenVPN file', file: true, accept: '.ovpn,.conf,.txt', fill: 'config' },
        { name: 'config', label: 'Configuration', multiline: true, hidden: true },
        { name: 'username', label: 'Username', placeholder: 'Username' },
        { name: 'password', label: 'Password', placeholder: 'Password', secret: true },
      ],
      link: p.help ? { label: 'Get an OpenVPN file from ' + p.label, url: p.help } : null,
      onChange: function (v, update) {
        if (!v.config || !C()) return;
        try { var r = C().sanitizeOvpn(v.config); var d = C().describeEndpoint(r.remotes[0].host, p.id); update({ status: 'Location: ' + C().withFlag(d.flag, d.label), error: '' }); }
        catch (err) { update({ error: err.message }); }
      },
      primary: { label: canConnect ? 'Sign in & connect' : 'Save', run: function (v) {
        return saveAndConnect({ providerId: p.id, method: 'ovpn', configText: v.config, username: v.username, password: v.password }, canConnect, onDone);
      } },
    });
  }
  /** Opens the dialog for a method; onDone runs after a successful save (and connect). */
  function start(methodId, onDone) {
    var p = selected();
    if (!p || !V() || !dd()) return;
    if (methodId === 'signin') return openSignIn(p, onDone);
    if (methodId === 'wireguard') return openWireGuard(p, onDone);
    if (methodId === 'ovpn') return openOvpn(p, onDone);
  }

  // ---- locations ----------------------------------------------------------------------------------
  function loadRank(providerId, force) {
    if (!V() || ranked.pending) return;
    if (!force && ranked.providerId === providerId && Date.now() - ranked.at < RANK_TTL_MS) return;
    ranked = { providerId: providerId, at: ranked.at, ms: ranked.providerId === providerId ? ranked.ms : {}, pending: true };
    changed();
    V().rank(providerId).then(function (list) {
      var ms = {};
      list.forEach(function (r) { if (r && r.id) ms[r.id] = typeof r.ms === 'number' ? r.ms : null; });
      ranked = { providerId: providerId, at: Date.now(), ms: ms, pending: false };
      changed();
    });
  }
  /** { auto, measuring, items:[{ id, flag, label, hint, selected, ms }] } for the signed-in provider. */
  function locations() {
    var st = V() ? V().status() : null;
    var pid = st && st.setup.providerId;
    var list = C() && pid ? C().servers(pid) : [];
    var current = st && st.setup.location || 'auto';
    var mine = ranked.providerId === pid ? ranked.ms : {};
    var items = list.map(function (s) {
      var ms = mine[s.id];
      return { id: s.id, flag: C().flag(s.country), label: C().serverLabel(s), ms: ms, hint: ms === null ? 'Not reachable' : typeof ms === 'number' ? ms + ' ms' : '', selected: current === s.id };
    });
    var hasTimes = items.some(function (i) { return typeof i.ms === 'number'; });
    items.sort(function (a, b) {
      if (hasTimes) {
        var am = typeof a.ms === 'number' ? a.ms : Infinity, bm = typeof b.ms === 'number' ? b.ms : Infinity;
        if (am !== bm) return am - bm;
      }
      return a.label.localeCompare(b.label);
    });
    var fastest = hasTimes ? items[0] : null;
    return {
      auto: { id: 'auto', flag: '⚡', label: 'Automatic (fastest)', selected: current === 'auto', hint: fastest && typeof fastest.ms === 'number' ? 'Now: ' + C().withFlag(fastest.flag, fastest.label) + ' · ' + fastest.ms + ' ms' : 'Measures every server when you connect' },
      measuring: ranked.pending, items: items,
    };
  }
  function pickLocation(id) { return V().updateSignIn({ location: id }); }
  function setProto(proto) { return V().updateSignIn({ proto: proto }); }

  window.__relayVpnUI = Object.freeze({
    logo: logo, logoBackground: logoBackground, select: select, selected: selected,
    methods: methods, providerHint: providerHint, start: start,
    locations: locations, loadRank: loadRank, pickLocation: pickLocation, setProto: setProto,
    onChange: function (fn) { listeners.push(fn); },
  });
})();
