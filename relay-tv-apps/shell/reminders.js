// Guide reminders: remind me before a programme starts. The EPG layer (shell/epg.js)
// knows when programmes air but has no actions on them; this module keeps the reminder
// list (per provider library, so another playlist never fires them), persists it, and
// reports which reminders are due. The app polls `check()` and tunes to the channel.
// Firing is idempotent: a reminder fires once, then leaves the list.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RelayReminders = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // The factory closes over the call site, not the IIFE parameter above, so
  // resolve the host root here (other shell UMD modules do the same).
  var ROOT = typeof globalThis !== 'undefined' ? globalThis : this;

  var MAX_REMINDERS = 100;

  function libraryOf(libraryId) { return String(libraryId || 'default'); }

  function normalize(input) {
    if (!input || typeof input !== 'object') throw new Error('A programme with a channel and a start time is required.');
    var title = String(input.title || '').trim();
    var channelSid = input.channelSid === undefined || input.channelSid === null ? '' : String(input.channelSid);
    var start = Number(input.start);
    if (!title) throw new Error('A programme title is required.');
    if (!channelSid) throw new Error('A channel is required.');
    if (!Number.isFinite(start) || start <= 0) throw new Error('A valid start time is required.');
    var minutesBefore = input.minutesBefore === undefined ? 5 : Number(input.minutesBefore);
    if (!Number.isFinite(minutesBefore) || minutesBefore < 0) minutesBefore = 5;
    if (minutesBefore > 120) minutesBefore = 120;
    return {
      id: channelSid + '@' + start,
      channelSid: channelSid,
      channelName: String(input.channelName || ''),
      title: title,
      start: start,
      end: Number.isFinite(Number(input.end)) ? Number(input.end) : 0,
      minutesBefore: minutesBefore,
      createdAt: Date.now(),
    };
  }

  function createReminders(options) {
    options = options || {};
    var now = options.now || Date.now;
    var store = options.store || null; // { load(): array, save(array) } — localStorage adapter when omitted
    // A function so the live instance tracks playlist switches (a string pins one library, for tests).
    function libId() {
      var id = typeof options.library === 'function' ? options.library() : (options.library || options.libraryId || 'default');
      return libraryOf(id);
    }
    var listeners = [];

    function mem() {
      var items = [];
      return {
        load: function () { return items.slice(); },
        save: function (next) { items = next.slice(); },
      };
    }
    var backend = store || mem();

    function emit(evt) { listeners.slice().forEach(function (fn) { try { fn(evt); } catch (e) {} }); }

    function prune(list, at) {
      // Drop programmes that ended over an hour ago; keep the rest newest-first capped.
      return list
        .filter(function (r) { return !r.end || r.end > at - 3600 * 1000; })
        .sort(function (a, b) { return a.start - b.start; })
        .slice(0, MAX_REMINDERS);
    }

    function add(input) {
      var reminder = normalize(input);
      var list = prune(backend.load(), now());
      var at = list.findIndex(function (r) { return r.id === reminder.id; });
      if (at >= 0) list[at] = reminder;
      else list.push(reminder);
      backend.save(prune(list, now()));
      emit({ type: 'added', reminder: reminder });
      return reminder;
    }

    function remove(id) {
      var list = backend.load().filter(function (r) { return r.id !== String(id); });
      backend.save(list);
      emit({ type: 'removed', id: String(id) });
    }

    function list() { return prune(backend.load(), now()); }

    /** Reminders whose notify time has passed and which have not fired yet. */
    function due(at) {
      var t = at === undefined ? now() : at;
      return list().filter(function (r) { return !r.firedAt && r.start - r.minutesBefore * 60000 <= t; });
    }

    /**
     * Fire due reminders through `onDue(reminder)`. Each fires once even if the
     * callback throws or the app restarts (fired ids persist with the list).
     */
    function check(onDue, at) {
      var t = at === undefined ? now() : at;
      var pending = due(t);
      if (!pending.length) return [];
      var list = backend.load();
      var fired = [];
      pending.forEach(function (r) {
        var idx = -1;
        for (var i = 0; i < list.length; i++) if (list[i].id === r.id) { idx = i; break; }
        if (idx < 0 || list[idx].firedAt) return;
        list[idx] = Object.assign({}, list[idx], { firedAt: t });
        try { if (typeof onDue === 'function') onDue(list[idx]); } catch (e) {}
        fired.push(list[idx]);
      });
      backend.save(prune(list, t));
      if (fired.length) emit({ type: 'fired', reminders: fired });
      return fired;
    }

    function clear() { backend.save([]); emit({ type: 'cleared' }); }

    function onChange(fn) { listeners.push(fn); }

    var api = {
      add: add, remove: remove, list: list, due: due, check: check, clear: clear, onChange: onChange,
      MAX_REMINDERS: MAX_REMINDERS,
    };
    Object.defineProperty(api, 'library', { enumerable: true, get: libId });
    return Object.freeze(api);
  }

  // Browser/app wiring: one live instance in localStorage, exposed as
  // window.__relayReminders. Reminders are keyed per provider library (like
  // shell/progress.js), so another playlist never fires them. Storage holds no
  // credentials — only channel ids, titles and times.
  var STORE_KEY = 'relay.reminders.v1';
  function currentLibrary() {
    var L = ROOT.__relayLive;
    return libraryOf(L && (L.libraryId || (L.playlist && (L.playlist.host || L.playlist.name))));
  }
  function readAll(storage) {
    try {
      var v = JSON.parse(storage.getItem(STORE_KEY) || '{}');
      return v && typeof v === 'object' ? v : {};
    } catch (e) { return {}; }
  }
  function install() {
    if (!ROOT.localStorage || ROOT.__relayReminders) return;
    var storage = ROOT.localStorage;
    var reminders = createReminders({
      library: currentLibrary,
      store: {
        load: function () {
          var all = readAll(storage), list = all[currentLibrary()];
          return Array.isArray(list) ? list : [];
        },
        save: function (list) {
          try {
            var all = readAll(storage);
            all[currentLibrary()] = list;
            storage.setItem(STORE_KEY, JSON.stringify(all));
          } catch (e) { /* storage full: reminders stay in memory only */ }
        },
      },
    });
    ROOT.__relayReminders = reminders;
    if (typeof ROOT.setInterval === 'function') {
      // Firing is event-driven: UI layers subscribe via onChange({ type: 'fired' })
      // and tune to the channel. Polling stays cheap (one list scan, no I/O).
      ROOT.setInterval(function () {
        try { reminders.check(); } catch (e) {}
      }, 30000);
    }
  }
  if (typeof ROOT.localStorage !== 'undefined') {
    if (typeof ROOT.document !== 'undefined') {
      if (ROOT.document.readyState === 'loading') ROOT.document.addEventListener('DOMContentLoaded', install);
      else install();
    } else install();
  }

  return { createReminders: createReminders, normalize: normalize };
});
