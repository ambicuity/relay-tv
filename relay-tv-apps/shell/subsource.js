// SubSource (subsource.net) subtitles: find the title (by IMDb id, else by name + year, per season for
// series), list its subtitles in the preferred languages, and turn a downloaded ZIP into WebVTT —
// picking the right episode out of season packs. Requests go through the caller's `request` (the
// desktop main process, the phone's native HTTP: SubSource sends no CORS headers). API key in the
// X-API-Key header; free keys allow 60 requests per minute, so a search makes at most 1 + 2 calls.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RelaySubSource = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  var API = 'https://api.subsource.net/api/v1';
  var MAX_LANGUAGES = 2;
  var PAGE = 100;
  var MAX_UNZIPPED = 20 * 1024 * 1024; // refuse archives that would inflate beyond this
  // Player language codes -> SubSource language ids.
  var LANGUAGE_IDS = {
    en: 'english', fr: 'french', es: 'spanish', de: 'german', it: 'italian', pt: 'portuguese', 'pt-br': 'brazilian_portuguese',
    ar: 'arabic', tr: 'turkish', ru: 'russian', hi: 'hindi', nl: 'dutch', pl: 'polish', ro: 'romanian', el: 'greek', he: 'hebrew',
    fa: 'farsi_persian', id: 'indonesian', ms: 'malay', bn: 'bengali', ja: 'japanese', ko: 'korean', zh: 'chinese', sv: 'swedish',
    no: 'norwegian', da: 'danish', fi: 'finnish', cs: 'czech', hu: 'hungarian', vi: 'vietnamese', th: 'thai', uk: 'ukrainian',
    bg: 'bulgarian', hr: 'croatian', sr: 'serbian', sk: 'slovak', sl: 'slovenian', ur: 'urdu', ta: 'tamil', te: 'telugu',
  };
  var SUBTITLE_FILE = /\.(srt|vtt|ass|ssa)$/i;

  function episodeOf(text) {
    var m = /S(\d{1,2})[ ._-]?E(\d{1,3})/i.exec(text) || /\b(\d{1,2})x(\d{2,3})\b/.exec(text);
    return m ? { season: Number(m[1]), episode: Number(m[2]) } : null;
  }
  function list(v) { return Array.isArray(v) ? v : []; }
  function normTitle(t) {
    return String(t || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/&/g, ' and ')
      .replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/^(the|a|an) /, '').trim();
  }
  // Same title, or one contained in the other (subtitles sites add years, regions, subtitles) when the years agree.
  function sameTitle(wanted, candidates, year, candidateYear) {
    var w = normTitle(wanted);
    if (!w) return false;
    var yearsAgree = !year || !candidateYear || Math.abs(Number(year) - Number(candidateYear)) <= 1;
    return candidates.some(function (c) {
      var n = normTitle(c);
      if (!n) return false;
      if (n === w) return yearsAgree;
      var longer = n.length > w.length ? n : w, shorter = n.length > w.length ? w : n;
      return yearsAgree && shorter.length >= 4 && (' ' + longer + ' ').indexOf(' ' + shorter + ' ') >= 0 && shorter.length / longer.length >= 0.5;
    });
  }

  // ---- ZIP (stored or deflate) ---------------------------------------------------------------------
  function u16(b, i) { return b[i] | (b[i + 1] << 8); }
  function u32(b, i) { return (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0; }
  function zipEntries(bytes) {
    var eocd = -1;
    for (var i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) if (u32(bytes, i) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error('The subtitle archive is damaged.');
    var count = u16(bytes, eocd + 10), p = u32(bytes, eocd + 16), out = [], total = 0;
    for (var n = 0; n < count; n++) {
      if (u32(bytes, p) !== 0x02014b50) throw new Error('The subtitle archive is damaged.');
      var nameLength = u16(bytes, p + 28), extraLength = u16(bytes, p + 30), commentLength = u16(bytes, p + 32);
      var entry = { method: u16(bytes, p + 10), compressed: u32(bytes, p + 20), size: u32(bytes, p + 24), offset: u32(bytes, p + 42),
        name: new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + nameLength)) };
      zip64(entry, bytes, p + 46 + nameLength, extraLength);
      total += entry.size;
      if (total > MAX_UNZIPPED) throw new Error('The subtitle archive is too large.');
      out.push(entry);
      p += 46 + nameLength + extraLength + commentLength;
    }
    return out;
  }
  // ZIP64 archives (some sites write them even for tiny files) keep 0xFFFFFFFF in the size/offset fields
  // and the real values in extra field 0x0001, in this order, only for the fields that overflowed.
  var MAX32 = 0xFFFFFFFF;
  function u64(b, i) { return u32(b, i) + u32(b, i + 4) * 0x100000000; }
  function zip64(entry, bytes, at, length) {
    for (var i = at; i + 4 <= at + length; i += 4 + u16(bytes, i + 2)) {
      if (u16(bytes, i) !== 0x0001) continue;
      var v = i + 4;
      if (entry.size === MAX32) { entry.size = u64(bytes, v); v += 8; }
      if (entry.compressed === MAX32) { entry.compressed = u64(bytes, v); v += 8; }
      if (entry.offset === MAX32) entry.offset = u64(bytes, v);
      return;
    }
  }
  function inflateRaw(data) {
    var stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Response(stream).arrayBuffer().then(function (b) { return new Uint8Array(b); });
  }
  function readEntry(bytes, entry) {
    var at = entry.offset;
    if (u32(bytes, at) !== 0x04034b50) return Promise.reject(new Error('The subtitle archive is damaged.'));
    var start = at + 30 + u16(bytes, at + 26) + u16(bytes, at + 28);
    var data = bytes.subarray(start, start + entry.compressed);
    if (entry.method === 0) return Promise.resolve(data);
    if (entry.method === 8) return inflateRaw(data);
    return Promise.reject(new Error('The subtitle archive uses an unsupported compression.'));
  }

  // ---- text formats ----------------------------------------------------------------------------------
  function decodeText(bytes) {
    try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^﻿/, ''); }
    catch (e) { return new TextDecoder('windows-1252').decode(bytes); } // older subtitles are often ANSI
  }
  function assTime(t) {
    var m = /^(\d+):(\d{2}):(\d{2})[.,](\d{1,3})$/.exec(String(t).trim());
    if (!m) return null;
    return String(m[1]).padStart(2, '0') + ':' + m[2] + ':' + m[3] + '.' + String(m[4]).padEnd(3, '0').slice(0, 3);
  }
  function assToVtt(text) {
    var out = ['WEBVTT', ''], format = null, inEvents = false;
    text.split(/\r?\n/).forEach(function (line) {
      if (/^\[events\]/i.test(line)) { inEvents = true; return; }
      if (/^\[/.test(line)) { inEvents = false; return; }
      if (!inEvents) return;
      if (/^format:/i.test(line)) { format = line.slice(7).split(',').map(function (f) { return f.trim().toLowerCase(); }); return; }
      if (!/^dialogue:/i.test(line) || !format) return;
      var parts = line.slice(9).split(','), textAt = format.indexOf('text');
      var start = assTime(parts[format.indexOf('start')]), end = assTime(parts[format.indexOf('end')]);
      var body = parts.slice(textAt).join(',').replace(/\{[^}]*\}/g, '').replace(/\\[Nn]/g, '\n').trim();
      if (start && end && body) out.push(start + ' --> ' + end, body, '');
    });
    return out.join('\n');
  }

  function createSubSource(options) {
    var request = options.request, apiKey = String(options.apiKey || '').trim(), toVtt = options.srtToVtt;
    function fail(status) {
      if (status === 401 || status === 403) return new Error('SubSource rejected the API key.');
      if (status === 404) return new Error('SubSource has no such title or subtitle.');
      if (status === 429) return new Error('SubSource limit reached (60 requests a minute on a free key). Try again shortly.');
      return new Error('SubSource answered ' + status + '.');
    }
    function call(path, params, responseType) {
      if (!apiKey) return Promise.reject(new Error('Add a SubSource API key in Player Settings ▸ Subtitles first (from the API tab on subsource.net).'));
      var q = Object.keys(params || {}).filter(function (k) { return params[k] !== undefined && params[k] !== null && params[k] !== ''; })
        .map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(String(params[k])); });
      return Promise.resolve(request({ url: API + path + (q.length ? '?' + q.join('&') : ''), method: 'GET', headers: { 'X-API-Key': apiKey, Accept: responseType === 'arraybuffer' ? 'application/zip' : 'application/json' }, responseType: responseType || 'json' }))
        .then(function (res) {
          if (res.status < 200 || res.status >= 300) throw fail(res.status);
          return responseType === 'arraybuffer' || typeof res.data !== 'string' ? res.data : JSON.parse(res.data);
        });
    }
    // The SubSource title: IMDb id first, else name (+ year); one entry per season for series.
    function findTitle(p) {
      var series = p.type === 'episode';
      var params = p.imdbId ? { searchType: 'imdb', imdb: p.imdbId } : { searchType: 'text', q: p.query, year: p.year, type: series ? 'series' : 'movie' };
      if (series && p.season) params.season = p.season;
      return call('/movies/search', params).then(function (data) {
        var best = null, bestScore = -1;
        list(data && data.data).forEach(function (t) {
          if (!t || !(Number(t.movieId) > 0)) return;
          // A text search returns loosely related titles ("Dancing with the Stars" for "Mating Season"):
          // only accept one whose name really matches. IMDb matches are exact already.
          if (!p.imdbId && !sameTitle(p.query, [t.title, t.alternateTitle], p.year, t.releaseYear)) return;
          var isSeries = /series/i.test(String(t.type || ''));
          var score = (isSeries === series ? 4 : 0) + (series && Number(t.season) === Number(p.season) ? 4 : 0) + (p.year && Number(t.releaseYear) === Number(p.year) ? 2 : 0) + (Number(t.subtitleCount) > 0 ? 1 : 0);
          if (score > bestScore) { best = t; bestScore = score; }
        });
        return best;
      });
    }
    /** params: { imdbId?, query, year?, type: 'movie'|'episode', season?, episode?, languages: ['en', …] }. */
    function search(p) {
      var codes = (p.languages && p.languages.length ? p.languages : ['en']).map(function (c) { return String(c).toLowerCase(); })
        .filter(function (c) { return LANGUAGE_IDS[c]; }).slice(0, MAX_LANGUAGES);
      if (!codes.length) codes = ['en'];
      return findTitle(p).then(function (title) {
        if (!title) return [];
        return Promise.all(codes.map(function (code) {
          return call('/subtitles', { movieId: title.movieId, language: LANGUAGE_IDS[code], limit: PAGE, sort: 'downloads' }).then(function (data) {
            return list(data && data.data).map(function (s) { return row(s, code, p, title); }).filter(Boolean);
          });
        })).then(function (lists) {
          return [].concat.apply([], lists).sort(function (a, b) { return b.score - a.score; });
        });
      });
    }
    function row(s, code, p, title) {
      if (!s || !(Number(s.subtitleId) > 0)) return null;
      var release = list(s.releaseInfo).map(String).join(' / ') || title.title || 'Subtitle';
      var ep = episodeOf(release), score = Math.log10((Number(s.downloads) || 0) + 1) + ((s.rating && Number(s.rating.good)) || 0) * 0.05;
      if (p.type === 'episode') {
        if (ep && (ep.season !== Number(p.season) || ep.episode !== Number(p.episode))) return null; // another episode
        score += ep ? 100 : 10; // the episode itself, else a season pack (the file is picked at download)
      }
      var forced = /\bforced\b/i.test(release);
      if (forced) score -= 50; // only the foreign-language lines: never the default pick
      return { provider: 'subsource', id: String(s.subtitleId), release: release, language: code, languageName: options.languageName ? options.languageName(code) : code,
        hearingImpaired: !!s.hearingImpaired, forced: forced, downloads: Number(s.downloads) || 0, pack: p.type === 'episode' && !ep, score: score };
    }
    /** Downloads the subtitle and returns WebVTT; `want` picks an episode from a season pack. */
    function download(id, want) {
      return call('/subtitles/' + encodeURIComponent(id) + '/download', null, 'arraybuffer').then(function (data) {
        var bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
        if (u32(bytes, 0) !== 0x04034b50) return toVttFrom('subtitle.srt', bytes);
        var files = zipEntries(bytes).filter(function (e) { return SUBTITLE_FILE.test(e.name) && !/(^|\/)__MACOSX\//.test(e.name); });
        if (!files.length) throw new Error('The subtitle archive has no subtitle file.');
        var chosen = pick(files, want);
        if (!chosen) throw new Error('This season pack has no file for S' + String(want.season).padStart(2, '0') + 'E' + String(want.episode).padStart(2, '0') + '.');
        return readEntry(bytes, chosen).then(function (raw) { return toVttFrom(chosen.name, raw); });
      });
    }
    function pick(files, want) {
      if (want && want.episode) {
        var match = files.filter(function (f) { var e = episodeOf(f.name); return e && e.season === Number(want.season) && e.episode === Number(want.episode); });
        if (match.length) return preferred(match);
        // Files labelled with other episodes only: never hand over another episode's subtitles.
        if (files.some(function (f) { return episodeOf(f.name); })) return null;
      }
      return preferred(files);
    }
    function preferred(files) {
      var rank = function (f) { return /\.srt$/i.test(f.name) ? 2 : /\.vtt$/i.test(f.name) ? 1 : 0; };
      return files.slice().sort(function (a, b) { return rank(b) - rank(a) || b.size - a.size; })[0];
    }
    function toVttFrom(name, raw) {
      var text = decodeText(raw);
      if (/\.vtt$/i.test(name) || /^WEBVTT/.test(text)) return text;
      if (/\.(ass|ssa)$/i.test(name) || /^\[Script Info\]/i.test(text)) return assToVtt(text);
      return toVtt(text);
    }
    return Object.freeze({ search: search, download: download });
  }
  return Object.freeze({ createSubSource: createSubSource, episodeOf: episodeOf, sameTitle: sameTitle, assToVtt: assToVtt, zipEntries: zipEntries, API: API, LANGUAGE_IDS: LANGUAGE_IDS });
});
