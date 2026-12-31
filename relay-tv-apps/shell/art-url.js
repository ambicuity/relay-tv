// Pictures from a server without a name, such as http://192.168.1.10 (a Plex, Jellyfin or Emby server at
// home, many IPTV panels). Android's WebView refuses those inside the app, whatever its settings say, so
// they come through the app's loopback server (LiveProxy.java), whose address only exists on Android.
(function () {
  'use strict';
  var BARE_ADDRESS = /^http:\/\/(\d{1,3}(\.\d{1,3}){3}|\[[0-9a-f:.]+\])(?=[:/?#]|$)/i, LOOPBACK = /^http:\/\/(127\.|\[::1\])/i;
  /** The address a picture can be shown from; also accepts no address at all. */
  window.__relayArtUrl = function (url) {
    var u = String(url || '').trim(), base = window.__relayLiveProxyBase;
    return base && BARE_ADDRESS.test(u) && !LOOPBACK.test(u) ? base + '?u=' + encodeURIComponent(u) : u;
  };
})();
