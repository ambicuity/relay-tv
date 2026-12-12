// DVR timers: one-shot and repeating recording timers with conflict detection.
// The design's Recordings screen lists demo rows; no engine captures streams yet.
// This module is the schedule layer that engine will consume: validated timers,
// recurrence expansion (once/daily/weekly) and overlap detection — including the
// single-connection case, where any overlap with another timer (or live viewing)
// is a conflict worth warning about. Pure except for the injected store.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RelayDvrTimers = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var ROOT = typeof globalThis !== 'undefined' ? globalThis : this;
  var MAX_TIMERS = 50;
  var DAY_MS = 24 * 3600 * 1000, WEEK_MS = 7 * DAY_MS;

  function fail(message) { throw new Error(message); }

  function cleanText(value, label, max) {
    var s = String(value === undefined || value === null ? '' : value).trim();
    if (!s) fail(label + ' is required.');
    if (s.length > (max || 120)) fail(label + ' is too long.');
    return s;
  }

  function cleanKind(kind) {
    var k = String(kind || 'once').trim().toLowerCase();
    if (k !== 'once' && k !== 'daily' && k !== 'weekly') fail('Unknown timer kind.');
    return k;
  }

  function cleanTime(value, label) {
    var t = Number(value);
    if (!Number.isFinite(t) || t <= 0) fail(label + ' must be a valid time.');
    return Math.round(t);
  }

  function normalize(input) {
    if (!input || typeof input !== 'object') fail('A timer needs a channel, a title and a time range.');
    var start = cleanTime(input.start, 'Start time'), end = cleanTime(input.end, 'End time');
    if (end <= start) fail('The end must be after the start.');
    if (end - start > 12 * 3600 * 1000) fail('A single recording cannot be longer than 12 hours.');
    return {
      id: String(input.channelSid) + '@' + start,
      kind: cleanKind(input.kind),
      channelSid: cleanText(input.channelSid, 'Channel', 64),
      channelName: String(input.channelName || '').trim().slice(0, 80),
      title: cleanText(input.title, 'Title'),
      seriesId: Number.isFinite(Number(input.seriesId)) ? Number(input.seriesId) : 0,
      start: start, end: end,
      createdAt: 0,
    };
  }

  function overlaps(aStart, aEnd, bStart, bEnd) { return aStart < bEnd && bStart < aEnd; }

  function createTimers(options) {
    options = options || {};
    var now = options.now || Date.now;
    var store = options.store || null;
    var listeners = [];
    function mem() { var items = []; return { load: function () { return items.slice(); }, save: function (next) { items = next.slice(); } }; }
    var backend = store || mem();

    function emit(type) { listeners.slice().forEach(function (fn) { try { fn({ type: type }); } catch (e) {} }); }
    function read() { var list = backend.load(); return Array.isArray(list) ? list.slice() : []; }

    function add(input) {
      var timer = normalize(input), t = now();
      timer.createdAt = t;
      var list = read().filter(function (x) { return x.id !== timer.id; });
      if (list.length >= MAX_TIMERS && !list.some(function (x) { return x.id === timer.id; })) fail('Too many timers (up to ' + MAX_TIMERS + '). Remove one first.');
      list.push(timer);
      list.sort(function (a, b) { return a.start - b.start; });
      backend.save(list);
      emit('added');
      return timer;
    }

    function remove(id) {
      var before = read();
      var list = before.filter(function (x) { return x.id !== String(id); });
      if (list.length === before.length) fail('That timer does not exist.');
      backend.save(list);
      emit('removed');
    }

    function list() { return read().slice().sort(function (a, b) { return a.start - b.start; }); }

    /** Concrete airings of a timer within [from, until): once → itself; daily/weekly → recurrences. */
    function airings(timer, from, until) {
      var out = [];
      var step = timer.kind === 'daily' ? DAY_MS : timer.kind === 'weekly' ? WEEK_MS : 0;
      if (!step) {
        if (timer.end > from && timer.start < until) out.push({ start: timer.start, end: timer.end, timerId: timer.id });
        return out;
      }
      var duration = timer.end - timer.start;
      var first = timer.start;
      if (first < from) first += Math.ceil((from - first) / step) * step;
      for (var s = first; s < until; s += step) out.push({ start: s, end: s + duration, timerId: timer.id });
      return out;
    }

    /**
     * Timers whose airings overlap the candidate within the horizon.
     * On single-connection accounts every overlap is a conflict (only one
     * stream at a time); otherwise same-channel back-to-back overlaps only
     * matter when they actually intersect.
     */
    function conflicts(candidate, horizonMs) {
      var horizon = Number(horizonMs) > 0 ? Number(horizonMs) : 7 * DAY_MS;
      var from = now(), until = from + horizon;
      var mine = airings(normalize(candidate), from, until);
      var hits = [];
      read().forEach(function (existing) {
        if (existing.id === candidate.id) return;
        airings(existing, from, until).forEach(function (a) {
          mine.forEach(function (m) {
            if (overlaps(m.start, m.end, a.start, a.end)) {
              hits.push({ timer: existing, airing: a, overlapStart: Math.max(m.start, a.start), overlapEnd: Math.min(m.end, a.end) });
            }
          });
        });
      });
      return hits;
    }

    /** Airings of all timers within the horizon, soonest first (for the schedule view). */
    function upcoming(horizonMs) {
      var horizon = Number(horizonMs) > 0 ? Number(horizonMs) : 7 * DAY_MS;
      var from = now(), out = [];
      read().forEach(function (timer) {
        airings(timer, from, from + horizon).forEach(function (a) { out.push({ timerId: timer.id, title: timer.title, channelName: timer.channelName, kind: timer.kind, start: a.start, end: a.end }); });
      });
      return out.sort(function (a, b) { return a.start - b.start; });
    }

    function onChange(fn) { listeners.push(fn); }

    return Object.freeze({
      add: add, remove: remove, list: list, airings: airings,
      conflicts: conflicts, upcoming: upcoming, onChange: onChange,
      MAX_TIMERS: MAX_TIMERS,
    });
  }

  // App wiring: one schedule in localStorage, exposed as window.__relayDvrTimers.
  var STORE_KEY = 'relay.dvr.timers.v1';
  function install() {
    if (!ROOT.localStorage || ROOT.__relayDvrTimers) return;
    var storage = ROOT.localStorage;
    ROOT.__relayDvrTimers = createTimers({
      store: {
        load: function () { try { var v = JSON.parse(storage.getItem(STORE_KEY) || '[]'); return Array.isArray(v) ? v : []; } catch (e) { return []; } },
        save: function (list) { try { storage.setItem(STORE_KEY, JSON.stringify(list)); } catch (e) {} },
      },
    });
  }
  if (typeof ROOT.localStorage !== 'undefined') {
    if (typeof ROOT.document !== 'undefined') {
      if (ROOT.document.readyState === 'loading') ROOT.document.addEventListener('DOMContentLoaded', install);
      else install();
    } else install();
  }

  return { createTimers: createTimers, normalize: normalize };
});
