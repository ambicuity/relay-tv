// Text shown on the iPhone screens: channel names with their quality badge, clock times, fact lines.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RelayIosFormat = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  var QUALITY = /[\s|\-]*[[(]?\b(UHD|FHD|HD|SD|4K|8K)\b[\])]?\s*$/i;

  /** "SONY TEN 3 FHD" -> { name: "SONY TEN 3", quality: "FHD" }. */
  function channelLabel(raw) {
    var text = String(raw || '').trim(), m = QUALITY.exec(text);
    var name = m ? text.slice(0, m.index).trim() : text;
    return name && m ? { name: name, quality: m[1].toUpperCase() } : { name: text, quality: '' };
  }
  var PREFIX = /^\s*(?:[|[(]\s*(?:4K|UHD|HD|[A-Z]{2,3}|MULTI|VOD|SERIES)(?:[-\s](?:[A-Z]{2,3}|SUBS?|DUB))?\s*[|\])]|(?:(?:4K|UHD)-)?(?:[A-Z]{2,3}|MULTI|4K|UHD)\s+[-–:]\s|(?:[A-Z]{2,3}|MULTI|4K|UHD)\s?\|\s|MULTI\s)\s*/;
  var TAGS = /[\s|\-[(]+(?:4K|UHD|FHD|HDR(?:10\+?)?|HEVC|1080p|2160p|720p|MULTI)[\])]?\s*$/i;
  /** "EN - Dune (2021) 4K" -> "Dune (2021)": without the language prefix and quality tags of the provider. */
  function cleanTitle(raw) {
    var text = String(raw || '').trim(), out = text.replace(PREFIX, ''), before = '';
    while (before !== out) { before = out; out = out.replace(TAGS, ''); }
    return out.trim() || text;
  }
  /** The same for every version (language, quality) of one title. */
  function titleKey(raw) { return cleanTitle(raw).toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, ' ').trim(); }
  /** Minutes since midnight -> "9:00AM". */
  function clock(minutes) {
    var h = Math.floor(minutes / 60) % 24, m = minutes % 60;
    return (h % 12 || 12) + ':' + (m < 10 ? '0' : '') + m + (h >= 12 ? 'PM' : 'AM');
  }
  function facts(parts) { return parts.filter(Boolean).join('  ·  '); }

  var CONTRAST = 0.13; // spread of brightness a logo needs to stay readable on its own average colour
  function luminance(r, g, b) { return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255; }
  /** Tile colour for a square RGBA sample of a logo: its average colour, a solid image's edge colour, or ''. */
  function tint(px) {
    var count = px.length / 4, side = Math.round(Math.sqrt(count)), opaque = 0, i;
    for (i = 0; i < count; i++) if (px[i * 4 + 3] > 229) opaque += 1;
    var solid = opaque / count > 0.95, sum = [0, 0, 0], weight = 0, light = 0, light2 = 0;
    for (i = 0; i < count; i++) {
      var x = i % side, y = Math.floor(i / side), a = px[i * 4 + 3] / 255;
      if (a < 0.15 || solid && x > 0 && y > 0 && x < side - 1 && y < side - 1) continue;
      var r = px[i * 4], g = px[i * 4 + 1], b = px[i * 4 + 2], l = luminance(r, g, b);
      sum = [sum[0] + a * r, sum[1] + a * g, sum[2] + a * b];
      weight += a; light += a * l; light2 += a * l * l;
    }
    if (!weight) return '';
    var spread = Math.sqrt(Math.max(0, light2 / weight - Math.pow(light / weight, 2)));
    return solid || spread >= CONTRAST ? 'rgb(' + sum.map(function (v) { return Math.round(v / weight); }).join(',') + ')' : '';
  }

  return Object.freeze({ tint: tint, channelLabel: channelLabel, cleanTitle: cleanTitle, titleKey: titleKey, clock: clock, facts: facts });
});
