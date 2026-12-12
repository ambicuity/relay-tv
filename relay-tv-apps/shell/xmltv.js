// XMLTV guides added by the user fill the TV Guide for channels the provider has no EPG for. These
// files are often 20-100 MB (sometimes gzipped) and phones have little memory, so the parser is
// incremental: it takes text chunks of any size (tags and entities may be split between them), keeps
// only the unprocessed tail of the buffer, and stores programmes only for wanted channels inside the
// time window. matchChannels() then pairs provider streams with XMLTV channels by epg id or by name.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RelayXmltv = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  var MAX_ELEMENT = 256 * 1024; // larger elements are dropped (malformed file) and parsing resyncs at the next '<'
  var MAX_CHANNELS = 20000;
  var MAX_NAMES = 4;
  var DEFAULT_MAX_PROGRAMMES = 200;
  var HEAD = 11; // '<programme' + one char: enough to tell which element a '<' starts

  // ---- Text --------------------------------------------------------------------------------------
  var NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  function decodeEntities(s) {
    if (s.indexOf('&') < 0) return s;
    return s.replace(/&(#[xX][0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, function (m, e) {
      if (e.charAt(0) !== '#') return Object.prototype.hasOwnProperty.call(NAMED, e) ? NAMED[e] : m;
      var code = e.charAt(1) === 'x' || e.charAt(1) === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return code > 0 && code <= 0x10FFFF ? String.fromCodePoint(code) : m;
    });
  }
  // Element content: CDATA sections are literal, everything else has tags stripped and entities decoded.
  function textOf(raw) {
    var out = '', i = 0;
    for (;;) {
      var c = raw.indexOf('<![CDATA[', i);
      var plain = raw.slice(i, c < 0 ? raw.length : c);
      out += decodeEntities(plain.replace(/<[^>]*>/g, ''));
      if (c < 0) break;
      var e = raw.indexOf(']]>', c + 9);
      out += raw.slice(c + 9, e < 0 ? raw.length : e);
      if (e < 0) break;
      i = e + 3;
    }
    return out.replace(/\s+/g, ' ').trim();
  }
  var ATTR = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  function attrsOf(tag) {
    var out = {}, m;
    ATTR.lastIndex = 0;
    while ((m = ATTR.exec(tag))) out[m[1]] = decodeEntities(m[2] !== undefined ? m[2] : m[3]);
    return out;
  }
  function childPattern(name, global) {
    return new RegExp('<' + name + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + name + '\\s*>', global ? 'g' : '');
  }
  var TITLE = childPattern('title'), SUB_TITLE = childPattern('sub-title'), DESC = childPattern('desc');
  var DISPLAY_NAME = childPattern('display-name', true);
  var ICON = /<icon\b([^>]*)>/;
  function firstText(body, pattern) { var m = pattern.exec(body); return m ? textOf(m[1]) : ''; }

  // "YYYYMMDDhhmmss[ ±hhmm]" -> unix seconds; no offset means UTC.
  function parseTime(text) {
    var m = /^\s*(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?\s*(?:([+-])(\d{2}):?(\d{2}))?/.exec(String(text == null ? '' : text));
    if (!m) return NaN;
    var ms = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0));
    var offset = m[7] ? (m[7] === '-' ? -1 : 1) * (+m[8] * 3600 + +m[9] * 60) : 0;
    return Math.floor(ms / 1000) - offset;
  }

  // ---- Streaming parser ---------------------------------------------------------------------------
  // Quote-aware end of the start tag beginning at `at`; -1 while it is still incomplete.
  function tagEnd(buf, at) {
    var quote = '';
    for (var i = at + 1; i < buf.length; i++) {
      var ch = buf.charAt(i);
      if (quote) { if (ch === quote) quote = ''; }
      else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === '>') return i;
    }
    return -1;
  }

  function createParser(options) {
    options = options || {};
    var wantedFn = typeof options.wanted === 'function' ? options.wanted : function () { return true; };
    var from = isFinite(options.from) ? Number(options.from) : -Infinity;
    var to = isFinite(options.to) ? Number(options.to) : Infinity;
    var maxPer = options.maxProgrammesPerChannel > 0 ? Math.floor(options.maxProgrammesPerChannel) : DEFAULT_MAX_PROGRAMMES;
    var wantedCache = Object.create(null);
    var channels = Object.create(null), channelCount = 0;
    var store = Object.create(null); // id -> { byStart: {start: programme}, count }
    var buf = '';
    // The element being buffered: its name, where it starts, where its start tag ends, where to resume the close-tag search.
    var cur = null, curStart = 0, curTagEnd = 0, scan = 0;

    function isWanted(id) {
      // The channel's <channel> record (names, icon) when it came first, as XMLTV files list them.
      if (!(id in wantedCache)) wantedCache[id] = !!wantedFn(id, channels[id] || null);
      return wantedCache[id];
    }
    function sortedPrograms(slot) {
      var list = [];
      for (var k in slot.byStart) list.push(slot.byStart[k]);
      return list.sort(function (a, b) { return a.start - b.start; });
    }
    // Keep the earliest maxPer programmes; compacting at 2x keeps memory bounded without sorting per insert.
    function compact(slot) {
      var list = sortedPrograms(slot).slice(0, maxPer);
      slot.byStart = Object.create(null);
      for (var i = 0; i < list.length; i++) slot.byStart[list[i].start] = list[i];
      slot.count = list.length;
    }

    function onChannel(tag, body) {
      var id = attrsOf(tag).id;
      if (!id) return;
      var ch = channels[id];
      if (!ch) {
        if (channelCount >= MAX_CHANNELS) return;
        ch = channels[id] = { names: [], icon: '' };
        channelCount++;
      }
      var m;
      DISPLAY_NAME.lastIndex = 0;
      while (ch.names.length < MAX_NAMES && (m = DISPLAY_NAME.exec(body))) {
        var name = textOf(m[1]);
        if (name && ch.names.indexOf(name) < 0) ch.names.push(name);
      }
      if (!ch.icon) {
        var icon = ICON.exec(body);
        if (icon) ch.icon = attrsOf(icon[1]).src || '';
      }
    }
    function onProgramme(tag, body) {
      var a = attrsOf(tag);
      if (!a.channel || !isWanted(a.channel)) return;
      var start = parseTime(a.start), end = parseTime(a.stop);
      if (!(end > start) || !(start < to && end > from)) return; // also rejects NaN
      var slot = store[a.channel] || (store[a.channel] = { byStart: Object.create(null), count: 0 });
      if (slot.byStart[start]) return;
      var sub = firstText(body, SUB_TITLE), desc = firstText(body, DESC);
      slot.byStart[start] = { title: firstText(body, TITLE), desc: sub && desc ? sub + ' — ' + desc : desc || sub, start: start, end: end };
      if (++slot.count > maxPer * 2) compact(slot);
    }
    function handle(name, element, tagLength) {
      var tag = element.slice(0, tagLength);
      var body = element.slice(tagLength);
      if (name === 'channel') onChannel(tag, body); else onProgramme(tag, body);
    }

    function pump(final) {
      var pos = 0;
      for (;;) {
        if (cur) {
          var nested = buf.indexOf('<' + cur, scan); // scan only moves past text already checked
          var close = buf.indexOf('</' + cur, scan);
          var end = close < 0 ? -1 : buf.indexOf('>', close);
          if (nested >= 0 && (end < 0 || nested < close)) { cur = null; pos = nested; continue; } // unclosed element
          if (end < 0 ? buf.length - curStart > MAX_ELEMENT : end + 1 - curStart > MAX_ELEMENT) { cur = null; pos = curStart + 1; continue; }
          if (end < 0) {
            if (final) { cur = null; pos = buf.length; break; }
            scan = close >= 0 ? close : Math.max(curTagEnd, buf.length - cur.length - 2);
            pos = curStart;
            break;
          }
          handle(cur, buf.slice(curStart, end + 1), curTagEnd + 1 - curStart);
          cur = null;
          pos = end + 1;
          continue;
        }
        var lt = buf.indexOf('<', pos);
        if (lt < 0) { pos = buf.length; break; }
        if (buf.length - lt < HEAD && !final) { pos = lt; break; }
        var head = buf.substr(lt, HEAD);
        if (head.lastIndexOf('<!--', 0) === 0) {
          var endComment = buf.indexOf('-->', lt + 4);
          if (endComment >= 0) { pos = endComment + 3; continue; }
          if (final || buf.length - lt > MAX_ELEMENT) { pos = lt + 1; continue; }
          pos = lt;
          break;
        }
        var m = /^<(channel|programme)[\s>\/]/.exec(head);
        if (!m) { pos = lt + 1; continue; }
        var te = tagEnd(buf, lt);
        if (te < 0) {
          if (final || buf.length - lt > MAX_ELEMENT) { pos = lt + 1; continue; }
          pos = lt;
          break;
        }
        if (buf.charAt(te - 1) === '/') { handle(m[1], buf.slice(lt, te + 1), te + 1 - lt); pos = te + 1; continue; }
        cur = m[1]; curStart = lt; curTagEnd = te; scan = te;
      }
      buf = buf.slice(pos);
      curStart -= pos; curTagEnd -= pos; scan -= pos;
    }

    function feed(chunk) {
      if (!chunk) return;
      buf += String(chunk);
      pump(false);
    }
    function finish() {
      pump(true);
      buf = '';
      var listings = Object.create(null);
      for (var id in store) {
        var list = sortedPrograms(store[id]).slice(0, maxPer);
        if (list.length) listings[id] = list;
      }
      return { channels: channels, listings: listings };
    }
    return { feed: feed, finish: finish };
  }

  // ---- Byte streams (gzip auto-detected) ---------------------------------------------------------
  function concat(a, b) {
    var out = new Uint8Array(a.length + b.length);
    out.set(a, 0); out.set(b, a.length);
    return out;
  }
  async function loadFromStream(stream, options) {
    var reader = stream.getReader();
    var head = new Uint8Array(0), done = false;
    while (head.length < 2 && !done) {
      var r = await reader.read();
      if (r.done) done = true; else if (r.value && r.value.length) head = concat(head, r.value);
    }
    var parser = createParser(options), decoder = new TextDecoder('utf-8');
    if (head.length >= 2 && head[0] === 0x1f && head[1] === 0x8b) {
      if (typeof DecompressionStream === 'undefined') throw new Error('This device cannot unpack gzip guides (.xml.gz). Use an uncompressed XMLTV URL.');
      var first = head, ended = done, source = reader;
      // Replay the bytes already read, then the rest of the original stream, through the decompressor.
      var bytes = new ReadableStream({
        pull: async function (controller) {
          if (first) { controller.enqueue(first); first = null; return; }
          if (ended) { controller.close(); return; }
          var next = await source.read();
          if (next.done) controller.close(); else controller.enqueue(next.value);
        },
        cancel: function (reason) { return source.cancel(reason); },
      });
      reader = bytes.pipeThrough(new DecompressionStream('gzip')).getReader();
      head = new Uint8Array(0);
      done = false;
    }
    if (head.length) parser.feed(decoder.decode(head, { stream: true }));
    while (!done) {
      var chunk = await reader.read();
      if (chunk.done) break;
      if (chunk.value && chunk.value.length) parser.feed(decoder.decode(chunk.value, { stream: true }));
    }
    parser.feed(decoder.decode());
    return parser.finish();
  }

  // ---- Matching provider channels to XMLTV channels -----------------------------------------------
  var PREFIX = /^[A-Z0-9]{2,6}(?:-[A-Z0-9]{2,6})?\s*[|:]\s*/;
  var QUALITY = { UHD: 1, FHD: 1, HD: 1, SD: 1, HEVC: 1, H265: 1, '4K': 1, '8K': 1, '50FPS': 1, '60FPS': 1, RAW: 1, BACKUP: 1, '1080P': 1, '720P': 1 };
  // "UK| Sky Sports+ HD (backup)" -> "SKY SPORTS PLUS". EAST/WEST/PACIFIC and +1 stay in the key so
  // timeshift variants never match each other. '' when the key has fewer than 2 letters.
  function nameKey(name) {
    var s = String(name == null ? '' : name).toUpperCase().trim().replace(PREFIX, '');
    s = s.replace(/\([^)]*\)|\[[^\]]*\]|\{[^}]*\}/g, ' ').replace(/\+/g, ' PLUS ');
    var tokens = s.replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ').filter(function (t) { return t && !QUALITY[t]; });
    var key = tokens.join(' ');
    var letters = key.match(/\p{L}/gu);
    return letters && letters.length >= 2 ? key : '';
  }
  // providerChannels: [{ sid, name, epg }]; xmltvChannels: result.channels. -> { sid: xmltvId }
  function matchChannels(providerChannels, xmltvChannels) {
    var byId = Object.create(null), byName = Object.create(null), AMBIGUOUS = {};
    var channelsIn = xmltvChannels || {};
    for (var id in channelsIn) {
      byId[id.toLowerCase()] = id;
      var names = (channelsIn[id] && channelsIn[id].names) || [];
      for (var i = 0; i < names.length; i++) {
        var key = nameKey(names[i]);
        if (!key) continue;
        if (!(key in byName)) byName[key] = id;
        else if (byName[key] !== id) byName[key] = AMBIGUOUS;
      }
    }
    var out = {};
    var list = Array.isArray(providerChannels) ? providerChannels : [];
    for (var j = 0; j < list.length; j++) {
      var p = list[j];
      if (!p || p.sid == null) continue;
      var epg = p.epg ? String(p.epg).toLowerCase() : '';
      if (epg && byId[epg]) { out[p.sid] = byId[epg]; continue; }
      var k = nameKey(p.name);
      if (k && byName[k] && byName[k] !== AMBIGUOUS) out[p.sid] = byName[k];
    }
    return out;
  }

  return Object.freeze({ createParser: createParser, parseTime: parseTime, loadFromStream: loadFromStream, matchChannels: matchChannels, nameKey: nameKey,
    MAX_ELEMENT: MAX_ELEMENT, MAX_CHANNELS: MAX_CHANNELS });
});
