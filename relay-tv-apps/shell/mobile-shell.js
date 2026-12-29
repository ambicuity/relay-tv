// Mobile shell helpers for the Capacitor wrapper. Runs before support.js.
// - hides the OS system bars so the design's own status bar / home indicator are the only ones
// - maps the Android hardware/gesture Back action onto the design's navigation
(function () {
  var TAG = '[relay-shell]';
  function native() { var C = window.Capacitor; return C && typeof C.isNativePlatform === 'function' && C.isNativePlatform() ? C : null; }
  function warn(msg, err) { console.warn(TAG + ' ' + msg, err || ''); }

  var rootMissingReported = false;
  function findDesignRoot() {
    return window.__relayDesign ? window.__relayDesign.findRoot(function (l) { return typeof l.state.tab === 'string'; }) : null;
  }

  // Returns true when the Back action was consumed by the design's UI.
  function handleBack() {
    try {
      if (window.__relayProfilesUI && window.__relayProfilesUI.isOpen()) return window.__relayProfilesUI.back(); // false on Who's watching: the app closes
      if (window.__relayOnboarding && window.__relayOnboarding.back()) return true;
      // An open player panel closes first; a locked player only peeks its unlock button.
      if (window.__relayPlayerUI && window.__relayPlayerUI.back()) return true;
      if (window.__relayPairUI && window.__relayPairUI.back()) return true; // QR scanner open
      if (window.__relayRemoteUI && window.__relayRemoteUI.back()) return true; // TV remote open
      // Shell menus, sheets and dialogs (season picker, settings dialogs) close before the screen behind them.
      if (window.__relayDropdown && window.__relayDropdown.isOpen()) { window.__relayDropdown.close(); return true; }
      var c = findDesignRoot();
      if (!c) {
        if (!rootMissingReported) { rootMissingReported = true; warn('design root not found; Back falls through to the OS'); }
        return false;
      }
      var s = c.state;
      if (s.alert) { c.setState({ alert: null }); return true; }
      if (s.pin) { c.setState({ pin: null }); return true; }
      if (s.srcOpen) { c.setState({ srcOpen: false }); return true; }
      if (s.menu) { c.setState({ menu: null }); return true; }
      if (s.add) { c.setState({ add: null }); return true; }
      if (s.player && s.land) { c.setState({ land: false }); return true; }
      if (s.player) { c.setState({ player: null, land: false }); return true; }
      if (s.detail) { c.setState({ detail: null }); return true; }
      if (s.settings) {
        if (s.sub && typeof c.popSub === 'function') c.popSub(); else c.setState({ settings: false, sub: null, subStack: [] });
        return true;
      }
      if (s.cust) { c.setState({ cust: false }); return true; }
      if (s.screen) { c.setState({ screen: null }); return true; }
      if (s.q) { c.setState({ q: '' }); return true; }
      if (s.cat != null) { c.setState({ cat: null }); return true; }
      if (s.tab !== 'home') {
        if (typeof c.setTab === 'function') c.setTab('home'); else c.setState({ tab: 'home' });
        return true;
      }
      return false;
    } catch (err) {
      warn('Back handler failed; Back falls through to the OS', err);
      return false;
    }
  }
  window.__relayHandleBack = handleBack;

  // Light icons over dark screens (hero, detail, player), dark icons elsewhere: the design's `sbFg`.
  function followDesignStatusStyle(bars, followVisibility) {
    var current = '', hidden = false;
    setInterval(function () {
      var c = findDesignRoot(); if (!c || typeof c.renderVals !== 'function' || c.__relayStatusWrapped) return;
      c.__relayStatusWrapped = true;
      var render = c.renderVals.bind(c);
      c.renderVals = function () {
        var values = render();
        var style = String(values.sbFg || '').toLowerCase() === '#fff' ? 'DARK' : 'LIGHT';
        if (style !== current) { current = style; Promise.resolve().then(function () { return bars.setStyle({ style: style, bar: 'StatusBar' }); }).catch(function () {}); }
        // The design fades its status row out in the full-screen player: the real one follows.
        var hide = Number(values.chromeOp) === 0;
        if (followVisibility && hide !== hidden) { hidden = hide; Promise.resolve().then(function () { return hide ? bars.hide({}) : bars.show({}); }).catch(function (err) { warn('SystemBars visibility failed', err); }); }
        return values;
      };
      c.setState({});
    }, 250);
  }
  function init() {
    var C = native();
    if (!C) return;
    var P = C.Plugins || {};
    if (P.App) {
      P.App.addListener('backButton', function () { if (!handleBack()) P.App.exitApp(); });
    } else {
      warn('App plugin missing: the Back button will use the WebView default');
    }
    var android = C.getPlatform && C.getPlatform() === 'android';
    if (android) document.documentElement.classList.add('relay-android');
    if (P.SystemBars && android) {
      // Android: the real status bar (time, battery, signal) sits in the design's status-bar space;
      // the design's drawn iPhone bar/island/home indicator are hidden (mobile-shell.css). The
      // navigation bar stays hidden; the icon colour follows the design's own light/dark choice.
      Promise.resolve().then(function () { return P.SystemBars.hide({ bar: 'NavigationBar' }); }).catch(function (err) { warn('SystemBars.hide failed', err); });
      Promise.resolve().then(function () { return P.SystemBars.show({ bar: 'StatusBar' }); }).catch(function (err) { warn('SystemBars.show failed', err); });
      followDesignStatusStyle(P.SystemBars);
    } else if (P.SystemBars) {
      // iOS: the real status bar and home indicator replace the design's drawn ones, whose clock,
      // signal and battery never change (mobile-shell.css hides them).
      document.documentElement.classList.add('relay-ios');
      Promise.resolve().then(function () { return P.SystemBars.show({}); }).catch(function (err) { warn('SystemBars.show failed', err); });
      followDesignStatusStyle(P.SystemBars, true);
    } else if (P.StatusBar) {
      Promise.resolve().then(function () { return P.StatusBar.setOverlaysWebView({ overlay: true }); }).catch(function (err) { warn('StatusBar.setOverlaysWebView failed', err); });
      Promise.resolve().then(function () { return P.StatusBar.hide(); }).catch(function (err) { warn('StatusBar.hide failed', err); });
    } else {
      warn('no system-bar plugin available; the OS status bar stays visible');
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
