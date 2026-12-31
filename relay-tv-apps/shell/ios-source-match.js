// Finds the same film or series in the saved playlists ("Other sources" on the iPhone). Providers bury the name:
// "IN| THE ODYSSEY - 2026 [MULTI-AUDIO]". Pure text rules; the panel is shell/ios-sources.js.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RelayIosSourceMatch = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  var MAX_SAME = 60, MAX_SIMILAR = 12, SIMILAR_FROM = 8; // shorter names ("It") are part of too many others
  var LANGUAGES = [['English', '🇬🇧', 'EN ENG UK US USA'], ['French', '🇫🇷', 'FR FRA VF'], ['German', '🇩🇪', 'DE GER DEU'], ['Spanish', '🇪🇸', 'ES ESP SPA'], ['Latin American Spanish', '🇲🇽', 'LAT MX'], ['Italian', '🇮🇹', 'IT ITA'], ['Portuguese', '🇵🇹', 'PT POR'], ['Brazilian Portuguese', '🇧🇷', 'BR'],
    ['Arabic', '🇸🇦', 'AR ARA'], ['Turkish', '🇹🇷', 'TR TUR'], ['Russian', '🇷🇺', 'RU RUS'], ['Hindi', '🇮🇳', 'IN HI HIN IND'], ['Polish', '🇵🇱', 'PL POL'], ['Dutch', '🇳🇱', 'NL'], ['Bulgarian', '🇧🇬', 'BG BUL'], ['Romanian', '🇷🇴', 'RO'], ['Greek', '🇬🇷', 'GR'], ['Albanian', '🇦🇱', 'AL ALB'], ['Swedish', '🇸🇪', 'SE SWE'], ['Danish', '🇩🇰', 'DK DAN'],
    ['Norwegian', '🇳🇴', 'NO NOR'], ['Finnish', '🇫🇮', 'FI FIN'], ['Hungarian', '🇭🇺', 'HU'], ['Czech', '🇨🇿', 'CZ'], ['Ukrainian', '🇺🇦', 'UA UKR'], ['Persian', '🇮🇷', 'IR FA'], ['Hebrew', '🇮🇱', 'IL HEB'], ['Korean', '🇰🇷', 'KR KOR'], ['Japanese', '🇯🇵', 'JP JPN'], ['Chinese', '🇨🇳', 'CN CHN']];
  var WORDS = { ENGLISH: 'EN', FRENCH: 'FR', FRANCE: 'FR', GERMAN: 'DE', DEUTSCH: 'DE', GERMANY: 'DE', SPANISH: 'ES', SPAIN: 'ES', LATINO: 'LAT', ITALIAN: 'IT', ITALY: 'IT', PORTUGUESE: 'PT', PORTUGAL: 'PT', BRAZIL: 'BR', ARABIC: 'AR', TURKISH: 'TR', TURKEY: 'TR', RUSSIAN: 'RU', HINDI: 'HI', INDIA: 'IN', INDIAN: 'IN', POLSKI: 'PL', POLISH: 'PL', DUTCH: 'NL', NEDERLANDS: 'NL', BULGARIAN: 'BG', ROMANIAN: 'RO', GREEK: 'GR', ALBANIAN: 'AL', SWEDISH: 'SE', DANISH: 'DK', NORWEGIAN: 'NO', FINNISH: 'FI', HUNGARIAN: 'HU', CZECH: 'CZ', PERSIAN: 'IR', HEBREW: 'IL', KOREAN: 'KR', JAPANESE: 'JP', CHINESE: 'CN' };
  var BY_CODE = LANGUAGES.reduce(function (all, l) { l[2].split(' ').forEach(function (code) { all[code] = Object.freeze({ name: l[0], flag: l[1] }); }); return all; }, Object.create(null));

  var BOXED = /^\s*[[|(]?\s*(4K|UHD|FHD|HD|VOD|SERIES|MULTI|[A-Z]{2,3})(?:[-\s](?:[A-Z]{2,5}|4K))?\s*[\]|)]\s*/, DASHED = /^\s*(?:(?:4K|UHD)-)?([A-Z0-9]{2,5})(?:\s+[-–]\s+|:\s*|-(?=\S))/, SUBBED = /^\s*(?:SUB|DUB)\s+([A-Z]{2,3})\s+(?=\S)/;
  var NOISE = /\b(?:multi(?:[\s-]*(?:subs?|audio|lang(?:uage)?s?))?|dubbed|subbed|vostfr|hevc|hdr(?:10)?|x26[45]|[48]k|uhd|fhd|2160p|1080p|720p|web-?dl|blu-?ray)\b\+?/gi;
  var GENERIC = /^(?:4K|UHD|FHD|HD|VOD|SERIES|MULTI|NF|AMZN?|DSNP|HMAX|HBO|HULU|ATVP)$/, ENDING = /\s+(?:\([A-Z]{2,3}\)|HD|SD|CAM)\s*$/, DOTTED = /^\S+\.(?:19|20)\d{2}(?:\.\S*)?$/;
  var YEAR = /[\s\-–(]+((?:19|20)\d{2})(?:\s*[-–]\s*(?:(?:19|20)\d{2})?)?[\s)\-–]*$/;

  function plain(text) { return text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim(); }
  function isCode(code) { return !!BY_CODE[code] || GENERIC.test(code); }
  function without(text, pattern, isPrefix) { var m = pattern.exec(text), rest = m && text.slice(m[0].length); return m && isPrefix(m[1], rest) ? rest : text; }
  function unprefixed(raw) {
    var text = raw, before = '';
    while (before !== text) {
      before = text; text = without(text, BOXED, function (code, rest) { return isCode(code) || /\p{L}/u.test(rest); }); // "[REC] 2" is a name
      text = without(text.replace(SUBBED, ''), DASHED, isCode);
    }
    return text;
  }
  /** What a provider's name stands for: { key: the bare name, whole: with what may be a prefix, year: 0 when not given }. */
  function identify(raw, thisYear) {
    var full = String(raw || ''), bare = read(unprefixed(full), thisYear), whole = read(full, thisYear);
    return { key: bare.key || whole.key || plain(full), whole: whole.key || plain(full), year: bare.year || whole.year };
  }
  function read(name, thisYear) {
    var spaced = DOTTED.test(name) ? name.replace(/\./g, ' ') : name;
    var text = spaced.replace(/\[[^\]]*\]/g, function (tag, at) { return at || /\p{L}/u.test(spaced.slice(tag.length)) ? ' ' : tag; }).replace(/\|/g, ' ').replace(NOISE, ' ').trim().replace(ENDING, '').replace(ENDING, ''), m = YEAR.exec(text), year = 0;
    if (m && Number(m[1]) <= thisYear + 1 && plain(text.slice(0, m.index))) { year = Number(m[1]); text = text.slice(0, m.index); }
    return { key: plain(text), year: year };
  }
  function languageOf(text) {
    var code = /(?:^|[[|(\-\s])([A-Z]{2,3})(?=\s*[\]|)]|\s*-|:)/g, start = String(text || '').slice(0, 16), sub = SUBBED.exec(text || ''), m;
    if (sub && BY_CODE[sub[1]]) return BY_CODE[sub[1]];
    while ((m = code.exec(start))) if (BY_CODE[m[1]]) return BY_CODE[m[1]];
    return null;
  }
  /** { name, flag }, or null when neither the title nor its category tells. */
  function language(title, category) {
    var found = languageOf(title) || languageOf(category); if (found) return found;
    var word = String(category || '').toUpperCase().split(/[^A-Z]+/).filter(function (w) { return Object.prototype.hasOwnProperty.call(WORDS, w); })[0];
    return word ? BY_CODE[WORDS[word]] : null;
  }
  function quality(title, category) {
    var read = function (t) { return /\b(?:4K|UHD|2160p)\b/i.test(t) ? '4K' : /\b(?:FHD|1080p)\b/i.test(t) ? 'FHD' : /\b(?:HD|720p)\b/i.test(t) ? 'HD' : ''; };
    return read(String(title || '')) || read(String(category || ''));
  }

  function isSameName(a, b) { return a.key === b.key || a.whole === b.key || a.key === b.whole; }
  /** Manage content lists film categories without their language ("EN | Action" as "Action"). */
  function isHidden(hidden, category) { return hidden.indexOf(category) >= 0 || hidden.indexOf(category.replace(/^[A-Z]{2,3}\s*\|\s*/, '')) >= 0; }
  /** The provider's own name of a title: the app shows it without the year. '' when unknown. */
  function nameIn(catalog, kind, sid) { var hit = ((kind === 'series' ? catalog.series : catalog.movies) || []).filter(function (x) { return String(x.id) === String(sid); })[0]; return hit ? hit.name : ''; }
  function isSameTime(a, b) { return !a || !b || Math.abs(a - b) <= 1; }
  /**
   * item: { title, kind: 'movie' | 'series', library, sid, year? }; libraries: [{ id, catalog }].
   * options.allow(libraryId, category) leaves out what may not be shown. Returns { same, similar }.
   */
  function find(item, libraries, options) {
    var thisYear = options.thisYear || new Date().getFullYear(), me = identify(item.title, thisYear), year = me.year || Number(item.year) || 0, same = [], similar = [];
    var word = me.key.split(' ').sort(function (a, b) { return b.length - a.length; })[0], phrase = ' ' + me.key + ' ', isSeries = item.kind === 'series';
    libraries.forEach(function (lib) {
      var names = Object.create(null); ((isSeries ? lib.catalog.seriesCategories : lib.catalog.vodCategories) || []).forEach(function (c) { names[c.id] = c.name; });
      ((isSeries ? lib.catalog.series : lib.catalog.movies) || []).forEach(function (x) {
        var isCurrent = lib.id === item.library && String(x.id) === String(item.sid);
        if (!isCurrent && x.name.normalize('NFKC').toLowerCase().indexOf(word) < 0) return;
        var it = identify(x.name, thisYear), isSame = isCurrent || isSameName(it, me) && isSameTime(year, it.year || Number(x.year) || 0);
        if (!isSame && (isSameName(it, me) || me.key.length < SIMILAR_FROM || (' ' + it.key + ' ').indexOf(phrase) < 0 || !isSameTime(year, it.year || Number(x.year) || 0))) return;
        var category = names[x.cat] || ''; if (!isCurrent && !options.allow(lib.id, category)) return;
        (isSame ? same : similar).push({ library: lib.id, sid: x.id, name: x.name, category: category, isCurrent: isCurrent, language: language(x.name, category), quality: quality(x.name, category) });
      });
    });
    var first = same.filter(function (x) { return x.isCurrent; }), rest = same.filter(function (x) { return !x.isCurrent; });
    return { same: first.concat(rest).slice(0, MAX_SAME), similar: similar.slice(0, MAX_SIMILAR) };
  }
  return Object.freeze({ identify: identify, language: language, quality: quality, isHidden: isHidden, nameIn: nameIn, find: find });
});
