// Desktop shell helpers for the Electron wrapper. Runs before support.js.
(function () {
  var isMac = /Mac/.test(navigator.platform);
  var isElectron = /Electron/.test(navigator.userAgent);
  var TAG = '[relay-shell]';
  function warn(msg, err) { console.warn(TAG + ' ' + msg, err || ''); }

  // The design binds every shortcut to ⌘ (metaKey). On Windows/Linux, remap only
  // the combinations the design actually uses, so clipboard/undo/select-all and
  // AltGr characters keep working:
  //   Ctrl+<key>        -> ⌘<key>     (F , N M W 0 [ ] L T 1–6)
  //   Ctrl+Shift+<key>  -> ⌃⌘<key>    (F = Full Screen, S = Show/Hide Sidebar)
  //   Ctrl+Alt+I        -> ⌥⌘I        (Customize Home)
  var CMD_KEYS = /^[fnmw0lt123456,\[\]]$/;
  var CTRL_CMD_KEYS = /^[fs]$/;
  var ALT_CMD_KEYS = /^i$/;

  function remapTarget(e) {
    if (!e.ctrlKey || e.metaKey || e.key === 'Control' || e.getModifierState('AltGraph')) return null;
    var key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (e.altKey && !e.shiftKey && (ALT_CMD_KEYS.test(key) || e.code === 'KeyI')) return { key: key, code: e.code, ctrlKey: false, altKey: true };
    if (e.shiftKey && !e.altKey && CTRL_CMD_KEYS.test(key)) return { key: key, code: e.code, ctrlKey: true, altKey: false };
    if (!e.shiftKey && !e.altKey && CMD_KEYS.test(key)) return { key: key, code: e.code, ctrlKey: false, altKey: false };
    return null;
  }

  if (!isMac) {
    window.addEventListener('keydown', function (e) {
      if (e.__relayRemapped) return;
      var t = remapTarget(e);
      if (!t) return;
      var ev = new KeyboardEvent('keydown', {
        key: t.key, code: t.code, metaKey: true, ctrlKey: t.ctrlKey, altKey: t.altKey, shiftKey: false,
        bubbles: true, cancelable: true, repeat: e.repeat,
      });
      ev.__relayRemapped = true;
      e.stopImmediatePropagation();
      e.preventDefault();
      (e.target || document.body).dispatchEvent(ev);
    }, true);
  }

  // The TV build (shell/tv-shell.js) also shows the design's window as the whole screen.
  if (!isElectron && !window.__relayPinWindow) return;

  // ---- Electron (and TV): the design's window becomes the app window ----------------
  var shellWindow = window.relayShell && window.relayShell.window;

  function findDesignRoot() {
    return window.__relayDesign ? window.__relayDesign.findRoot(function (l) { return typeof l.state.full === 'boolean' && !!l.state.win; }) : null;
  }

  // Pin the design's window to the viewport: `full` renders it at 100vw×100vh without
  // the desktop scene; `minimized`/`mainClosed` would blank the app, so they stay off.
  var PINNED = { full: true, minimized: false, mainClosed: false };
  function pinned(patch) {
    if (!patch) return patch;
    var out = patch;
    for (var k in PINNED) if (k in patch && patch[k] !== PINNED[k]) { if (out === patch) out = Object.assign({}, patch); out[k] = PINNED[k]; }
    return out;
  }
  var pinnedRoot = null;
  function pinDesignWindow() {
    var c = findDesignRoot();
    if (!c || c === pinnedRoot) return !!c;
    pinnedRoot = c;
    var setState = c.setState.bind(c);
    c.setState = function (update, cb) {
      return setState(typeof update === 'function' ? function (s, p) { return pinned(update(s, p)); } : pinned(update), cb);
    };
    var render = c.renderVals.bind(c);
    c.renderVals = function () {
      var values = render();
      // The design's sheets (Add Playlist, Keyboard Shortcuts) live inside its main window, which the
      // pinned full-screen state keeps below the floating Settings window. In the windowed design the
      // main window comes forward instead; here the stylesheet drops Settings behind the modal sheet.
      document.body.classList.toggle('relay-sheet-open', !!c.state.sheet);
      // The pinned full-screen player pads its top bar for a frameless window; on macOS the real
      // traffic lights sit there, so keep the design's windowed padding that leaves them room.
      if (isMac && values.playerTopPad) values.playerTopPad = '14px 18px 14px 96px';
      if (shellWindow) {
        values.closeMain = function (e) { e.stopPropagation(); shellWindow.close().catch(function (err) { warn('close failed', err); }); };
        values.minimizeMain = function (e) { e.stopPropagation(); shellWindow.minimize().catch(function (err) { warn('minimize failed', err); }); };
      }
      return values;
    };
    // The design's own window commands now drive the real window.
    if (shellWindow) {
      c.toggleFull = function () { shellWindow.toggleFullScreen().catch(function (err) { warn('toggleFullScreen failed', err); }); };
      c.zoomWin = function () { shellWindow.zoom().catch(function (err) { warn('zoom failed', err); }); };
    }
    setState(PINNED);
    return true;
  }

  // ⌘W / ⌘M / ⌃⌘F are the design's window shortcuts; route them to the OS window. ⌘W still
  // closes the design's Settings window when that window has focus, exactly as designed.
  window.addEventListener('keydown', function (e) {
    if (!e.metaKey || e.altKey || !shellWindow) return;
    var key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    var action = null;
    if (e.ctrlKey && key === 'f') action = 'toggleFullScreen';
    else if (!e.ctrlKey && key === 'm') action = 'minimize';
    else if (!e.ctrlKey && key === 'w') {
      var c = findDesignRoot();
      if (c && c.state.settings && c.state.focus === 'settings') return; // design closes Settings
      action = 'close';
    }
    if (!action) return;
    e.stopImmediatePropagation();
    e.preventDefault();
    shellWindow[action]().catch(function (err) { warn(action + ' failed', err); });
  }, true);

  document.addEventListener('DOMContentLoaded', function () {
    document.body.classList.add('relay-electron');
    if (isMac) document.body.classList.add('relay-mac');
    var tries = 0;
    var timer = setInterval(function () {
      tries += 1;
      if (pinDesignWindow()) clearInterval(timer);
      else if (tries > 200) { clearInterval(timer); warn('design root not found; showing the design\'s desktop scene instead'); }
    }, 50);
  });
})();
