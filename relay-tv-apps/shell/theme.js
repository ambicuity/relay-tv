// Give the imported design's inline neutral palette semantic theme tokens.
// Tokens stay in the DOM across React renders, so changing theme never rewrites
// artwork, video pixels or the user's accent and never needs a page reload.
(function () {
  'use strict';
  var media = window.matchMedia('(prefers-color-scheme: dark)');
  var preference = 'Dark';
  var cinematic = '[data-screen-label="Home"], [data-screen-label="Detail"], [data-screen-label="Player"], [data-relay-media-surface]';
  var properties = ['color', 'background-color', 'background-image', 'border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color', 'box-shadow', 'text-shadow'];
  var tokenPattern = /#[\da-f]{3,8}\b|rgba?\([^)]*\)/gi;
  var mountedRoot = null;

  function resolveTheme() {
    var theme = preference === 'System' ? (media.matches ? 'dark' : 'light') : preference.toLowerCase();
    document.documentElement.dataset.relayTheme = theme;
    document.documentElement.style.colorScheme = theme;
  }
  function readPreference(root) {
    var value = root.state.prefs.theme;
    preference = ['System', 'Light', 'Dark'].indexOf(value) >= 0 ? value : 'Dark';
    resolveTheme();
  }
  media.addEventListener('change', resolveTheme);

  function parse(token) {
    var v;
    if (token[0] === '#') {
      var hex = token.slice(1);
      if (hex.length === 3) hex = hex.replace(/./g, function (c) { return c + c; });
      if (hex.length !== 6) return null;
      return [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16), 1];
    }
    v = token.slice(token.indexOf('(') + 1, -1).split(',').map(Number);
    if (v.length < 3 || v.some(function (n) { return !Number.isFinite(n); })) return null;
    return [v[0], v[1], v[2], v.length === 4 ? v[3] : 1];
  }
  function neutral(v) { return v && Math.max(v[0], v[1], v[2]) - Math.min(v[0], v[1], v[2]) <= 18; }
  // Each generated token has a dark fallback and a light-only value. This also
  // allows cinematic regions to opt out by inheriting the original palette.
  var rules = new Map();
  var writtenRuleCount = -1;
  var palette = document.createElement('style');
  palette.dataset.relayThemePalette = 'true';
  document.head.appendChild(palette);
  function colorToken(token, property) {
    var v = parse(token);
    if (!neutral(v) || v[3] === 0) return token;
    var n = (v[0] + v[1] + v[2]) / 3, alpha = v[3], light;
    if (property === 'color') {
      light = alpha < 1 ? 'rgba(28,28,34,' + Math.max(alpha, 0.65) + ')' : n > 215 ? '#202027' : n > 150 ? '#4e4e59' : '#64646f';
    } else if (property.indexOf('shadow') >= 0) light = 'rgba(28,28,34,' + Math.min(alpha, 0.16) + ')';
    else if (property.indexOf('border') === 0) light = 'rgba(28,28,34,' + Math.min(alpha, 0.18) + ')';
    else if (n >= 200 && alpha < 1) light = 'rgba(28,28,34,' + Math.min(alpha, 0.16) + ')';
    else if (n < 100 && n > 5) light = alpha < 1 ? 'rgba(255,255,255,' + Math.max(alpha, 0.85) + ')' : n < 30 ? '#f8f8fa' : n < 48 ? '#ffffff' : '#eeeef2';
    else return token;
    var key = property.replace(/-/g, '') + '-' + v.join('-').replace(/\./g, '_');
    var name = '--relay-tone-' + key;
    rules.set(name, light);
    return 'var(' + name + ', ' + token + ')';
  }
  function adapt(el) {
    // The source <x-dc> is a template, not UI. Serializing its style declaration
    // would discard unresolved {{ bindings }} before the design compiler runs.
    if (!(el instanceof HTMLElement) || !mountedRoot || !mountedRoot.contains(el) || el.closest('x-dc, template') || (el.getAttribute('style') || '').indexOf('{{') >= 0 || el.closest(cinematic)) return;
    var background = el.style.backgroundImage;
    // Colorful generated cover gradients remain cinematic just like real artwork.
    if (background && /gradient\(/.test(background)) {
      var colors = background.match(tokenPattern) || [];
      if (colors.some(function (token) { return !neutral(parse(token)); })) {
        el.dataset.relayMediaSurface = 'true';
        return;
      }
    }
    var bg = parse(el.style.backgroundColor);
    var onAccent = bg && !neutral(bg) && bg[3] >= 0.5;
    var masked = !!(el.style.maskImage || el.style.webkitMaskImage);
    properties.forEach(function (property) {
      if (property === 'color' && onAccent) return;
      var value = el.style.getPropertyValue(property);
      if (!value || value.indexOf('var(') >= 0 || /url\(/.test(value)) return;
      // A masked background paints an icon, so it needs foreground contrast.
      var tone = property === 'background-color' && masked ? 'color' : property;
      var mapped = value.replace(tokenPattern, function (token) { return colorToken(token, tone); });
      if (mapped !== value) el.style.setProperty(property, mapped, el.style.getPropertyPriority(property));
    });
  }
  function adaptTree(node) {
    if (!(node instanceof HTMLElement) || !mountedRoot || !mountedRoot.contains(node)) return;
    adapt(node);
    if (!node.closest(cinematic)) node.querySelectorAll('[style]').forEach(adapt);
  }
  var pending = new Set(), scheduled = false;
  var observer = new MutationObserver(function (records) {
    records.forEach(function (record) {
      if (record.type === 'attributes') pending.add(record.target);
      else record.addedNodes.forEach(function (node) { pending.add(node); });
    });
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(flush);
  });
  function watch() { if (mountedRoot) observer.observe(mountedRoot, { subtree: true, childList: true, attributes: true, attributeFilter: ['style'] }); }
  function flush() {
    scheduled = false;
    // Disconnect while writing tokens: our own updates cannot trigger a loop.
    observer.disconnect();
    pending.forEach(adaptTree);
    pending.clear();
    if (rules.size !== writtenRuleCount) {
      palette.textContent = 'html[data-relay-theme="light"] {' + Array.from(rules, function (entry) { return entry[0] + ':' + entry[1] + ';'; }).join('') + '}';
      writtenRuleCount = rules.size;
    }
    watch();
  }
  function start() {
    var attempts = 0;
    var timer = setInterval(function () {
      var root = window.__relayDesign && window.__relayDesign.findRoot(function (logic) { return logic.state.prefs && typeof logic.state.full === 'boolean'; });
      if (!root) { if (++attempts > 200) clearInterval(timer); return; }
      clearInterval(timer);
      mountedRoot = document.getElementById('dc-root');
      readPreference(root);
      pending.add(mountedRoot);
      flush();
      if (root.__relayThemeWrapped) return;
      root.__relayThemeWrapped = true;
      var render = root.renderVals.bind(root);
      root.renderVals = function () { try { readPreference(root); return render(); } catch (err) { try { return render(); } catch (e) { throw e; } } };
    }, 50);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
