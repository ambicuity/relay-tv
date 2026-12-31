// TV setup from a phone or computer on the same Wi-Fi (shell/pair.js holds the bundle logic).
//  - On a TV (Android TV build): receive() shows a QR code, the TV's address and a one-time code while the
//    native RelayPair server listens; a received bundle is validated and applied, then the app reloads.
//  - On a phone or computer: sendDialog() asks for the address and code shown on the TV and sends this
//    device's playlist connection and synced settings (API keys, guide sources, favorites, Continue
//    Watching, Trakt sign-in).
(function () {
  'use strict';
  // Each profile has its own Trakt sign-in (shell/profiles.js).
  function traktSlot() { return window.__relayProfiles ? window.__relayProfiles.slot('trakt') : 'trakt'; }
  var P = window.RelayPair;
  var PENDING_PROGRESS = 'relay.progress.pending.v1';
  var LIBRARY_KEY = 'relay.library.v1';
  var SEND_TIMEOUT_MS = 20000;
  var C = window.Capacitor;
  var native = !!(C && C.isNativePlatform && C.isNativePlatform());
  var isTv = !!window.__relayPinWindow && native && C.getPlatform && C.getPlatform() === 'android';
  var pairPlugin = isTv && C.registerPlugin ? C.registerPlugin('RelayPair') : null;

  // ---- receiving (TV) ----------------------------------------------------------------------------------
  var overlay = null, session = null, listeners = [], countdown = null;
  function el(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; }
  function qrSvg(text) {
    if (typeof window.qrcode !== 'function') return null;
    var qr = window.qrcode(0, 'M');
    qr.addData(text); qr.make();
    var wrap = el('div', 'relay-pair-qr');
    wrap.innerHTML = qr.createSvgTag({ cellSize: 6, margin: 2, scalable: true });
    return wrap;
  }
  function closeReceive() {
    if (countdown) { clearInterval(countdown); countdown = null; }
    listeners.forEach(function (l) { try { l.remove(); } catch (e) { /* already removed */ } });
    listeners = [];
    if (pairPlugin && session) pairPlugin.stop().catch(function () {});
    session = null;
    if (overlay) { overlay.remove(); overlay = null; }
  }
  function receiverEnv() {
    return {
      connect: function (c) { return window.relayShell.provider.connect({ name: c.name, url: c.url, user: c.user, pass: c.pass, type: c.type }); },
      saveKey: function (name, value) { return window.__relayKeys ? window.__relayKeys.save(name, value) : Promise.reject(new Error('keys')); },
      addXmltv: function (url) {
        var X = window.__relayXmltvSources;
        if (!X) return Promise.reject(new Error('guides'));
        return X.add(url).catch(function (err) { if (!/already added/i.test(err && err.message)) throw err; });
      },
      saveTrakt: function (tokens) { return window.__relaySecrets.setJson(traktSlot(), tokens); },
      saveLibrary: function (library) { localStorage.setItem(LIBRARY_KEY, JSON.stringify(library)); },
      queueProgress: function (list) { localStorage.setItem(PENDING_PROGRESS, JSON.stringify(list)); },
    };
  }
  function receive() {
    if (!pairPlugin) return;
    closeReceive();
    overlay = el('div', 'relay-pair');
    var card = el('div', 'relay-pair-card');
    var head = el('div', 'relay-pair-head');
    head.appendChild(el('div', 'relay-pair-kicker', 'Set up from phone or computer'));
    head.appendChild(el('h2', '', 'Send your playlist to this TV'));
    card.appendChild(head);
    var body = el('div', 'relay-pair-body');
    var qrBox = el('div', 'relay-pair-qrbox', 'Starting…');
    body.appendChild(qrBox);
    var steps = el('div', 'relay-pair-steps');
    steps.appendChild(el('p', 'relay-pair-step', 'No Relay TV app on the phone? Scan with the phone’s camera and enter your playlist on the page that opens.'));
    steps.appendChild(el('p', 'relay-pair-step', 'In the Relay TV phone app: tap the playlist name at the top ▸ Send to TV… and scan this code. On a computer: Settings ▸ Playlists ▸ Send to TV, and enter:'));
    var addr = el('div', 'relay-pair-field'); addr.appendChild(el('span', '', 'TV address')); var addrValue = el('b', '', '…'); addr.appendChild(addrValue);
    var code = el('div', 'relay-pair-field'); code.appendChild(el('span', '', 'Code')); var codeValue = el('b', 'relay-pair-code', '…'); code.appendChild(codeValue);
    steps.appendChild(addr); steps.appendChild(code);
    var status = el('p', 'relay-pair-status', 'The phone or computer must be on the same Wi-Fi as this TV.');
    steps.appendChild(status);
    body.appendChild(steps);
    card.appendChild(body);
    var actions = el('div', 'relay-pair-actions');
    var cancel = el('button', 'relay-pair-btn', 'Cancel'); cancel.type = 'button';
    cancel.addEventListener('click', closeReceive);
    actions.appendChild(cancel);
    card.appendChild(actions);
    overlay.appendChild(card);
    document.body.appendChild(overlay);
    setTimeout(function () { if (window.__relayTv && overlay) window.__relayTv.focus(cancel); }, 50);

    function fail(message) { status.textContent = message; status.classList.add('relay-pair-error'); }
    Promise.all([
      pairPlugin.addListener('received', function (e) { onReceived(e && e.bundle, status, cancel); }),
      pairPlugin.addListener('stopped', function (e) {
        session = null;
        fail(e && e.reason === 'attempts' ? 'Too many wrong codes. Open this screen again for a new code.' : 'This code has expired. Open this screen again for a new code.');
      }),
    ]).then(function (handles) { listeners = handles; return pairPlugin.start(); }).then(function (s) {
      if (!overlay) { pairPlugin.stop().catch(function () {}); return; }
      session = s;
      var url = 'http://' + s.address + ':' + s.port + '/?code=' + s.code;
      qrBox.textContent = '';
      var svg = qrSvg(url);
      if (svg) qrBox.appendChild(svg); else qrBox.textContent = url;
      addrValue.textContent = s.address + ':' + s.port;
      codeValue.textContent = s.code.slice(0, 3) + ' ' + s.code.slice(3);
      countdown = setInterval(function () {
        var left = Math.max(0, Math.round((s.expiresAt - Date.now()) / 60000));
        if (session) status.textContent = 'Waiting for your phone or computer… The code works for ' + (left <= 1 ? 'about a minute' : left + ' more minutes') + '.';
        if (Date.now() > s.expiresAt && session) { session = null; pairPlugin.stop().catch(function () {}); fail('This code has expired. Open this screen again for a new code.'); }
      }, 5000);
    }).catch(function (err) { fail(err && err.message || 'The setup service could not start on this TV.'); });
  }
  function onReceived(json, status, cancel) {
    session = null; // the native server stops after one transfer
    var bundle;
    try { bundle = P.validateBundle(JSON.parse(json)); } catch (err) { status.textContent = err.message; status.classList.add('relay-pair-error'); return; }
    status.classList.remove('relay-pair-error');
    status.textContent = 'Received from ' + bundle.from + '. Importing “' + bundle.connection.name + '”… this can take a minute for a large playlist.';
    cancel.disabled = true;
    P.applyBundle(bundle, receiverEnv()).then(function (summary) {
      status.textContent = summary + ' Opening your library…';
      if (window.__relayOnboarding) window.__relayOnboarding.complete('pair');
      setTimeout(function () { location.reload(); }, 1800);
    }, function (err) {
      cancel.disabled = false;
      status.textContent = (err && err.message || 'The playlist could not be imported.') + ' Check the details on your phone and send again from a new code.';
      status.classList.add('relay-pair-error');
    });
  }

  // ---- sending (phone / computer) -------------------------------------------------------------------
  function snapshot() {
    var K = window.__relayKeys, X = window.__relayXmltvSources, S = window.__relaySecrets, Pr = window.__relayProgress;
    var keys = (P.KEY_NAMES).map(function (name) { return { name: name, value: K ? K.get(name) : '', source: K ? K.source(name) : '' }; });
    var trakt = S ? S.getJson(traktSlot()).catch(function () { return null; }) : Promise.resolve(null);
    return trakt.then(function (tokens) {
      var library = null;
      try { library = localStorage.getItem(LIBRARY_KEY); } catch (e) { library = null; }
      return {
        from: window.relayShell && window.relayShell.kind === 'electron' ? (/Mac/.test(navigator.platform) ? 'Relay TV for Mac' : 'Relay TV for Windows') : 'Relay TV for ' + (C && C.getPlatform ? (C.getPlatform() === 'ios' ? 'iPhone' : 'Android') : 'phone'),
        keys: keys, xmltv: X ? X.list() : [], library: library,
        progress: Pr && Pr.exportAll ? Pr.exportAll() : [], trakt: tokens,
      };
    });
  }
  function postJson(target, payload) {
    var shell = window.relayShell;
    // Computer: the main process adds the playlist login (the page never holds it) and sends.
    if (shell && shell.pair) return shell.pair.send(target.host, target.port, payload.code, payload.bundle);
    var url = 'http://' + target.host + ':' + target.port + '/pair';
    var http = C && C.Plugins && C.Plugins.CapacitorHttp;
    var request = http
      ? http.request({ method: 'POST', url: url, headers: { 'Content-Type': 'application/json' }, data: payload, connectTimeout: SEND_TIMEOUT_MS, readTimeout: SEND_TIMEOUT_MS })
        .then(function (r) { return { status: r.status, data: typeof r.data === 'string' ? JSON.parse(r.data || '{}') : r.data }; })
      : fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }).then(function (r) { return r.json().then(function (d) { return { status: r.status, data: d }; }); });
    return request;
  }
  function send(values) {
    var target = P.parseTvAddress(values.address);
    var code = String(values.code || target.code || '').replace(/\s+/g, '');
    if (!P.validCode(code)) return Promise.reject(new Error('Enter the 6-digit code shown on the TV.'));
    return snapshot().then(function (snap) {
      var runtime = window.relayShell && window.relayShell.provider;
      var connection = runtime && runtime.exportConnection ? runtime.exportConnection() : Promise.resolve(null);
      return connection.then(function (conn) {
        snap.connection = conn; // null on the computer: main adds it
        return postJson(target, { code: code, bundle: P.buildBundle(snap) });
      });
    }).then(function (r) {
      if (!r || r.status !== 200 || !r.data || !r.data.ok) throw new Error(r && r.data && r.data.error || 'The TV did not accept the setup. Check the address and code on the TV.');
      return true;
    }, function (err) {
      throw new Error(/timeout|connect|refused|unreachable|network|failed to fetch/i.test(err && err.message || '') ? 'The TV could not be reached. Make sure both devices are on the same Wi-Fi and the setup screen is open on the TV.' : err && err.message || 'Sending failed.');
    });
  }
  // ---- QR scanner (phone app): reads the code on the TV with the camera -------------------------------
  var SCAN_EVERY_MS = 150, SCAN_WIDTH = 640;
  function canScan() { return !isTv && native && typeof window.jsQR === 'function' && !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia); }
  /** Resolves the TV address text from a Relay TV QR code, or null for "type the code instead". */
  function scanQr() {
    return new Promise(function (resolve, reject) {
      var box = el('div', 'relay-scan');
      var video = el('video', 'relay-scan-video'); video.setAttribute('playsinline', ''); video.muted = true;
      var frame = el('div', 'relay-scan-frame');
      var hint = el('div', 'relay-scan-hint', 'Point the camera at the QR code on the TV.');
      var bar = el('div', 'relay-scan-actions');
      var manual = el('button', 'relay-scan-btn', 'Type the code instead'); manual.type = 'button';
      var cancel = el('button', 'relay-scan-btn', 'Cancel'); cancel.type = 'button';
      bar.appendChild(manual); bar.appendChild(cancel);
      box.appendChild(video); box.appendChild(frame); box.appendChild(hint); box.appendChild(bar);
      document.body.appendChild(box);
      var stream = null, timer = null, done = false;
      var canvas = document.createElement('canvas'), ctx = canvas.getContext('2d', { willReadFrequently: true });
      function finish(fn, value) {
        if (done) return; done = true;
        clearTimeout(timer);
        if (stream) stream.getTracks().forEach(function (t) { t.stop(); });
        box.remove();
        fn(value);
      }
      manual.addEventListener('click', function () { finish(resolve, null); });
      cancel.addEventListener('click', function () { finish(reject, Object.assign(new Error('cancelled'), { cancelled: true })); });
      scanClose = function () { finish(reject, Object.assign(new Error('cancelled'), { cancelled: true })); };
      function tick() {
        if (done) return;
        if (video.readyState >= 2 && video.videoWidth) {
          var scale = Math.min(1, SCAN_WIDTH / video.videoWidth);
          canvas.width = Math.round(video.videoWidth * scale); canvas.height = Math.round(video.videoHeight * scale);
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          var found = window.jsQR(ctx.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height, { inversionAttempts: 'dontInvert' });
          if (found && found.data) {
            try {
              var target = P.parseTvAddress(found.data);
              if (target.code) return finish(resolve, found.data);
            } catch (e) { /* not a Relay TV code */ }
            hint.textContent = 'That QR code is not from Relay TV. Scan the code on the TV’s setup screen.';
          }
        }
        timer = setTimeout(tick, SCAN_EVERY_MS);
      }
      navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 } }, audio: false }).then(function (s) {
        if (done) { s.getTracks().forEach(function (t) { t.stop(); }); return; }
        stream = s; video.srcObject = s;
        return video.play().then(tick);
      }).catch(function (err) {
        finish(reject, new Error(err && err.name === 'NotAllowedError' ? 'Camera access is off for Relay TV. Allow it in Android Settings ▸ Apps ▸ Relay TV ▸ Permissions, or type the code instead.' : 'The camera could not start. Type the code instead.'));
      });
    });
  }
  var scanClose = null;
  function scanThenSend() {
    var D = window.__relayDropdown;
    scanQr().then(function (text) {
      if (text === null) return manualDialog('');
      var d = D.dialog({ style: 'sheet', title: 'Sending to TV', message: 'Copying your playlist and settings to the TV…' });
      send({ address: text, code: '' }).then(function () {
        d.update({ message: 'Sent. The TV is importing your playlist now.' });
        setTimeout(function () { if (d && d.close) d.close(); }, 2500);
      }, function (err) { d.update({ message: '', error: err && err.message || 'Sending failed.' }); });
    }, function (err) {
      if (err && err.cancelled) return;
      manualDialog(err && err.message || '');
    });
  }
  function sendDialog() {
    if (canScan()) return scanThenSend();
    manualDialog('');
  }
  function manualDialog(error) {
    var D = window.__relayDropdown;
    if (!D) return;
    var style = window.relayShell && window.relayShell.kind === 'electron' ? 'menu' : 'sheet';
    var d = D.dialog({
      style: style, title: 'Send to TV',
      message: 'On the TV open Relay TV ▸ Add Playlist ▸ Set up from phone or computer (or Settings ▸ Playlists there). Then enter the address and code it shows. Your playlist, API keys, guide sources, favorites, Continue Watching and Trakt sign-in are copied to the TV over your Wi-Fi. VPN credentials stay on this device and are never copied.',
      fields: [{ name: 'address', label: 'TV address', placeholder: '192.168.1.20:41235' }, { name: 'code', label: 'Code', placeholder: '123 456' }],
      primary: { label: 'Send', run: function (values, update) {
        return send(values).then(function () { update({ status: 'Sent. The TV is importing your playlist now.', busy: false }); setTimeout(function () { if (d && d.close) d.close(); }, 2500); return true; });
      } },
    });
    if (error && d && d.update) d.update({ error: error });
  }

  window.__relayPairUI = Object.freeze({
    canReceive: function () { return !!pairPlugin; },
    receive: receive,
    isOpen: function () { return !!overlay; },
    close: closeReceive,
    canSend: function () { return !isTv && !!(window.relayShell && (window.relayShell.pair || (window.relayShell.provider && window.relayShell.provider.exportConnection))); },
    sendDialog: sendDialog,
    send: send,
    canScan: canScan,
    scanQr: scanQr, // shell/remote-ui.js reuses the camera scanner to pair a phone remote
    qrSvg: qrSvg,
    // Android Back while scanning closes the camera.
    back: function () { if (scanClose && document.querySelector('.relay-scan')) { scanClose(); return true; } return false; },
  });
})();
