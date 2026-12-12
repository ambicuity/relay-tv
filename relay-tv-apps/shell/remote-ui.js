// Phone-as-remote (protocol: shell/remote.js).
//  - TV (Android TV / Google TV / Fire TV): Settings ▸ General ▸ Phone remote pairs a phone (QR + code)
//    and lists paired phones. Commands from a paired phone are applied as remote keys; the TV reports
//    what is playing so the phone can show it.
//  - Phone: Settings ▸ TV remote opens a remote (D-pad, OK, Back, Home, play/pause, channel ±,
//    number pad, search). The first time, it scans the TV's QR code or takes the address and code.
(function () {
  'use strict';
  var R = window.RelayRemote;
  if (!R) return;
  var C = window.Capacitor;
  var native = !!(C && C.isNativePlatform && C.isNativePlatform());
  var isTv = !!window.__relayPinWindow;
  var plugin = isTv && native && C.registerPlugin ? C.registerPlugin('RelayRemote') : null;

  function el(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; }
  function design(pred) { return window.__relayDesign && window.__relayDesign.findRoot(pred); }
  function tvRoot() { return design(function (l) { return typeof l.settingsData === 'function' && typeof l.guideRow === 'function'; }); }

  // ---- TV side -------------------------------------------------------------------------------------
  var tv = { devices: [], overlay: null, listeners: [], lastState: '' };
  function key(k, code, keyCode) {
    var ev = new KeyboardEvent('keydown', { key: k, code: code, bubbles: true, cancelable: true });
    try { Object.defineProperty(ev, 'keyCode', { get: function () { return keyCode; } }); } catch (e) { /* read-only in some engines */ }
    window.dispatchEvent(ev);
    window.dispatchEvent(new KeyboardEvent('keyup', { key: k, code: code, bubbles: true, cancelable: true }));
  }
  function setReactInput(input, value) {
    var setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }
  var tvEnv = {
    dispatchKey: key,
    back: function () { if (window.__relayTv && window.__relayTv.back) window.__relayTv.back(); else key('Escape', 'Escape', 27); },
    home: function () {
      var c = tvRoot(); if (!c) return;
      c.setState({ player: null, settings: false, sheet: null, menu: null, alert: null, focus: 'main' });
      c.nav('home');
    },
    typeText: function (text) {
      var c = tvRoot(); if (!c) return;
      var field = document.activeElement && document.activeElement.tagName === 'INPUT' ? document.activeElement : null;
      if (!field) {
        if (c.state.player) c.setState({ player: null });
        if (typeof c.focusSearch === 'function') c.focusSearch();
        field = document.querySelector('input[placeholder*="Search" i]');
      }
      if (field) { setReactInput(field, text); field.blur(); } else c.setState({ q: text }); // typed on the phone: no TV keyboard
    },
  };
  function apply(json) {
    var cmd;
    try { cmd = typeof json === 'string' ? JSON.parse(json) : json; R.apply(cmd, tvEnv); }
    catch (err) { console.warn('[relay-remote] command ignored:', err && err.message); }
  }
  function reportState() {
    var c = tvRoot(), p = c && c.state.player;
    var state = { title: p ? String(p.title || '') : '', sub: p ? String(p.sub || '') : '', playing: !!(p && !c.state.paused), live: !!(p && p.live) };
    var key = JSON.stringify(state);
    if (key === tv.lastState || !plugin) return;
    tv.lastState = key;
    plugin.setState(state).catch(function () {});
  }
  function refreshDevices() {
    if (!plugin) return Promise.resolve([]);
    return plugin.list().then(function (r) { tv.devices = (r && r.devices) || []; var c = tvRoot(); if (c) c.setState({}); return tv.devices; });
  }
  function closePairing() {
    if (tv.overlay) { tv.overlay.remove(); tv.overlay = null; }
    if (plugin) plugin.closePairing().catch(function () {});
  }
  function openPairing() {
    if (!plugin) return;
    closePairing();
    var P = window.__relayPairUI;
    var overlay = tv.overlay = el('div', 'relay-pair');
    var card = el('div', 'relay-pair-card');
    var head = el('div', 'relay-pair-head');
    head.appendChild(el('div', 'relay-pair-kicker', 'Phone remote'));
    head.appendChild(el('h2', '', 'Use your phone as a remote'));
    card.appendChild(head);
    var body = el('div', 'relay-pair-body');
    var qrBox = el('div', 'relay-pair-qrbox', 'Starting…');
    var steps = el('div', 'relay-pair-steps');
    steps.appendChild(el('p', 'relay-pair-step', 'In the Relay TV phone app: Settings ▸ TV remote ▸ Pair with a TV, then scan this code — or enter:'));
    var addr = el('div', 'relay-pair-field'); addr.appendChild(el('span', '', 'TV address')); var addrValue = el('b', '', '…'); addr.appendChild(addrValue);
    var code = el('div', 'relay-pair-field'); code.appendChild(el('span', '', 'Code')); var codeValue = el('b', 'relay-pair-code', '…'); code.appendChild(codeValue);
    var status = el('p', 'relay-pair-status', 'The phone must be on the same Wi-Fi as this TV. It stays paired until you remove it here.');
    steps.appendChild(addr); steps.appendChild(code); steps.appendChild(status);
    body.appendChild(qrBox); body.appendChild(steps); card.appendChild(body);
    var actions = el('div', 'relay-pair-actions');
    var done = el('button', 'relay-pair-btn', 'Done'); done.type = 'button';
    done.addEventListener('click', closePairing);
    actions.appendChild(done); card.appendChild(actions); overlay.appendChild(card);
    document.body.appendChild(overlay);
    setTimeout(function () { if (window.__relayTv && tv.overlay) window.__relayTv.focus(done); }, 50);
    plugin.openPairing().then(function (s) {
      if (tv.overlay !== overlay) return;
      if (!s.address) { status.textContent = 'This TV is not connected to a local network.'; status.classList.add('relay-pair-error'); return; }
      var url = 'http://' + s.address + ':' + s.port + '/remote?code=' + s.code;
      qrBox.textContent = '';
      var svg = P && P.qrSvg ? P.qrSvg(url) : null;
      if (svg) qrBox.appendChild(svg); else qrBox.textContent = url;
      addrValue.textContent = s.address + ':' + s.port;
      codeValue.textContent = s.code.slice(0, 3) + ' ' + s.code.slice(3);
    }).catch(function (err) { status.textContent = err && err.message || 'The remote service could not start on this TV.'; status.classList.add('relay-pair-error'); });
  }
  function tvSettingsGroup(c, link, info) {
    var rows = [link('Pair a phone', 'smartphone', openPairing, 'Shows a code to scan with the Relay TV phone app')];
    tv.devices.forEach(function (d) {
      rows.push(link(d.name, 'smartphone', function () {
        c.confirm('Remove “' + d.name + '”?', 'This phone will no longer control the TV until it is paired again.', 'Remove', function () { plugin.forget({ id: d.id }).then(refreshDevices); }, true);
      }, 'Paired ' + new Date(d.pairedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) + ' · select to remove'));
    });
    if (!tv.devices.length) rows.push(info('No phones paired', 'Pair a phone to use it as a remote with a keyboard for search.'));
    return { title: 'Phone remote', footer: 'Paired phones on the same Wi-Fi can move around, select, play, change channels and type searches.', rows: rows };
  }
  function installTv() {
    plugin.addListener('command', function (e) { apply(e && e.cmd); }).then(function (h) { tv.listeners.push(h); });
    plugin.addListener('paired', function (e) {
      var c = tvRoot();
      refreshDevices();
      closePairing();
      if (c) c.flash((e && e.name ? e.name : 'Phone') + ' can now control this TV');
    }).then(function (h) { tv.listeners.push(h); });
    // Always listening once a phone is paired, so the remote works whenever the app is open.
    refreshDevices().then(function (list) { if (list.length) plugin.start().catch(function () {}); });
    setInterval(reportState, 1000);
    var tries = 0, timer = setInterval(function () {
      var c = tvRoot();
      if (c && !c.__relayDesktopFeatures) c = null;
      if (c && !c.__relayRemoteUI) {
        c.__relayRemoteUI = true;
        var settingsData = c.settingsData.bind(c);
        var icon = function (n) { return new URL('vendor/lucide/icons/' + n + '.svg', document.baseURI).href; };
        var link = function (label, name, run, hint, value) { return { label: label, hint: hint, value: value, icon: icon(name), isLink: true, click: run, hover: 'background:rgba(255,255,255,.04);', border: 'none', rowBg: 'transparent', showLabel: true, weight: 500 }; };
        var info = function (label, hint) { return { label: label, hint: hint, border: 'none', rowBg: 'transparent', showLabel: true, weight: 500, hover: '', click: function () {} }; };
        c.settingsData = function () {
          var data = settingsData();
          if (c.state.tab === 'general' && !c.state.ssub) {
            var g = tvSettingsGroup(c, link, info);
            g.rows.forEach(function (r, i) { r.border = i ? '1px solid rgba(255,255,255,.06)' : 'none'; });
            data = Object.assign({}, data, { groups: data.groups.concat([g]) });
          }
          return data;
        };
      }
      if ((c && c.__relayRemoteUI) || ++tries > 400) clearInterval(timer);
    }, 50);
  }

  // ---- phone side ----------------------------------------------------------------------------------
  var client = R.createClient({ post: R.defaultPost(), store: R.localStore() });
  var phone = { overlay: null, statusEl: null, nowEl: null, poll: null, numpad: false };
  function phoneName() { var ua = navigator.userAgent || ''; var m = /;\s*([^;)]+?)\s+Build\//.exec(ua); return m ? m[1] : 'Phone'; }
  function vibrate() { try { if (navigator.vibrate) navigator.vibrate(12); } catch (e) {} }
  function showError(msg) { if (phone.statusEl) { phone.statusEl.textContent = msg; phone.statusEl.classList.add('rr-error'); } }
  function send(cmd) {
    vibrate();
    return client.send(cmd).then(function () { if (phone.statusEl) { phone.statusEl.classList.remove('rr-error'); phone.statusEl.textContent = 'Connected to ' + (client.paired() || {}).tv; } })
      .catch(function (err) { showError(err.message); if (!client.paired()) renderPhone(); });
  }
  function dialog(config) { return window.__relayDropdown ? window.__relayDropdown.dialog(Object.assign({ style: 'sheet' }, config)) : null; }
  function manualPair(prefill) {
    dialog({
      title: 'Pair with a TV',
      message: 'On the TV: Settings ▸ General ▸ Phone remote ▸ Pair a phone. Enter the address and code it shows.',
      fields: [{ name: 'address', label: 'TV address', placeholder: '192.168.1.20:47820', value: prefill || '' }, { name: 'code', label: 'Code', placeholder: '6 digits' }],
      primary: { label: 'Pair', run: function (v) { return client.pair(v.address, String(v.code || '').replace(/\s/g, ''), phoneName()).then(renderPhone); } },
    });
  }
  function pairFlow() {
    var P = window.__relayPairUI;
    if (P && P.canScan && P.canScan() && P.scanQr) {
      P.scanQr().then(function (text) {
        if (text === null) return manualPair('');
        client.pair(text, '', phoneName()).then(renderPhone, function (err) { showError(err.message); manualPair(''); });
      }, function () {});
      return;
    }
    manualPair('');
  }
  function btn(label, cmd, cls, iconName) {
    var b = el('button', 'rr-btn' + (cls ? ' ' + cls : ''));
    b.type = 'button'; b.setAttribute('aria-label', label);
    if (iconName) { var i = el('span', 'rr-icon'); i.style.webkitMaskImage = i.style.maskImage = 'url(' + new URL('vendor/lucide/icons/' + iconName + '.svg', document.baseURI).href + ')'; b.appendChild(i); }
    else b.textContent = label;
    b.addEventListener('click', function (e) { e.stopPropagation(); if (typeof cmd === 'function') cmd(); else send({ type: 'key', key: cmd }); });
    return b;
  }
  function closePhone() {
    if (phone.poll) { clearInterval(phone.poll); phone.poll = null; }
    if (phone.overlay) { phone.overlay.remove(); phone.overlay = null; }
  }
  function renderPhone() {
    if (!phone.overlay) return;
    var o = phone.overlay;
    while (o.firstChild) o.removeChild(o.firstChild);
    var top = el('div', 'rr-top');
    top.appendChild(btn('Close', closePhone, 'rr-close', 'x'));
    var t = client.paired();
    top.appendChild(el('div', 'rr-title', t ? t.tv : 'TV remote'));
    if (t) top.appendChild(btn('Forget this TV', function () { client.forget(); renderPhone(); }, 'rr-close', 'unlink'));
    o.appendChild(top);
    if (!t) {
      var empty = el('div', 'rr-empty');
      empty.appendChild(el('p', '', 'Control Relay TV on your Android TV, Google TV or Fire TV from this phone.'));
      empty.appendChild(el('p', 'rr-muted', 'On the TV, open Settings ▸ General ▸ Phone remote ▸ Pair a phone.'));
      var pair = el('button', 'rr-primary', 'Pair with a TV'); pair.type = 'button'; pair.addEventListener('click', pairFlow);
      empty.appendChild(pair);
      phone.statusEl = el('p', 'rr-status', '');
      empty.appendChild(phone.statusEl);
      o.appendChild(empty);
      return;
    }
    phone.nowEl = el('div', 'rr-now', '');
    o.appendChild(phone.nowEl);
    var pad = el('div', 'rr-dpad');
    pad.appendChild(btn('Up', 'Up', 'rr-up', 'chevron-up'));
    pad.appendChild(btn('Left', 'Left', 'rr-left', 'chevron-left'));
    pad.appendChild(btn('OK', 'Enter', 'rr-ok'));
    pad.appendChild(btn('Right', 'Right', 'rr-right', 'chevron-right'));
    pad.appendChild(btn('Down', 'Down', 'rr-down', 'chevron-down'));
    o.appendChild(pad);
    var row1 = el('div', 'rr-row');
    [['Back', 'Back', 'undo-2'], ['Home', 'Home', 'house'], ['Menu', 'Menu', 'ellipsis']].forEach(function (x) { row1.appendChild(btn(x[0], x[1], 'rr-round', x[2])); });
    o.appendChild(row1);
    var row2 = el('div', 'rr-row');
    [['Rewind', 'Rewind', 'rewind'], ['Play or pause', 'PlayPause', 'play'], ['Fast forward', 'FastForward', 'fast-forward']].forEach(function (x) { row2.appendChild(btn(x[0], x[1], 'rr-round', x[2])); });
    o.appendChild(row2);
    var row3 = el('div', 'rr-row');
    row3.appendChild(btn('Channel down', 'ChannelDown', 'rr-pill', 'chevron-down'));
    row3.appendChild(btn('Number pad', function () { phone.numpad = !phone.numpad; renderPhone(); }, 'rr-pill rr-text', null));
    row3.lastChild.textContent = phone.numpad ? 'Hide numbers' : '123';
    row3.appendChild(btn('Channel up', 'ChannelUp', 'rr-pill', 'chevron-up'));
    o.appendChild(row3);
    if (phone.numpad) {
      var num = el('div', 'rr-numpad');
      ['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', ''].forEach(function (d) { if (!d) num.appendChild(el('span')); else num.appendChild(btn(d, 'Digit' + d, 'rr-digit')); });
      o.appendChild(num);
    }
    var search = el('form', 'rr-search');
    var input = el('input'); input.type = 'search'; input.placeholder = 'Type to search on the TV'; input.setAttribute('enterkeyhint', 'search');
    var debounce = null;
    input.addEventListener('input', function () { clearTimeout(debounce); debounce = setTimeout(function () { send({ type: 'text', text: input.value }); }, 350); });
    search.addEventListener('submit', function (e) { e.preventDefault(); clearTimeout(debounce); send({ type: 'text', text: input.value }); input.blur(); });
    search.appendChild(input);
    o.appendChild(search);
    phone.statusEl = el('p', 'rr-status', 'Connected to ' + t.tv);
    o.appendChild(phone.statusEl);
    pollState();
  }
  function pollState() {
    if (phone.poll) clearInterval(phone.poll);
    var tick = function () {
      client.state().then(function (s) {
        if (!phone.nowEl) return;
        phone.nowEl.textContent = s && s.title ? (s.live ? '● ' : '') + s.title + (s.sub ? ' · ' + s.sub : '') + (s.playing ? '' : ' (paused)') : 'Nothing playing';
      }, function (err) { showError(err.message); if (!client.paired()) renderPhone(); });
    };
    tick();
    phone.poll = setInterval(tick, 3000);
  }
  function openPhone() {
    closePhone();
    phone.overlay = el('div', 'relay-remote');
    phone.overlay.setAttribute('role', 'dialog'); phone.overlay.setAttribute('aria-label', 'TV remote');
    document.body.appendChild(phone.overlay);
    renderPhone();
  }
  function installPhone() {
    var tries = 0, timer = setInterval(function () {
      var c = design(function (l) { return typeof l.settingsGroups === 'function'; });
      if (c && !c.__relayRemoteUI) {
        c.__relayRemoteUI = true;
        var groups = c.settingsGroups.bind(c);
        var row = function (label, icon, x) { return Object.assign({ label: label, icon: new URL('vendor/lucide/icons/' + icon + '.svg', document.baseURI).href, iconBg: '#e5e5ea', iconFg: '#3a3a3c' }, x); };
        c.settingsGroups = function () {
          var out = groups();
          if (c.state.sub) return out;
          var t = client.paired();
          return out.slice(0, 1).concat([{ title: 'TV remote', footer: 'Control Relay TV on a TV on the same Wi-Fi: move, select, play, change channels and type searches.', rows: [
            row('Control your TV', 'tv', { value: t ? t.tv : 'Not paired', isLink: true, click: openPhone }),
          ] }], out.slice(1));
        };
      }
      if ((c && c.__relayRemoteUI) || ++tries > 400) clearInterval(timer);
    }, 50);
  }

  window.__relayRemoteUI = Object.freeze({ open: openPhone, close: closePhone, isOpen: function () { return !!phone.overlay; }, openPairing: openPairing, closePairing: closePairing, apply: apply, client: client, tvEnv: tvEnv, back: function () { if (tv.overlay) { closePairing(); return true; } if (phone.overlay) { closePhone(); return true; } return false; } });
  if (plugin) installTv();
  else if (!isTv) installPhone();
})();
