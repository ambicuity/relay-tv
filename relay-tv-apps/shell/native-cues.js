// Text tracks for the native video engine (shell/native-video.js): the part of TextTrack the player uses,
// with subtitles read from WebVTT or sent by the engine, and drawn over the picture.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(); else root.RelayNativeCues = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  function seconds(text) {
    var m = /^(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{3})$/.exec(text.trim()); return m ? (Number(m[1] || 0) * 60 + Number(m[2])) * 60 + Number(m[3]) + Number(m[4]) / 1000 : NaN;
  }
  /** WebVTT text -> [{ startTime, endTime, text }] in order; damaged blocks are skipped. */
  function parseVtt(vtt) {
    return String(vtt || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split(/\n{2,}/).map(function (block) {
      var lines = block.split('\n'), at = lines.findIndex(function (l) { return l.indexOf('-->') > 0; }); if (at < 0) return null;
      var time = lines[at].split('-->'), start = seconds(time[0]), end = seconds((time[1] || '').trim().split(/\s+/)[0] || ''), text = lines.slice(at + 1).join('\n').trim();
      return start >= 0 && end > start && text ? { startTime: start, endTime: end, text: text } : null;
    }).filter(Boolean).sort(function (a, b) { return a.startTime - b.startTime; });
  }
  function plain(text) { return String(text).replace(/<[^>]*>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&'); }

  /** A track; `embedded` is the engine's own track id, whose cues arrive one by one through `say`. */
  function createTrack(options, changed) {
    var listeners = [], mode = 'disabled', active = [], cues = options.cues || null;
    function tell() { listeners.slice().forEach(function (fn) { fn({ type: 'cuechange', target: track }); }); changed(track, 'cues'); }
    var track = {
      kind: 'subtitles', label: options.label || '', language: options.language || '', embedded: options.embedded === undefined ? null : options.embedded,
      get mode() { return mode; }, set mode(next) { if (next === mode || ['disabled', 'hidden', 'showing'].indexOf(next) < 0) return; var was = mode; mode = next; if (next === 'disabled') active = []; changed(track, 'mode', was); },
      get cues() { return cues; }, get activeCues() { return mode === 'disabled' ? null : active; },
      load: function (list) { cues = list; }, removeCue: function (cue) { cues = (cues || []).filter(function (c) { return c !== cue; }); },
      addEventListener: function (type, fn) { if (type === 'cuechange') listeners.push(fn); }, removeEventListener: function (type, fn) { listeners = listeners.filter(function (x) { return x !== fn; }); },
      at: function (time) {
        if (mode === 'disabled' || track.embedded !== null || !cues) return;
        var next = cues.filter(function (c) { return c.startTime <= time && c.endTime > time; });
        if (next.length === active.length && next.every(function (c, i) { return c === active[i]; })) return;
        active = next; tell();
      },
      say: function (text) { if (mode === 'disabled') return; active = text ? [{ startTime: 0, endTime: Infinity, text: text }] : []; tell(); },
    };
    return track;
  }
  return Object.freeze({ parseVtt: parseVtt, plain: plain, createTrack: createTrack });
});
