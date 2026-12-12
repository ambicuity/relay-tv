// App lifecycle for the VPN (shell/vpn.js): connect the saved setup when Relay opens, drop it
// when Relay goes to the background — the UHF-style automation. Runs before shell/boot.js, so on
// desktop the tunnel attempt starts before the provider catalog loads (both are async; a slow
// tunnel does not block the library — the first launch-time refresh may still use the direct
// route). On phones the same events fire from the WebView; the native Capacitor App listeners
// arrive with the mobile tunnel plugin. Everything here no-ops without a VPN setup or bridge.
(function () {
  'use strict';
  function vpn() { return window.__relayVpn || null; }
  var started = false;
  function start() {
    if (started) return; started = true;
    var V = vpn();
    if (!V) return;
    try {
      if (document && document.addEventListener) {
        document.addEventListener('visibilitychange', function () {
          var cur = vpn();
          if (!cur) return;
          if (document.hidden) cur.handleBackground();
          else cur.handleForeground();
        });
      }
      // Phones: the Capacitor App plugin reports real foreground/background transitions, which the
      // WebView visibility events do not always mirror (and vice versa — both end up idempotent).
      try {
        var cap = window.Capacitor, App = cap && cap.Plugins && cap.Plugins.App;
        if (App && App.addListener) App.addListener('appStateChange', function (s) {
          var cur = vpn();
          if (!cur) return;
          if (s && s.isActive) cur.handleForeground();
          else cur.handleBackground();
        });
      } catch (e2) {}
      window.addEventListener('pagehide', function () { var cur = vpn(); if (cur) cur.handleBackground(); });
      V.handleForeground();
    } catch (e) {}
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
