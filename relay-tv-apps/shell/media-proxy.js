// iOS: when the player should use the app's loopback media relay (RelayMediaProxy.swift).
//  - live MPEG-TS always: mpegts.js reads it with fetch(), and providers send no CORS headers;
//  - movies and episodes only after the direct stream failed (single-connection accounts refuse iOS's
//    second request). Direct stays first because AirPlay hands the address to the TV, which cannot
//    reach a loopback one. The host is remembered, so the next title starts through the relay at once.
(function () {
  'use strict';
  var C = window.Capacitor;
  var ios = !!(C && C.isNativePlatform && C.isNativePlatform() && C.getPlatform && C.getPlatform() === 'ios');
  // AVFoundation has no demuxer for these containers, whatever the codecs inside.
  var UNSUPPORTED = /\.(mkv|avi|wmv|flv|webm|mpe?g|rmvb|vob|divx)(?=[?#]|$)/i;
  if (!ios || !C.isPluginAvailable || !C.isPluginAvailable('RelayMediaProxy')) return;
  var plugin = C.registerPlugin('RelayMediaProxy'), base = '', refusing = Object.create(null);

  function start(restart) {
    return plugin.base({ restart: !!restart }).then(function (r) { base = r && r.base || ''; })
      .catch(function (err) { base = ''; console.warn('[relay-proxy] ' + (err && err.message || 'unavailable')); });
  }
  function hostOf(url) { try { return new URL(url).host; } catch (e) { return ''; } }
  function via(url, name) { return base && /^https?:/i.test(url) ? base + name + '?u=' + encodeURIComponent(url) : null; }
  function vod(url) { var ext = (/\.([a-z0-9]{1,8})(?=[?#]|$)/i.exec(url) || [])[1] || 'mp4'; return via(url, 'vod.' + ext.toLowerCase()); }

  window.__relayMediaProxy = Object.freeze({
    live: function (url) { return via(url, 'live.ts') || url; },
    /** The address to start a movie with: direct unless this provider refused a direct one before. */
    first: function (url) { return refusing[hostOf(url)] && vod(url) || url; },
    /** After a direct movie failed: the relayed address, or null when trying again cannot help. */
    retry: function (url, tried) {
      if (UNSUPPORTED.test(url) || tried !== url) return null;
      return vod(url);
    },
    /** The relayed movie plays, so this provider refuses direct streams: start there next time. A failure
        alone may be a network blip, and starting relayed gives up AirPlay. */
    worked: function (url) { refusing[hostOf(url)] = true; },
    unsupported: function (url) { return UNSUPPORTED.test(url); },
  });
  start(false);
  // iOS can reclaim the listening socket while the app is suspended.
  if (C.isPluginAvailable('App')) C.registerPlugin('App').addListener('appStateChange', function (s) { if (s && s.isActive) start(true); });
})();
