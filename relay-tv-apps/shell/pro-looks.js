// The themes and app icons of Relay Pro, for the iPhone and the Mac App Store app. Only the first of each is
// free. scripts/build-pro-icons.mjs draws the icon files from this list; the picker draws its previews from it.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(); else root.RelayProLooks = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  // `link` and `night` are the same colour for text on white and on black; `ink` is text on the colour.
  var THEMES = [
    { id: 'Orange', color: '#ff9f0a', link: '#a65f00', night: '#ffb340', ink: '#1a1200' }, { id: 'Blue', color: '#0a84ff', link: '#0062cc', night: '#5eb0ff', ink: '#00101f' },
    { id: 'Purple', color: '#bf5af2', link: '#8a2bc0', night: '#d490ff', ink: '#1a0026' }, { id: 'Pink', color: '#ff375f', link: '#c4143c', night: '#ff7d97', ink: '#240008' },
    { id: 'Red', color: '#ff453a', link: '#c3261d', night: '#ff857d', ink: '#240300' }, { id: 'Yellow', color: '#ffd60a', link: '#7a6200', night: '#ffe04d', ink: '#201a00' },
    { id: 'Green', color: '#30d158', link: '#157a34', night: '#5fe082', ink: '#00210b' }, { id: 'Graphite', color: '#8e8e93', link: '#5c5c61', night: '#b5b5ba', ink: '#101012' },
  ].map(Object.freeze);
  // `back` is the background from corner to corner, `play` the triangle, `line` the screen's outline.
  var ICONS = [
    { id: 'Standard', back: ['#2d3038', '#101114'], play: ['#ffb340', '#ff9f0a'], line: '#ffffff' }, { id: 'Blue', back: ['#2f9bff', '#0a3fa8'], play: ['#ffffff', '#dcebff'], line: '#ffffff' },
    { id: 'Purple', back: ['#a45cf0', '#3f1a86'], play: ['#ffffff', '#efe0ff'], line: '#ffffff' }, { id: 'Pink', back: ['#ff6b8e', '#b0154a'], play: ['#ffffff', '#ffe1e9'], line: '#ffffff' },
    { id: 'Sunset', back: ['#ffb340', '#d13c1f'], play: ['#ffffff', '#fff0dc'], line: '#ffffff' }, { id: 'Green', back: ['#3ddc6b', '#0b6b3a'], play: ['#ffffff', '#dcffe8'], line: '#ffffff' },
    { id: 'Light', back: ['#ffffff', '#dfe1e8'], play: ['#ffb340', '#ff8a00'], line: '#2d3038' }, { id: 'Night', back: ['#16171b', '#000000'], play: ['#8e8e93', '#6c6c71'], line: '#ffffff' },
  ].map(Object.freeze);

  function by(list, id) { return list.filter(function (x) { return x.id === id; })[0] || list[0]; }
  function channels(hex) { return [1, 3, 5].map(function (i) { return parseInt(hex.slice(i, i + 2), 16); }); }
  /** `share` of the first colour laid over the second. */
  function mix(hex, over, share) { var a = channels(hex), b = channels(over); return '#' + a.map(function (v, i) { return Math.round(v * share + b[i] * (1 - share)).toString(16).padStart(2, '0'); }).join(''); }
  /** The iPhone's style variables for a theme (shell/ios-ui.css has the orange ones, chosen by hand). */
  function variables(theme, isDark) {
    if (theme.id === THEMES[0].id) return {};
    var on = isDark ? '#000000' : '#ffffff', tint = function (light, dark) { return mix(theme.color, on, isDark ? dark : light); };
    var all = { '--ix-accent': theme.color, '--ix-accent-rgb': channels(theme.color).join(','), '--ix-link': isDark ? theme.night : theme.link, '--ix-ink': theme.ink, '--ix-now': tint(.17, .2), '--ix-now-past': tint(.42, .35), '--ix-rest': tint(.17, .29), '--ix-lifted': tint(.05, .37) };
    if (isDark) all['--ix-chip'] = tint(0, .42);
    return all;
  }
  /** The icon as SVG. `inset` leaves the margin and round corners that Mac icons have; iOS cuts its own. */
  function iconSvg(icon, inset) {
    var key = 'ri' + icon.id + (inset ? 'm' : ''), box = inset ? 'x="100" y="100" width="824" height="824" rx="185"' : 'width="1024" height="1024"', stops = function (c) { return '<stop offset="0" stop-color="' + c[0] + '"/><stop offset="1" stop-color="' + c[1] + '"/>'; };
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><defs><linearGradient id="' + key + 'b" x1="0" y1="0" x2="1" y2="1">' + stops(icon.back) + '</linearGradient><linearGradient id="' + key + 'p" x1="0" y1="0" x2="1" y2="1">' + stops(icon.play) + '</linearGradient></defs>' +
      '<rect ' + box + ' fill="url(#' + key + 'b)"/><g transform="translate(512 530) scale(' + (inset ? .9 : 1.08) + ') translate(-512 -530)"><rect x="212" y="300" width="600" height="400" rx="56" fill="' + icon.line + '" fill-opacity=".1" stroke="' + icon.line + '" stroke-opacity=".45" stroke-width="16"/>' +
      '<path d="M452 400 L452 600 L632 500 Z" fill="url(#' + key + 'p)" stroke="url(#' + key + 'p)" stroke-width="22" stroke-linejoin="round"/><rect x="392" y="740" width="240" height="26" rx="13" fill="' + icon.line + '" fill-opacity=".45"/></g></svg>';
  }
  return Object.freeze({
    THEMES: Object.freeze(THEMES), ICONS: Object.freeze(ICONS), mix: mix, variables: variables, iconSvg: iconSvg,
    theme: function (id) { return by(THEMES, id); }, icon: function (id) { return by(ICONS, id); }, isFree: function (list, id) { return by(list, id) === list[0]; },
  });
});
