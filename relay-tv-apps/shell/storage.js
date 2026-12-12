// Settings ▸ General ▸ Clean up storage, backed by the shell's real sizes (Electron only for now).
(function () {
  var LABELS = { cache: 'Temporary files', guide: 'TV Guide data', metadata: 'Series details' };
  var shell = window.relayShell;
  if (!shell || !shell.storage) return;
  var api = { sizes: { cache: '—', guide: '—', metadata: '—' }, ready: null, clear: clear };
  var xmltvBytes = 0, guideBase = null; // custom XMLTV listings live in this window's IndexedDB (shell/xmltv-sources.js)
  function label(bytes) {
    if (bytes < 1024) return bytes + ' B';
    var mb = bytes / 1048576;
    return bytes < 1048576 ? Math.round(bytes / 1024) + ' KB' : mb < 1024 ? (mb < 10 ? mb.toFixed(1) : String(Math.round(mb))) + ' MB' : (mb / 1024).toFixed(1) + ' GB';
  }
  function showGuide() { if (guideBase !== null) api.sizes.guide = label(guideBase + xmltvBytes); }
  function apply(sizes) {
    Object.keys(LABELS).forEach(function (k) { api.sizes[k] = sizes && sizes[k] ? sizes[k].label : '—'; });
    guideBase = sizes && sizes.guide && typeof sizes.guide.bytes === 'number' ? sizes.guide.bytes : null;
    showGuide();
  }
  function xmltv() { return window.__relayXmltvSources; }
  function measureXmltv() {
    return xmltv() ? xmltv().cacheBytes().then(function (n) { xmltvBytes = n || 0; showGuide(); }, function () {}) : Promise.resolve();
  }
  // xmltv-sources.js loads after this file: follow its listings once it is there.
  var tries = 0;
  (function watchXmltv() {
    if (xmltv()) { xmltv().onChange(measureXmltv); measureXmltv(); return; }
    if (++tries < 40 && typeof setTimeout === 'function') setTimeout(watchXmltv, 250);
  })();
  function notify(c, message) { if (typeof c.flash === 'function') c.flash(message); else if (typeof c.toastMsg === 'function') c.toastMsg(message); }
  function clear(c, kind) {
    return new Promise(function (resolve) {
      c.confirm('Remove ' + LABELS[kind] + '?', 'This frees ' + api.sizes[kind] + ' on this Mac. Your playlist and account stay connected.', 'Remove', function () {
        Promise.resolve(kind === 'guide' && xmltv() ? xmltv().clearCache() : null).then(function () { if (kind === 'guide') xmltvBytes = 0; return shell.storage.clear(kind); }).then(function (sizes) {
          apply(sizes);
          // Guide objects are also held by the renderer; reload to discard them
          // and let the visible guide request fresh listings from the provider.
          if (kind === 'guide') { location.reload(); return; }
          notify(c, LABELS[kind] + ' removed');
          if (typeof c.forceUpdate === 'function') c.forceUpdate();
        }).catch(function (err) { c.confirm('Couldn’t clean up', err && err.message || 'Please try again.', 'OK', function () {}); }).then(resolve);
      });
    });
  }
  api.ready = measureXmltv().then(function () { return shell.storage.sizes(); }).then(apply).catch(function (err) { console.warn('[relay-storage] sizes unavailable', err && err.message); });
  window.__relayStorage = api;
})();
