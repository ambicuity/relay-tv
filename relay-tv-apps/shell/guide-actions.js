// TV Guide actions on the desktop design (macOS, Windows, Android TV): the programme panel's own
// "Remind Me" button (a no-op in the design) and "● Record" button now drive the shell's reminder
// list (shell/reminders.js) and DVR schedule (shell/dvr-timers.js). A due reminder raises the
// design's own alert with a "Watch Now" button (plus a system notification when the window is in
// the background), so nothing new is drawn. Recording needs the desktop capture engine
// (window.relayShell.dvr); without it the Record button explains that recording is unavailable.
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.RelayGuideActions = api; api.start(); }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var MIN_MS = 60000;
  var CHECK_MS = 15000;
  var REMIND_LABEL = 'Remind Me', REMINDED_LABEL = '✓ Reminder Set';
  var RECORD_LABEL = '● Record', RECORDED_LABEL = '✓ Scheduled';

  // Epoch ms of a programme minute (the design's guide is minutes since today's midnight).
  function epochOf(minuteOfDay, nowMs) {
    var d = new Date(nowMs);
    d.setHours(0, 0, 0, 0);
    return d.getTime() + Math.round(Number(minuteOfDay) || 0) * MIN_MS;
  }
  function channelKey(c) { return String(c && (c.sid !== undefined && c.sid !== null && c.sid !== '' ? c.sid : c.code || c.i)); }

  // A real programme for a channel's guide slot, or null for "No guide data" filler blocks.
  function programme(c, pi, nowMs) {
    var p = c && Array.isArray(c.ps) ? c.ps[pi] : null;
    if (!p || p.filler || p.noTime || !p.title || p.title === 'No guide data') return null;
    return { channelSid: channelKey(c), channelName: String(c.name || ''), channelIndex: c.i, title: String(p.title), start: epochOf(p.st, nowMs), end: epochOf(p.en, nowMs) };
  }
  // The programme on now (for the channel context menu's "Record …").
  function current(c, nowMs) {
    if (!c || !Array.isArray(c.ps)) return null;
    var m = new Date(nowMs).getHours() * 60 + new Date(nowMs).getMinutes();
    for (var i = 0; i < c.ps.length; i++) if (c.ps[i].st <= m && c.ps[i].en > m) return programme(c, i, nowMs);
    return null;
  }
  function reminderId(prog) { return prog.channelSid + '@' + prog.start; }
  function hasReminder(list, prog) { return (list || []).some(function (r) { return r.id === reminderId(prog); }); }
  function hasTimer(list, prog) { return (list || []).some(function (t) { return t.channelSid === prog.channelSid && t.start <= prog.start && t.end >= prog.end; }); }
  function fmtTime(ms) { return new Date(ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }); }

  /** Rewrites the design's programme-panel actions ({ label, run }) with working ones. */
  function patchActions(actions, prog, handlers) {
    if (!Array.isArray(actions) || !prog) return actions;
    return actions.map(function (a) {
      if (!a || typeof a.label !== 'string') return a;
      if (a.label === REMIND_LABEL || a.label === REMINDED_LABEL) {
        var on = handlers.isReminded(prog);
        return Object.assign({}, a, { label: on ? REMINDED_LABEL : REMIND_LABEL, run: function () { handlers.toggleReminder(prog); } });
      }
      if (a.label === RECORD_LABEL || a.label === RECORDED_LABEL) {
        var rec = handlers.isRecorded(prog);
        return Object.assign({}, a, { label: rec ? RECORDED_LABEL : RECORD_LABEL, run: function () { handlers.toggleRecording(prog); } });
      }
      return a;
    });
  }

  // ---- app wiring ------------------------------------------------------------------------------
  function install(c) {
    if (!c || c.__relayGuideActions) return !!c;
    var R = window.__relayReminders, T = window.__relayDvrTimers;
    if (!R || !T) return false;
    c.__relayGuideActions = true;
    var now = function () { return Date.now(); };
    var dvr = function () { return window.relayShell && window.relayShell.dvr; };
    var channels = function () { var L = window.__relayLive; return (L && L.allChannels) || (L && L.channels) || []; };

    function toggleReminder(prog) {
      if (hasReminder(R.list(), prog)) { R.remove(reminderId(prog)); c.flash('Reminder removed'); return; }
      if (prog.start <= now()) { c.flash('“' + prog.title + '” has already started'); return; }
      try {
        R.add({ channelSid: prog.channelSid, channelName: prog.channelName, title: prog.title, start: prog.start, end: prog.end, minutesBefore: 2 });
        c.flash('Reminder set for ' + fmtTime(prog.start));
      } catch (err) { c.flash(err.message || 'The reminder could not be set'); }
    }
    function scheduleRecording(prog) {
      var timer = { kind: 'once', channelSid: prog.channelSid, channelName: prog.channelName, title: prog.title, start: Math.max(prog.start, now()), end: prog.end };
      var clash = T.conflicts(Object.assign({ id: timer.channelSid + '@' + timer.start }, timer));
      var add = function () {
        try { T.add(timer); c.flash('Recording scheduled: ' + prog.title); } catch (err) { c.confirm('Recording not scheduled', err.message || 'The recording could not be scheduled.', 'OK', function () {}); }
      };
      if (!clash.length) return add();
      c.confirm('Recording conflict', '“' + prog.title + '” overlaps “' + clash[0].timer.title + '”. Your provider may allow only one stream at a time, so one of them can fail.', 'Record Anyway', add);
    }
    function toggleRecording(prog) {
      if (!dvr()) return c.confirm('Recording unavailable', 'Recording needs the Relay desktop app on a Mac or Windows PC. Nothing has been scheduled.', 'OK', function () {});
      if (prog.end <= now()) return c.flash('“' + prog.title + '” has already ended');
      var existing = T.list().filter(function (t) { return t.channelSid === prog.channelSid && t.start <= prog.start + MIN_MS && t.end >= prog.end - MIN_MS; })[0];
      if (existing) { T.remove(existing.id); return c.flash('Recording cancelled'); }
      scheduleRecording(prog);
    }
    var handlers = {
      isReminded: function (prog) { return hasReminder(R.list(), prog); },
      isRecorded: function (prog) { return hasTimer(T.list(), prog); },
      toggleReminder: toggleReminder, toggleRecording: toggleRecording,
    };

    // The programme panel: the design builds gSel from state.gSel = { ch, pi }.
    var render = c.renderVals.bind(c);
    c.renderVals = function () {
      var values = render();
      var sel = c.state.gSel, list = channels();
      if (sel && values.gSel && Array.isArray(values.gSel.actions)) {
        var ch = list.filter(function (x) { return x.i === sel.ch; })[0] || list[sel.ch];
        var prog = programme(ch, sel.pi, now());
        if (prog) values.gSel = Object.assign({}, values.gSel, { actions: patchActions(values.gSel.actions, prog, handlers) });
      }
      return values;
    };
    // The channel context menu's "Record “Now”" records the programme on now.
    var ctxChannel = c.ctxChannel.bind(c);
    c.ctxChannel = function (ch) {
      var open = ctxChannel(ch);
      return function (e) {
        var menuAt = c.menuAt;
        c.menuAt = function (x, y, items, minW) {
          c.menuAt = menuAt;
          var prog = current(ch, now());
          var next = items.map(function (it) { return it && /^Record /.test(it.label || '') && prog ? Object.assign({}, it, { label: (handlers.isRecorded(prog) ? 'Cancel Recording “' : 'Record “') + prog.title + '”', run: function () { toggleRecording(prog); } }) : it; });
          return menuAt.call(c, x, y, next, minW);
        };
        try { return open(e); } finally { c.menuAt = menuAt; }
      };
    };
    // Any other design path to record() (keyboard shortcut, player) records what is on now.
    var designRecord = c.record;
    c.record = function (title) {
      if (!window.__relayLive || !window.__relayLive.playlist) return designRecord.apply(c, arguments); // demo: the design's own prompt
      var ch = channels().filter(function (x) { return x.now === title; })[0];
      var prog = ch && current(ch, now());
      if (!prog) return c.confirm('Nothing to record', 'Choose a programme with guide data in the TV Guide, then press Record.', 'OK', function () {});
      toggleRecording(prog);
    };

    // Tune-in: a due reminder opens the design's alert; Watch Now tunes the channel.
    function notify(r) {
      var ch = channels().filter(function (x) { return channelKey(x) === r.channelSid; })[0];
      var when = r.start > now() ? 'starts at ' + fmtTime(r.start) : 'has started';
      c.confirm('“' + r.title + '” ' + when, (r.channelName || 'Your channel') + (ch ? ' · Channel ' + ch.num : ''), ch ? 'Watch Now' : 'OK', function () { if (ch) c.playChannel(ch.i); });
      try {
        if (typeof Notification === 'function' && document.hidden && Notification.permission === 'granted') new Notification('Starting soon: ' + r.title, { body: (r.channelName || '') + ' · ' + when, silent: false });
      } catch (e) { /* notifications are optional */ }
    }
    function tick() { try { R.check(notify); } catch (e) { console.warn('[relay-guide] reminder check failed', e && e.message); } }
    setInterval(tick, CHECK_MS);
    tick();
    try { if (typeof Notification === 'function' && Notification.permission === 'default' && Notification.requestPermission) Notification.requestPermission().catch(function () {}); } catch (e) {}
    R.onChange(function () { c.setState({}); });
    T.onChange(function () { c.setState({}); });
    return true;
  }

  function start() {
    if (typeof window === 'undefined') return;
    var tries = 0;
    var timer = setInterval(function () {
      var c = window.__relayDesign && window.__relayDesign.findRoot(function (l) { return typeof l.guideRow === 'function' && typeof l.ctxChannel === 'function'; });
      // Wrap on top of shell/desktop-features.js where it runs (Electron, Android TV).
      var featuresRun = !!window.__relayPinWindow || !!(window.relayShell && window.relayShell.kind === 'electron');
      if (c && featuresRun && !c.__relayDesktopFeatures) c = null;
      if (install(c) || ++tries > 400) clearInterval(timer);
    }, 50);
  }

  return { start: start, epochOf: epochOf, programme: programme, current: current, patchActions: patchActions, hasReminder: hasReminder, hasTimer: hasTimer, reminderId: reminderId };
});
