// Subtitles: SRT → WebVTT conversion, the OpenSubtitles movie hash and a small OpenSubtitles
// REST client. Pure functions plus an injected `request` so the same code runs in the browser
// (fetch), Electron (main-process net through IPC), Capacitor (CapacitorHttp) and Node tests.
//
// request({ url, method, headers, body, responseType: 'json' | 'text' | 'arraybuffer' })
//   -> { status, headers: { [lowercase name]: value }, data }
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RelaySubtitles = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  var API = 'https://api.opensubtitles.com/api/v1';
  var CHUNK = 65536;
  var USER_AGENT = 'RelayTV v2.0';
  var LANGUAGES = {
    en: 'English', fr: 'Français', es: 'Español', de: 'Deutsch', it: 'Italiano', pt: 'Português', 'pt-br': 'Português (Brasil)', 'pt-pt': 'Português (Portugal)',
    ar: 'العربية', tr: 'Türkçe', ru: 'Русский', hi: 'हिन्दी', nl: 'Nederlands', pl: 'Polski', ja: '日本語', ko: '한국어', zh: '中文', 'zh-cn': '中文 (简体)', 'zh-tw': '中文 (繁體)',
    sv: 'Svenska', da: 'Dansk', no: 'Norsk', fi: 'Suomi', el: 'Ελληνικά', he: 'עברית', cs: 'Čeština', hu: 'Magyar', ro: 'Română', uk: 'Українська', id: 'Bahasa Indonesia', th: 'ไทย', vi: 'Tiếng Việt', fa: 'فارسی', bn: 'বাংলা', ta: 'தமிழ்', te: 'తెలుగు', ms: 'Bahasa Melayu', bg: 'Български', hr: 'Hrvatski', sr: 'Srpski', sk: 'Slovenčina', sl: 'Slovenščina',
  };
  function languageName(code) { var c = String(code || '').toLowerCase(); return LANGUAGES[c] || (c ? c.toUpperCase() : ''); }

  // ---- SRT → WebVTT ----------------------------------------------------------------------------
  var TIME = /(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})/g;
  function srtToVtt(text) {
    var src = String(text || '').replace(/^﻿/, '').replace(/\r\n?/g, '\n');
    if (/^WEBVTT/.test(src)) return src;
    var blocks = src.split(/\n{2,}/), out = ['WEBVTT', ''];
    blocks.forEach(function (block) {
      var lines = block.split('\n').filter(function (l) { return l.length; });
      if (!lines.length) return;
      if (/^\d+$/.test(lines[0])) lines.shift(); // cue number
      if (!lines.length || lines[0].indexOf('-->') < 0) return;
      var timing = lines.shift().split('-->');
      var start = timing[0].trim().replace(TIME, fixTime), end = String(timing[1] || '').trim().split(/\s+/)[0].replace(TIME, fixTime);
      var body = lines.map(function (l) { return l.replace(/\{\\[^}]*\}/g, ''); }).join('\n').trim();
      if (!body) return;
      out.push(start + ' --> ' + end, body, '');
    });
    return out.join('\n');
  }
  function fixTime(_m, h, m, s, ms) { return String(h).padStart(2, '0') + ':' + m + ':' + s + '.' + String(ms).padEnd(3, '0'); }

  // ---- OpenSubtitles hash: size + sum of 64-bit little-endian words of the first/last 64 KB ----
  function sumWords(bytes) {
    var view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    var total = 0n;
    for (var i = 0; i + 8 <= view.length; i += 8) {
      var word = 0n;
      for (var j = 7; j >= 0; j--) word = (word << 8n) | BigInt(view[i + j]);
      total += word;
    }
    return total;
  }
  function movieHash(size, head, tail) {
    var h = (BigInt(size) + sumWords(head) + sumWords(tail)) & 0xffffffffffffffffn;
    return h.toString(16).padStart(16, '0');
  }
  function contentRangeTotal(headers) {
    var m = /\/(\d+)\s*$/.exec(String((headers && (headers['content-range'] || headers['Content-Range'])) || ''));
    return m ? Number(m[1]) : 0;
  }
  // Two ranged reads of the stream; null when the server ignores ranges (no hash possible).
  async function computeHash(options) {
    var request = options.request, url = options.url, extra = options.headers || {};
    var head = await request({ url: url, method: 'GET', headers: Object.assign({}, extra, { Range: 'bytes=0-' + (CHUNK - 1) }), responseType: 'arraybuffer' });
    if (head.status !== 206) return null;
    var size = options.size || contentRangeTotal(head.headers);
    if (!size) return null;
    var tailStart = Math.max(0, size - CHUNK);
    var tail = await request({ url: url, method: 'GET', headers: Object.assign({}, extra, { Range: 'bytes=' + tailStart + '-' + (size - 1) }), responseType: 'arraybuffer' });
    if (tail.status !== 206) return null;
    return { hash: movieHash(size, head.data, tail.data), size: size };
  }

  // ---- OpenSubtitles REST client --------------------------------------------------------------
  function createOpenSubtitles(options) {
    var request = options.request, apiKey = String(options.apiKey || '').trim(), token = options.token || '';
    var userAgent = options.userAgent || USER_AGENT;
    function headers(auth) {
      var h = { 'Api-Key': apiKey, 'User-Agent': userAgent, Accept: 'application/json', 'Content-Type': 'application/json' };
      if (auth && token) h.Authorization = 'Bearer ' + token;
      return h;
    }
    function fail(status, data) {
      if (status === 401 || status === 403) return new Error('OpenSubtitles rejected the API key or sign-in.');
      if (status === 406) return new Error('OpenSubtitles download limit reached for today. Sign in for a higher quota.');
      if (status === 429) return new Error('Too many OpenSubtitles requests. Try again in a moment.');
      var msg = data && typeof data === 'object' && data.message ? ': ' + data.message : '';
      return new Error('OpenSubtitles answered ' + status + msg);
    }
    async function call(path, init) {
      if (!apiKey) throw new Error('Add an OpenSubtitles API key in Player Settings ▸ Subtitles first (free at opensubtitles.com/consumers).');
      var auth = !init || init.auth !== false;
      var res = await request(Object.assign({ url: API + path, method: 'GET', responseType: 'json' }, init || {}, { headers: Object.assign(headers(auth), init && init.headers || {}) }));
      if (res.status < 200 || res.status >= 300) throw fail(res.status, res.data);
      return typeof res.data === 'string' && res.data ? JSON.parse(res.data) : res.data;
    }
    function rank(a) {
      var at = a.attributes || {};
      return (at.moviehash_match ? 1000 : 0) + (at.from_trusted ? 50 : 0) - (at.ai_translated || at.machine_translated ? 100 : 0) + Math.log10((Number(at.download_count) || 0) + 1);
    }
    async function search(params) {
      var q = [];
      var add = function (k, v) { if (v !== undefined && v !== null && v !== '') q.push(k + '=' + encodeURIComponent(String(v))); };
      add('query', params.query); add('moviehash', params.hash); add('imdb_id', params.imdbId); add('year', params.year);
      add('season_number', params.season); add('episode_number', params.episode); add('type', params.type);
      add('languages', Array.isArray(params.languages) ? params.languages.join(',') : params.languages);
      add('order_by', 'download_count'); add('order_direction', 'desc');
      var data = await call('/subtitles?' + q.join('&'));
      var list = Array.isArray(data && data.data) ? data.data : [];
      return list.map(function (item) {
        var at = item.attributes || {}, file = (at.files || [])[0] || {};
        return { id: String(item.id), fileId: Number(file.file_id) || 0, fileName: file.file_name || '', language: String(at.language || '').toLowerCase(), languageName: languageName(at.language), release: at.release || file.file_name || 'Subtitle', downloads: Number(at.download_count) || 0, hashMatch: !!at.moviehash_match, trusted: !!at.from_trusted, hearingImpaired: !!at.hearing_impaired, ai: !!(at.ai_translated || at.machine_translated), fps: Number(at.fps) || 0, title: at.feature_details && at.feature_details.title || '', score: rank(item) };
      }).filter(function (r) { return r.fileId; }).sort(function (a, b) { return b.score - a.score; });
    }
    async function download(fileId) {
      var meta = await call('/download', { method: 'POST', body: JSON.stringify({ file_id: Number(fileId), sub_format: 'srt' }) });
      if (!meta || !meta.link) throw new Error('OpenSubtitles returned no download link.');
      var file = await request({ url: meta.link, method: 'GET', headers: { 'User-Agent': userAgent }, responseType: 'text' });
      if (file.status < 200 || file.status >= 300) throw fail(file.status, null);
      return srtToVtt(typeof file.data === 'string' ? file.data : String(file.data || ''));
    }
    async function login(username, password) {
      var data = await call('/login', { method: 'POST', auth: false, body: JSON.stringify({ username: String(username || ''), password: String(password || '') }) });
      if (!data || !data.token) throw new Error('OpenSubtitles sign-in failed.');
      token = data.token;
      return token;
    }
    return Object.freeze({ search: search, download: download, login: login, token: function () { return token; } });
  }
  return Object.freeze({ srtToVtt: srtToVtt, movieHash: movieHash, computeHash: computeHash, createOpenSubtitles: createOpenSubtitles, languageName: languageName, API: API, USER_AGENT: USER_AGENT, CHUNK: CHUNK });
});
