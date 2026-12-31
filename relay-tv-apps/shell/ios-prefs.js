// App settings of the iPhone front end that no other module keeps: one validated localStorage record.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else { root.RelayIosPrefs = factory(); root.__relayIosPrefs = root.RelayIosPrefs.create(root.localStorage); }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  var KEY = 'relay.phone.settings.v1', HOUR_MS = 3600 * 1000, MAX_ZAP_MS = 2000;
  var UPDATE_HOURS = { Never: Infinity, 'Every launch': 0, Daily: 24, 'Every 3 days': 72, Weekly: 168 };
  // The first choice is the default. A boolean stands for an on/off setting, a string for free text.
  var CHOICES = Object.freeze({
    theme: ['System', 'Light', 'Dark'], accent: ['Orange', 'Blue', 'Purple', 'Pink', 'Red', 'Yellow', 'Green', 'Graphite'], appIcon: ['Standard', 'Blue', 'Purple', 'Pink', 'Sunset', 'Green', 'Light', 'Night'], update: ['Daily', 'Every 3 days', 'Weekly', 'Every launch', 'Never'], launch: ['Home', 'Live TV', 'Series', 'Movies', 'Last watched channel'],
    epgStyle: ['Colorful', 'Greyscale'], streamFormat: ['Automatic', 'M3U8', 'TS'], captionStyle: ['Box', 'Outline'], audioLang: ['Automatic', 'English', 'French', 'Spanish', 'German', 'Italian', 'Portuguese', 'Arabic', 'Turkish', 'Russian', 'Hindi'],
  });
  var DEFAULTS = Object.freeze(Object.assign({ cleanNames: false, groupSimilar: false, epgAuto: true, nextButton: true, traktSync: true, zapDelay: 0, userAgent: '' }, Object.keys(CHOICES).reduce(function (all, k) { all[k] = CHOICES[k][0]; return all; }, {})));
  var AGENT = /^[\x20-\x7e]{0,200}$/;

  /** The value to store, or undefined when it is not allowed. */
  function valid(key, value) {
    if (CHOICES[key]) return CHOICES[key].indexOf(value) >= 0 ? value : undefined;
    if (key === 'zapDelay') return Number.isInteger(value) && value >= 0 && value <= MAX_ZAP_MS ? value : undefined;
    if (typeof DEFAULTS[key] === 'boolean') return typeof value === 'boolean' ? value : undefined;
    if (key === 'userAgent') { var text = String(value || '').trim(); return AGENT.test(text) ? text : undefined; }
    return undefined;
  }
  /** Whether a playlist loaded at `loadedAt` (ISO date) should be downloaded again. */
  function isStale(update, loadedAt, now) { var at = Date.parse(loadedAt || ''); return Number.isFinite(at) && update in UPDATE_HOURS && (now || Date.now()) - at > UPDATE_HOURS[update] * HOUR_MS; }

  function create(storage) {
    var listeners = [], state = DEFAULTS;
    try {
      var saved = JSON.parse(storage.getItem(KEY) || '{}') || {};
      state = Object.freeze(Object.keys(DEFAULTS).reduce(function (all, k) { var v = k in saved ? valid(k, saved[k]) : undefined; all[k] = v === undefined ? DEFAULTS[k] : v; return all; }, {}));
    } catch (e) { state = DEFAULTS; }
    return Object.freeze({
      get: function (key) { return state[key]; },
      set: function (key, value) {
        var next = valid(key, value), patch = {}; if (next === undefined || next === state[key]) return state[key];
        patch[key] = next; state = Object.freeze(Object.assign({}, state, patch));
        try { storage.setItem(KEY, JSON.stringify(state)); } catch (e) { if (typeof console !== 'undefined') console.warn('[relay-ios] could not save this setting', e && e.message); }
        listeners.slice().forEach(function (fn) { fn(key); });
        return next;
      },
      onChange: function (fn) { listeners.push(fn); },
    });
  }
  return Object.freeze({ create: create, isStale: isStale, KEY: KEY, CHOICES: CHOICES, DEFAULTS: DEFAULTS });
});
