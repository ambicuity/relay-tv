// Settings ▸ Network ▸ VPN for every app: provider setup three ways (sign in with the VPN account,
// import a WireGuard .conf, or import an .ovpn file and sign in), automatic location naming,
// auto-connect on launch, auto-disconnect when the app goes to the background, and a kill switch.
// This module owns state, validation and credential hygiene only. It never opens a tunnel itself:
// the platform bridge (`window.relayShell.vpn`: the desktop main process or a native plugin) does,
// reading the saved credentials from the platform's own protected storage. With no bridge the
// module says so honestly instead of pretending.
// Credentials live ONLY in protected storage (shell/secrets.js slot 'vpn') and are never synced,
// backed up or sent to other devices (pair-ui copies API keys and Trakt tokens, never this slot).
(function () {
  'use strict';
  var C = window.__relayVpnCatalog;
  var PROVIDERS = C ? C.PROVIDERS : [];
  var SECRET_SLOT = 'vpn';
  var PREFS_KEY = 'relay.vpn.v1';
  var MAX_LOGIN = 256;
  var listeners = [];
  function changed() { listeners.slice().forEach(function (fn) { try { fn(); } catch (e) {} }); }
  function providerById(id) { return C ? C.provider(id) : null; }

  // ---- non-secret preferences (safe for localStorage) -------------------------------------------
  function str(v, max) { return typeof v === 'string' ? v.slice(0, max) : ''; }
  function loadPrefs() {
    var p = null;
    try { p = JSON.parse(localStorage.getItem(PREFS_KEY) || 'null'); } catch (e) { p = null; }
    p = p && typeof p === 'object' ? p : {};
    return {
      providerId: typeof p.providerId === 'string' && providerById(p.providerId) ? p.providerId : '',
      serverLabel: str(p.serverLabel, 120),
      country: /^[A-Z]{2}$/.test(p.country || '') ? p.country : '',
      protocol: p.protocol === 'OpenVPN' ? 'OpenVPN' : 'WireGuard',
      source: p.source === 'catalog' || p.source === 'file' ? p.source : '',
      location: str(p.location, 40),
      proto: p.proto === 'tcp' ? 'tcp' : 'udp',
      autoConnect: p.autoConnect === true,
      autoDisconnect: p.autoDisconnect === true,
      killSwitch: p.killSwitch === true,
    };
  }
  function storePrefs() {
    try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch (e) {}
  }
  var prefs = loadPrefs();
  function secrets() { return window.__relaySecrets || null; }

  // ---- WireGuard configuration parsing (values never appear in errors or logs) ------------------
  function parseSection(lines, name) {
    var out = {}, found = false, current = '';
    lines.forEach(function (raw) {
      var line = String(raw).split('#')[0].trim();
      if (!line) return;
      var section = /^\[(.+)\]$/.exec(line);
      if (section) { current = section[1].trim().toLowerCase(); if (current === name) found = true; return; }
      if (current !== name) return;
      var kv = /^([A-Za-z]+)\s*=\s*(.+)$/.exec(line);
      if (kv) out[kv[1].toLowerCase()] = kv[2].trim();
    });
    return found ? out : null;
  }
  function isKey(value) { return /^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw480]=$/.test(String(value || '')); }
  function parseWireGuard(text) {
    var lines = String(text || '').split(/\r?\n/);
    if (!String(text || '').trim()) throw new Error('Choose your WireGuard .conf file, or paste its text.');
    var iface = parseSection(lines, 'interface'), peer = parseSection(lines, 'peer');
    if (!iface) throw new Error('The configuration has no [Interface] section.');
    if (!peer) throw new Error('The configuration has no [Peer] section.');
    if (!iface.privatekey || !isKey(iface.privatekey)) throw new Error('The [Interface] section needs a valid PrivateKey.');
    if (!iface.address) throw new Error('The [Interface] section needs an Address.');
    if (!peer.publickey || !isKey(peer.publickey)) throw new Error('The [Peer] section needs a valid PublicKey.');
    var endpoint = /^(.+):(\d{1,5})$/.exec(peer.endpoint || '');
    var port = endpoint ? Number(endpoint[2]) : 0;
    if (!endpoint || !(port >= 1 && port <= 65535)) throw new Error('The [Peer] section needs an Endpoint like vpn.example.com:51820.');
    return {
      privateKey: iface.privatekey, address: iface.address, dns: iface.dns || '',
      publicKey: peer.publickey, endpoint: peer.endpoint,
      allowedIps: peer.allowedips || '0.0.0.0/0, ::/0',
      presharedKey: peer.presharedkey && isKey(peer.presharedkey) ? peer.presharedkey : '',
      keepalive: Math.max(0, Math.min(3600, Number(peer.persistentkeepalive) || 0)),
    };
  }
  function describe(endpoint, providerId) {
    return C ? C.describeEndpoint(endpoint, providerId) : { country: '', city: '', label: String(endpoint || ''), flag: '' };
  }

  // ---- bridge and capabilities -------------------------------------------------------------------
  // off: saved setup but tunnel down. connecting/on/disconnecting: a bridge is driving the tunnel.
  // error: the last attempt failed (message in status.error, never containing credentials).
  var state = { phase: 'off', error: '', at: 0, server: null };
  function bridge() { var shell = window.relayShell; return (shell && shell.vpn) || null; }
  // What this build can open. Unknown (or a bridgeless web build) starts optimistic for WireGuard
  // and corrects itself on first contact; OpenVPN is offered only once the bridge confirms it.
  var caps = { wireguard: true, openvpn: false, probed: false };
  function refreshBackend() {
    var b = bridge();
    if (!b || typeof b.status !== 'function') return Promise.resolve(status());
    return Promise.resolve().then(function () { return b.status(); }).then(function (s) {
      s = s || {};
      caps = {
        wireguard: s.wireguard !== undefined ? s.wireguard !== false : s.backend !== false,
        openvpn: s.openvpn === true, probed: true,
      };
      if (s.up === true && state.phase === 'off') state = { phase: 'on', error: '', at: Date.now(), server: state.server };
      changed(); return status();
    }).catch(function () { caps = { wireguard: false, openvpn: false, probed: true }; changed(); return status(); });
  }
  function capabilities() { var b = bridge(); return { bridge: !!b, wireguard: !!b && caps.wireguard, openvpn: !!b && caps.openvpn, probed: caps.probed }; }
  function canRun(protocol) { var c = capabilities(); return protocol === 'OpenVPN' ? c.openvpn : c.wireguard; }
  function available() { return hasSetup() ? canRun(prefs.protocol) : !!bridge() && (caps.wireguard || caps.openvpn); }

  // ---- location ----------------------------------------------------------------------------------
  /** Where the tunnel goes: { flag, label, auto, country }. For Automatic, the server picked last. */
  function location() {
    var auto = prefs.source === 'catalog' && (!prefs.location || prefs.location === 'auto');
    if (auto && state.server) {
      var d = describeServer(prefs.providerId, state.server);
      return { flag: d.flag, label: d.label, auto: true, country: d.country };
    }
    if (auto) return { flag: '⚡', label: 'Automatic (fastest)', auto: true, country: '' };
    return { flag: C && prefs.country ? C.flag(prefs.country) : '', label: prefs.serverLabel || '', auto: false, country: prefs.country };
  }
  function describeServer(providerId, server) {
    var s = C && server && server.id ? C.server(providerId, server.id) : null;
    if (s) return { flag: C.flag(s.country), label: C.serverLabel(s), country: s.country };
    return describe(server && server.host, providerId);
  }
  function locationLabel() { var l = location(); return l.label ? (C ? C.withFlag(l.flag, l.label) : l.label) : ''; }

  function status() {
    var provider = providerById(prefs.providerId);
    return {
      phase: state.phase, error: state.error, at: state.at, available: available(),
      setup: { providerId: prefs.providerId, serverLabel: prefs.serverLabel, protocol: prefs.protocol, source: prefs.source, location: prefs.location, proto: prefs.proto },
      provider: provider ? provider.label : '', location: location(),
    };
  }
  function summary() {
    var provider = providerById(prefs.providerId);
    if (!provider) return 'Not set up';
    if (!available()) return provider.label + ' · managed outside Relay on this device';
    var where = locationLabel();
    if (state.phase === 'on') return 'Connected' + (where ? ' · ' + where : '');
    if (state.phase === 'connecting') return prefs.source === 'catalog' && location().auto && !state.server ? 'Finding the fastest server…' : 'Connecting…';
    if (state.phase === 'disconnecting') return 'Disconnecting…';
    if (state.phase === 'error') return state.error || 'Connection failed';
    return 'Off' + (where ? ' · ' + where : '');
  }
  function fail(message) { state = { phase: 'error', error: message, at: Date.now(), server: state.server }; changed(); return Promise.reject(new Error(message)); }
  function connect() {
    var provider = providerById(prefs.providerId);
    if (!provider) return fail('Set up a VPN first: choose a provider, then sign in or import its configuration.');
    var S = secrets();
    if (!S) return fail('Secure storage is unavailable, so the saved setup cannot be opened.');
    var b = bridge();
    if (!b) return fail('Relay cannot open the tunnel on this device yet. Connect with your provider’s app; Relay follows the device connection.');
    if (!canRun(prefs.protocol)) return fail(prefs.protocol === 'OpenVPN'
      ? 'Signing in with your ' + provider.label + ' account works in the Mac and Windows apps. On this device, import a WireGuard file instead.'
      : 'This device cannot open WireGuard tunnels. Install the WireGuard tools, or connect with your provider’s app.');
    if (state.phase === 'on' || state.phase === 'connecting') return Promise.resolve(status());
    state = { phase: 'connecting', error: '', at: Date.now(), server: null }; changed();
    return S.getJson(SECRET_SLOT).then(function (saved) {
      if (!saved || !(saved.wireguard || saved.openvpn)) throw new Error('The saved VPN setup is missing. Set it up again.');
      return b.connect();
    }).then(function (res) {
      state = { phase: 'on', error: '', at: Date.now(), server: res && res.server ? res.server : null }; changed(); return status();
    }).catch(function (err) { return fail(err && err.message || 'The VPN connection failed.'); });
  }
  function disconnect() {
    var b = bridge();
    if (state.phase === 'off') return Promise.resolve(status());
    if (!b) { state = { phase: 'off', error: '', at: Date.now(), server: null }; changed(); return Promise.resolve(status()); }
    state = { phase: 'disconnecting', error: '', at: Date.now(), server: state.server }; changed();
    return Promise.resolve().then(function () { return b.disconnect(); })
      .then(function () { state = { phase: 'off', error: '', at: Date.now(), server: null }; changed(); return status(); })
      .catch(function (err) { return fail(err && err.message || 'Disconnecting failed.'); });
  }
  /** Connected → reconnect so a new location or protocol takes effect; otherwise nothing. */
  function reconnectIfOn() {
    if (state.phase !== 'on') return Promise.resolve(status());
    return disconnect().then(connect);
  }
  // UHF-style automation: connect when the app opens, optionally drop when it leaves.
  function handleForeground() {
    if (!prefs.autoConnect || !hasSetup() || !bridge() || state.phase === 'on' || state.phase === 'connecting') return Promise.resolve(status());
    return connect().catch(function () { return status(); });
  }
  function handleBackground() {
    if (!prefs.autoDisconnect || !bridge() || state.phase === 'off') return Promise.resolve(status());
    return disconnect().catch(function () { return status(); });
  }

  // ---- setup --------------------------------------------------------------------------------------
  function login(input) {
    var username = String(input && input.username || '').trim(), password = String(input && input.password || '');
    if (!username) throw new Error('Enter your VPN username.');
    if (!password) throw new Error('Enter your VPN password.');
    if (username.length > MAX_LOGIN || password.length > MAX_LOGIN) throw new Error('That username or password is too long.');
    if (/[\r\n]/.test(username) || /[\r\n]/.test(password)) throw new Error('The username and password cannot contain line breaks.');
    return { username: username, password: password };
  }
  /** Builds { secret, prefs } for a setup, or throws a user-facing Error. Nothing is saved here. */
  function prepare(provider, input) {
    // Older callers (and saved flows) pass only configText: that is a WireGuard import.
    var method = input && (input.method || (input.configText ? 'wireguard' : ''));
    if (method === 'wireguard') {
      var wg = parseWireGuard(input.configText);
      var where = describe(wg.endpoint, provider.id);
      return {
        secret: { providerId: provider.id, protocol: 'WireGuard', wireguard: wg },
        prefs: { protocol: 'WireGuard', source: '', location: '', serverLabel: where.label, country: where.country },
        handOff: input.configText,
      };
    }
    if (method === 'signin') {
      if (!C || !C.servers(provider.id).length) throw new Error(provider.label + ' sign-in is not available. Import a configuration file instead.');
      var loc = input.location && input.location !== 'auto' ? C.server(provider.id, input.location) : null;
      if (input.location && input.location !== 'auto' && !loc) throw new Error('Choose a location from the list.');
      var creds = login(input);
      var proto = input.proto === 'tcp' ? 'tcp' : 'udp';
      return {
        secret: { providerId: provider.id, protocol: 'OpenVPN', openvpn: { source: 'catalog', location: loc ? loc.id : 'auto', proto: proto, username: creds.username, password: creds.password } },
        prefs: { protocol: 'OpenVPN', source: 'catalog', location: loc ? loc.id : 'auto', proto: proto, serverLabel: loc ? C.serverLabel(loc) : '', country: loc ? loc.country : '' },
      };
    }
    if (method === 'ovpn') {
      if (!C) throw new Error('OpenVPN import is unavailable in this build.');
      var clean = C.sanitizeOvpn(input.configText);
      var creds2 = login(input);
      var at = describe(clean.remotes[0].host, provider.id);
      return {
        secret: { providerId: provider.id, protocol: 'OpenVPN', openvpn: { source: 'file', configText: clean.config, proto: clean.remotes[0].proto, username: creds2.username, password: creds2.password } },
        prefs: { protocol: 'OpenVPN', source: 'file', location: '', proto: clean.remotes[0].proto, serverLabel: at.label, country: at.country },
      };
    }
    throw new Error('Choose how to set up ' + provider.label + '.');
  }
  // Only non-secret fields are kept in prefs; keys and logins go to protected storage.
  function saveSetup(input) {
    var provider = providerById(input && input.providerId);
    if (!provider) return Promise.reject(new Error('Choose a VPN provider.'));
    var plan;
    try { plan = prepare(provider, input); } catch (err) { return Promise.reject(err); }
    var S = secrets();
    if (!S) return Promise.reject(new Error('Secure storage is unavailable, so the setup cannot be saved.'));
    var wasOn = state.phase === 'on';
    var before = wasOn ? disconnect().catch(function () {}) : Promise.resolve();
    return before.then(function () { return S.setJson(SECRET_SLOT, plan.secret); }).then(function () {
      // Platforms whose tunnel lives outside the app Keychain (iOS packet tunnel) take a copy of
      // WireGuard setups; bridges without importConfig (desktop, Android) skip this. A failed
      // hand-off rejects the save so the setup never looks complete when the tunnel cannot read it.
      var b = bridge();
      if (plan.handOff && b && typeof b.importConfig === 'function') return b.importConfig({ config: plan.handOff });
    }).then(function () {
      prefs = Object.assign({}, prefs, plan.prefs, { providerId: provider.id });
      storePrefs();
      state = { phase: 'off', error: '', at: Date.now(), server: null };
      changed();
      return wasOn ? connect().catch(function () { return status(); }) : status();
    });
  }
  /** Changes the location or UDP/TCP of an account sign-in, keeping the saved login. */
  function updateSignIn(change) {
    var S = secrets();
    if (prefs.source !== 'catalog' || !S || !C) return Promise.reject(new Error('Sign in with your VPN account first.'));
    var loc = change && change.location && change.location !== 'auto' ? C.server(prefs.providerId, change.location) : null;
    if (change && change.location && change.location !== 'auto' && !loc) return Promise.reject(new Error('Choose a location from the list.'));
    return S.getJson(SECRET_SLOT).then(function (saved) {
      if (!saved || !saved.openvpn) throw new Error('The saved sign-in is missing. Sign in again.');
      var o = Object.assign({}, saved.openvpn);
      if (change && 'location' in change) o.location = loc ? loc.id : 'auto';
      if (change && change.proto) o.proto = change.proto === 'tcp' ? 'tcp' : 'udp';
      return S.setJson(SECRET_SLOT, Object.assign({}, saved, { openvpn: o })).then(function () {
        var next = { location: o.location, proto: o.proto };
        if (change && 'location' in change) Object.assign(next, { serverLabel: loc ? C.serverLabel(loc) : '', country: loc ? loc.country : '' });
        prefs = Object.assign({}, prefs, next); storePrefs();
        if (state.phase !== 'on') state = Object.assign({}, state, { server: null });
        changed();
        return reconnectIfOn();
      });
    });
  }
  function removeSetup() {
    var S = secrets();
    var down = state.phase === 'on' || state.phase === 'connecting' ? disconnect().catch(function () {}) : Promise.resolve();
    return down.then(function () {
      prefs = Object.assign({}, prefs, { providerId: '', serverLabel: '', country: '', protocol: 'WireGuard', source: '', location: '', proto: 'udp' });
      storePrefs();
      state = { phase: 'off', error: '', at: Date.now(), server: null };
      return S ? S.set(SECRET_SLOT, null) : null;
    }).then(function () {
      var b = bridge();
      if (b && typeof b.removeConfig === 'function') return b.removeConfig().catch(function () {});
    }).then(function () { changed(); return status(); });
  }
  /** Updates only the automation preferences named in `next` (others keep their value). */
  function setPrefs(next) {
    var n = next || {};
    var merged = {};
    ['autoConnect', 'autoDisconnect', 'killSwitch'].forEach(function (k) { merged[k] = k in n ? !!n[k] : prefs[k]; });
    prefs = Object.assign({}, prefs, merged);
    storePrefs(); changed();
    return getPrefs();
  }
  function togglePref(key) { var p = {}; p[key] = !prefs[key]; return setPrefs(p); }
  function getPrefs() { return { autoConnect: prefs.autoConnect, autoDisconnect: prefs.autoDisconnect, killSwitch: prefs.killSwitch }; }
  function hasSetup() { return !!providerById(prefs.providerId); }
  /** Fastest servers first for providers with a built-in list: [{ id, ms }] ([] when unknown). */
  function rank(providerId) {
    var b = bridge();
    if (!b || typeof b.rank !== 'function') return Promise.resolve([]);
    return Promise.resolve().then(function () { return b.rank(providerId); }).then(function (r) { return Array.isArray(r) ? r : []; }, function () { return []; });
  }
  // Kill switch: when on, streams must not start (or continue) unless the tunnel is up. The
  // player checks this on every tick; the Settings toggle lives next to the automation prefs.
  function shouldBlockStreams() {
    return !!(prefs.killSwitch && hasSetup() && available() && state.phase !== 'on');
  }
  window.__relayVpn = Object.freeze({
    PROVIDERS: PROVIDERS, providerById: providerById, parseWireGuard: parseWireGuard,
    status: status, summary: summary, available: available, capabilities: capabilities, hasSetup: hasSetup,
    location: location, locationLabel: locationLabel,
    connect: connect, disconnect: disconnect, refreshBackend: refreshBackend, shouldBlockStreams: shouldBlockStreams,
    handleForeground: handleForeground, handleBackground: handleBackground,
    saveSetup: saveSetup, updateSignIn: updateSignIn, removeSetup: removeSetup, rank: rank,
    setPrefs: setPrefs, togglePref: togglePref, getPrefs: getPrefs,
    onChange: function (fn) { listeners.push(fn); },
  });
  // Learn once what this build can open, so Settings offers only methods that work here.
  try { refreshBackend(); } catch (e) {}
})();
