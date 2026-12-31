// Provider channel logos for the design's channel badges (desktop and mobile). A logo replaces the
// badge's initials only after the image has actually loaded, so a broken or slow logo URL keeps the
// initials instead of leaving a blank badge. Logos load on first use, a few at a time, and the design
// re-renders once newly loaded logos can be shown.
//
// Logo packs mix white logos (made for dark screens) with dark ones, so each logo's brightness is
// measured once and the badge gets a dark chip for light logos and a light chip otherwise. Logo hosts
// send no CORS headers, so the pixels are read from a same-origin copy: app://relay/logo on desktop,
// the native HTTP plugin on phones (as a blob: URL — a data: URL's ";" would split the design's style
// string). Elsewhere the remote logo shows on a light chip.
(function () {
  'use strict';
  var MAX_LOADS = 8;
  var RERENDER_MS = 150;
  var SAMPLE_PX = 24;
  var LIGHT_LOGO = 0.72; // mean luminance of the visible pixels above which a logo needs a dark chip
  var CHIP = { light: '#f4f4f6', dark: '#2c2c2e' };
  var logos = Object.create(null); // url -> { state: 'loading' | 'ok' | 'failed', src, tone }
  var queue = [], loading = 0, timer = null;

  function httpUrl(icon) { var u = window.__relayArtUrl ? window.__relayArtUrl(icon) : String(icon || '').trim(); return /^https?:\/\//i.test(u) ? u : ''; }
  // Quotes, parentheses, spaces and backslashes percent-escaped (logo paths contain spaces), so the
  // URL is loadable as-is and safe inside url("…").
  function escape(url) { return url.replace(/[()'"\s\\]/g, function (ch) { return '%' + ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'); }); }
  function css(src) { return 'url("' + escape(src) + '")'; }
  function root() {
    return window.__relayDesign && window.__relayDesign.findRoot(function (l) { return !!(l.state && (l.state.win || typeof l.state.tab === 'string')); });
  }
  function rerender() {
    if (timer) return;
    timer = setTimeout(function () { timer = null; var r = root(); if (r) r.setState({}); }, RERENDER_MS);
  }

  // A URL for the logo whose pixels the page may read (falls back to the remote URL).
  function readableSource(url) {
    var shell = window.relayShell;
    if (shell && shell.kind === 'electron') return Promise.resolve('app://relay/logo?u=' + encodeURIComponent(url));
    var C = window.Capacitor, http = C && C.isNativePlatform && C.isNativePlatform() && C.Plugins && C.Plugins.CapacitorHttp;
    if (!http) return Promise.resolve(escape(url));
    return http.request({ method: 'GET', url: url, responseType: 'blob' }).then(function (r) {
      var headers = r.headers || {}, type = String(headers['Content-Type'] || headers['content-type'] || '').split(';')[0].trim();
      if (r.status !== 200 || !/^image\//i.test(type) || typeof r.data !== 'string' || !r.data) throw new Error('logo unavailable');
      var bin = atob(r.data), bytes = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return URL.createObjectURL(new Blob([bytes], { type: type }));
    });
  }
  // A small RGBA copy of the logo, or null when its pixels are not readable (remote logo in a plain browser).
  function sample(img) {
    try {
      var canvas = document.createElement('canvas');
      canvas.width = canvas.height = SAMPLE_PX;
      var ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, SAMPLE_PX, SAMPLE_PX);
      return ctx.getImageData(0, 0, SAMPLE_PX, SAMPLE_PX).data;
    } catch (e) { return null; }
  }
  // 'dark' when the logo is mostly light on transparency (needs a dark chip), else 'light'.
  function toneOf(px) {
    if (!px) return 'light';
    var visible = 0, opaque = 0, lum = 0;
    for (var i = 0; i < px.length; i += 4) {
      var a = px[i + 3] / 255;
      if (a > 0.9) opaque += 1;
      if (a < 0.15) continue;
      visible += a;
      lum += a * (0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]) / 255;
    }
    // A logo with its own solid background looks the same on any chip.
    if (!visible || opaque / (px.length / 4) > 0.95) return 'light';
    return lum / visible > LIGHT_LOGO ? 'dark' : 'light';
  }
  function settle(url, entry) {
    loading -= 1;
    logos[url] = entry;
    if (entry.state === 'ok') rerender();
    pump();
  }
  function load(url) {
    loading += 1;
    readableSource(url).then(function (src) {
      var img = new Image();
      img.decoding = 'async';
      img.onload = function () {
        if (!(img.naturalWidth > 0)) return settle(url, { state: 'failed' });
        var px = sample(img), F = window.RelayIosFormat; // the iPhone front end colours whole tiles (shell/ios-data.js)
        settle(url, { state: 'ok', src: src, tone: toneOf(px), tint: F && px ? F.tint(px) : '' });
      };
      img.onerror = function () { settle(url, { state: 'failed' }); };
      img.src = src;
    }).catch(function () { settle(url, { state: 'failed' }); });
  }
  function pump() { while (loading < MAX_LOADS && queue.length) load(queue.shift()); }
  function ready(icon) {
    var url = httpUrl(icon);
    if (!url) return null;
    var entry = logos[url];
    if (entry && entry.state === 'ok') return entry;
    if (!entry) { logos[url] = { state: 'loading' }; queue.push(url); pump(); }
    return null;
  }
  // background-image value of a loaded logo, or ''.
  function art(icon) { var e = ready(icon); return e ? css(e.src) : ''; }
  // Chip colour that keeps a loaded logo visible ('' until it has loaded).
  function chip(icon) { var e = ready(icon); return e ? CHIP[e.tone] : ''; }
  function tint(icon) { var e = ready(icon); return e ? e.tint || CHIP[e.tone] : ''; }
  // Extra declarations for a badge: the logo, fitted on its chip. Everything is in the one
  // `background` shorthand: separate background-* rules are reset when React updates the shorthand.
  function style(icon) {
    var e = ready(icon);
    return e ? 'background:' + CHIP[e.tone] + ' ' + css(e.src) + ' center/contain no-repeat content-box;padding:3px;box-sizing:border-box;color:transparent;' : '';
  }
  // Adds live logoArt/logoChip/logoStyle getters to a channel-shaped object (evaluated on every render).
  function attach(target, icon) {
    Object.defineProperty(target, 'logoArt', { enumerable: true, configurable: true, get: function () { return art(icon); } });
    Object.defineProperty(target, 'logoChip', { enumerable: true, configurable: true, get: function () { return chip(icon); } });
    Object.defineProperty(target, 'logoTint', { enumerable: true, configurable: true, get: function () { return tint(icon); } });
    Object.defineProperty(target, 'logoStyle', { enumerable: true, configurable: true, get: function () { return style(icon); } });
    return target;
  }
  window.__relayLogos = Object.freeze({ art: art, chip: chip, tint: tint, style: style, attach: attach });
})();
