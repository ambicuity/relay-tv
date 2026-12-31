// Desktop: makes the design's Add Playlist sheet do a real import. When the sheet reaches its
// "Importing" step the credentials are sent to the provider layer; the sheet's progress is held
// just under 100% until the provider answers, a failure closes the sheet with the design's own
// alert, and a success reloads the app so the design starts with the imported catalog.
(function () {
  var TAG = '[relay-import]';
  var POLL_MS = 100;
  var HOLD_AT = 95;
  var shell = window.relayShell;
  window.__relayCanFinishImport = function (c, form) { return c === root && !!form && !!c.state.add && c.state.add.f === form.f && fields === form.f && !cancelled && !!outcome && outcome.ok; };
  if (!shell || !shell.provider) return;

  var root = null, watching = null, pending = null, outcome = null, sawDone = false, fields = null, cancelled = false;
  // "Playlist File": the design draws a text field ("Choose…"); focusing it opens a real file picker.
  var MAX_FILE_BYTES = 40 * 1024 * 1024;
  var picked = null; // { form, name, text } of the file chosen for the open sheet
  function pickPlaylistFile(c) {
    var input = document.createElement('input');
    input.type = 'file'; input.accept = '.m3u,.m3u8,audio/x-mpegurl,application/vnd.apple.mpegurl,text/plain';
    input.onchange = function () {
      var file = input.files && input.files[0], add = c.state.add;
      if (!file || !add) return;
      if (file.size > MAX_FILE_BYTES) { c.confirm('Playlist too large', 'That file is larger than 40 MB and cannot be imported.', 'OK', function () {}); return; }
      var reader = new FileReader();
      reader.onload = function () {
        var cur = c.state.add; if (!cur) return;
        var f = Object.assign({}, cur.f, { url: file.name, name: cur.f.name || file.name.replace(/\.(m3u8?|txt)$/i, '') });
        picked = { f: f, name: file.name, text: String(reader.result || '') };
        c.setState({ add: Object.assign({}, cur, { f: f }) });
      };
      reader.onerror = function () { c.confirm('Couldn’t read the file', 'Choose the playlist file again.', 'OK', function () {}); };
      reader.readAsText(file);
    };
    input.click();
  }
  if (typeof document !== 'undefined') document.addEventListener('focusin', function (e) {
    var c = design(), t = e.target;
    if (!c || !c.state.add || c.state.add.type !== 'file' || !t || t.tagName !== 'INPUT' || t.placeholder !== 'Choose…') return;
    t.blur();
    pickPlaylistFile(c);
  }, true);
  function design() {
    if (root) return root;
    root = window.__relayDesign && window.__relayDesign.findRoot(function (l) { return typeof l.openAdd === 'function' && (Array.isArray(l.state.playlists) || typeof l.state.tab === 'string'); });
    if (root && typeof root.addData === 'function') {
      var original = root.addData;
      root.addData = function () {
        var values = original.call(this), form = this.state.add, next = values.addNext;
        if (form && form.step === 3 && next) values.addNext = function () {
          if (!cancelled && outcome && outcome.ok && fields === form.f && root.state.add && root.state.add.f === form.f) next();
        };
        return values;
      };
    }
    return root;
  }

  // Every successful import joins the saved-playlists registry (shell/playlists.js),
  // so the multi-playlist switch has the full list even before switching lands.
  // The registry is auxiliary: it must never fail an import.
  function recordPlaylist(form, type, summary) {
    if (type === 'file') return; // a file cannot be re-imported from the registry
    try {
      var R = window.__relayPlaylists;
      if (!R || typeof R.add !== 'function') return;
      var playlist = (summary && summary.playlist) || {};
      R.add({
        name: form.name || playlist.name, host: playlist.host || form.url,
        kind: playlist.kind && window.__relayPlaylistTypes.isServer(playlist.kind) ? playlist.kind : type === 'm3u' ? 'm3u' : 'xtream', user: form.user,
      });
    } catch (err) { console.warn(TAG + ' playlist registry not updated', err && err.message); }
  }
  function startImport(c, add) {
    clearInterval(c.imp);
    var f = add.f || {};
    var request = { name: f.name, url: f.url, user: f.user, pass: f.pass, type: add.type };
    if (add.type === 'plex') request = { name: f.name, type: 'plex', pin: f.pin, server: f.server };
    if (add.type === 'file') {
      if (!picked || picked.f.url !== f.url) { fail(c, 'Choose the playlist file first: click the File field and pick an .m3u or .m3u8 file.'); return; }
      request = { name: f.name, type: 'file', fileName: picked.name, content: picked.text };
    }
    sawDone = false;
    fields = add.f;
    cancelled = false;
    outcome = null;
    pending = Promise.resolve(shell.provider.connect(request))
      .then(function (summary) { outcome = { ok: true, summary: summary }; window.__relayImportSummary = summary.line; recordPlaylist(f, add.type, summary); console.info(TAG + ' imported ' + summary.line); })
      .catch(function (err) { outcome = { ok: false, message: err && err.message ? err.message.replace(/^Error invoking remote method '[^']+': Error: /, '') : 'Unknown error' }; });
  }
  function fail(c, message) {
    if (typeof c.closeSheet === 'function') c.closeSheet(); else c.setState({ add: null });
    c.confirm('Couldn’t add playlist', message, 'OK', function () {});
    pending = null; outcome = null;
  }
  function reloadWith(summary) {
    if (window.__relayLibrary && window.__relayLibrary.saveProvider) window.__relayLibrary.saveProvider(summary);
    console.info(TAG + ' reloading with the imported catalog');
    location.reload();
  }
  function tick() {
    var c = design(); if (!c) return;
    var add = c.state.add;
    // Each result belongs to its own form. A cancelled operation must settle before a new one starts.
    if (pending && !sawDone && (!add || add.f !== fields)) {
      if (!cancelled && !outcome && typeof shell.provider.cancel === 'function') {
        Promise.resolve(shell.provider.cancel()).catch(function (err) { console.warn(TAG + ' cancellation failed', err); });
      }
      cancelled = true;
    }
    if (cancelled) {
      if (add && add.step === 3 && add.prog >= HOLD_AT) c.setState({ add: Object.assign({}, add, { prog: HOLD_AT - 1 }) });
      if (outcome) {
        var completed = outcome;
        pending = null; outcome = null; cancelled = false; fields = null;
        // If the account committed before cancellation arrived, the UI must load that account too.
        if (completed.ok) reloadWith(completed.summary);
      }
      return;
    }
    if (add && add.step === 3 && !pending && !outcome) startImport(c, add);
    if (add && add.step === 3 && pending && !outcome && add.prog >= HOLD_AT) c.setState({ add: Object.assign({}, add, { prog: HOLD_AT - 1 }) });
    if (add && add.step === 3 && outcome && !outcome.ok) { var m = outcome.message; pending = null; outcome = null; fail(c, m); return; }
    if (add && add.step === 3 && outcome && outcome.ok) {
      if (add.prog < 100) c.setState({ add: Object.assign({}, add, { prog: 100 }) });
      sawDone = true; // the sheet shows "Playlist Added", even if its demo timer already stopped
    }
    if (!add && outcome && outcome.ok && sawDone) {
      var imported = outcome.summary;
      pending = null; outcome = null;
      var ob = window.__relayOnboarding;
      // The native provider stores one active account. Keep later imports in the saved library too.
      if ((!ob || !ob.isActive()) && window.__relayLibrary) window.__relayLibrary.adoptFromDesign(c);
      var reload = function () { reloadWith(imported); };
      if (ob && ob.isActive()) { var t = setInterval(function () { if (!ob.isActive()) { clearInterval(t); reload(); } }, 150); } else reload();
    }
    if (!add && outcome && !outcome.ok) { pending = null; outcome = null; }
  }
  if (!watching) watching = setInterval(tick, POLL_MS);
})();
