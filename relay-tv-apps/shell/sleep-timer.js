// Sleep timer: stop playback after N minutes ("stop at end of episode" for night
// viewing). Pure state machine plus player wiring: on expiry the player stops,
// so a single-connection account releases its stream slot. Emits changes for UI.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RelaySleepTimer = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // The factory closes over the call site, not the IIFE parameter above.
  var ROOT = typeof globalThis !== 'undefined' ? globalThis : this;

  var PRESETS = [15, 30, 45, 60, 90, 120];
  var END_OF_EPISODE = -1; // sentinel choice: stop when the current title ends

  function createSleepTimer(options) {
    options = options || {};
    var now = options.now || Date.now;
    var listeners = [];
    var endsAt = 0; // 0 = off; Infinity = armed for end-of-episode
    var startedAt = 0, minutes = 0;

    function emit() {
      var s = snapshot();
      listeners.slice().forEach(function (fn) { try { fn(s); } catch (e) {} });
    }

    function set(mins) {
      var m = Number(mins);
      if (m === END_OF_EPISODE) {
        endsAt = Infinity; startedAt = now(); minutes = END_OF_EPISODE;
      } else {
        if (!Number.isFinite(m) || m <= 0) throw new Error('A positive number of minutes is required.');
        if (m > 480) m = 480;
        startedAt = now(); endsAt = startedAt + Math.round(m * 60000); minutes = m;
      }
      emit();
      return snapshot();
    }

    function cancel() {
      endsAt = 0; startedAt = 0; minutes = 0;
      emit();
      return snapshot();
    }

    function remaining(at) {
      if (!endsAt) return 0;
      if (endsAt === Infinity) return Infinity;
      return Math.max(0, endsAt - (at === undefined ? now() : at));
    }

    function snapshot(at) {
      var left = remaining(at);
      return {
        active: !!endsAt,
        endOfEpisode: endsAt === Infinity,
        minutes: minutes,
        endsAt: endsAt === Infinity ? 0 : endsAt,
        remainingMs: left,
        remainingLabel: endsAt === Infinity ? 'End of episode'
          : endsAt ? label(left) : '',
      };
    }

    function label(ms) {
      var s = Math.ceil(ms / 1000);
      var h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
      function pad(n) { return (n < 10 ? '0' : '') + n; }
      return h ? h + ':' + pad(m) + ':' + pad(sec) : m + ':' + pad(sec);
    }

    /**
     * Poll entry: call on tick and on title end. Returns true when the timer
     * fired (caller stops playback). `ended` signals the current title ended.
     */
    function poll(at, ended) {
      if (!endsAt) return false;
      var t = at === undefined ? now() : at;
      if (endsAt === Infinity ? !ended : t < endsAt) return false;
      cancel();
      return true;
    }

    function onChange(fn) { listeners.push(fn); }

    return Object.freeze({
      set: set, cancel: cancel, remaining: remaining, snapshot: snapshot, poll: poll, onChange: onChange,
      PRESETS: PRESETS, END_OF_EPISODE: END_OF_EPISODE,
    });
  }

  // App wiring: one timer driving window.__relayPlayer. stop() releases the
  // provider connection; the design keeps its screen state. Listens for title
  // ends through the player's event bus for the end-of-episode choice.
  function install() {
    if (ROOT.__relaySleepTimer) return;
    var timer = createSleepTimer();
    ROOT.__relaySleepTimer = timer;
    function player() { return ROOT.__relayPlayer; }
    if (typeof ROOT.setInterval === 'function') {
      ROOT.setInterval(function () {
        try {
          if (timer.poll() && player() && typeof player().stop === 'function') player().stop();
        } catch (e) {}
      }, 5000);
    }
    var tries = 0;
    var wait = typeof ROOT.setInterval === 'function' ? ROOT.setInterval(function () {
      try {
        var p = player();
        if (p && typeof p.on === 'function') {
          p.on('ended', function () {
            try {
              if (timer.poll(undefined, true) && typeof p.stop === 'function') p.stop();
            } catch (e) {}
          });
          ROOT.clearInterval(wait);
        } else if (++tries > 120) ROOT.clearInterval(wait);
      } catch (e) {}
    }, 1000) : null;
    void wait;
  }
  if (typeof ROOT.document !== 'undefined') {
    if (ROOT.document.readyState === 'loading') ROOT.document.addEventListener('DOMContentLoaded', install);
    else install();
  }

  return { createSleepTimer: createSleepTimer };
});
