// Network policy for phones: "Download over Wi-Fi only" and "Data saver". Pure decisions only; the
// Capacitor Network plugin feeds the connection status in (shell/mobile-downloads.js), and this module
// says whether downloads may run and whether playback should prefer low bitrates.
//
// Status comes from @capacitor/network: { connected: boolean, connectionType: 'wifi' | 'cellular' |
// 'none' | 'unknown' }. Only 'cellular' is treated as metered: 'unknown' (e.g. Ethernet on a TV box,
// or a status not reported yet) must not hold downloads hostage.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RelayNetworkPolicy = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  var STORE_KEY = 'relay.mobile.network.v1';
  var DEFAULTS = Object.freeze({ wifiOnly: true, dataSaver: false });
  var TYPES = ['wifi', 'cellular', 'none', 'unknown'];
  var LABELS = Object.freeze({
    offline: 'Waiting for a connection',
    'wifi-only': 'Waiting for Wi-Fi',
    'data-saver': 'Waiting for Wi-Fi · Data saver',
  });

  /** Saved preferences (JSON text or object) with defaults for anything missing or malformed. */
  function readPrefs(saved) {
    var v = saved;
    if (typeof saved === 'string') { try { v = JSON.parse(saved); } catch (e) { v = null; } }
    if (!v || typeof v !== 'object') v = {};
    return {
      wifiOnly: typeof v.wifiOnly === 'boolean' ? v.wifiOnly : DEFAULTS.wifiOnly,
      dataSaver: typeof v.dataSaver === 'boolean' ? v.dataSaver : DEFAULTS.dataSaver,
    };
  }
  function withPref(prefs, key, value) {
    if (!Object.prototype.hasOwnProperty.call(DEFAULTS, key)) throw new Error('Unknown network preference: ' + key);
    var next = readPrefs(prefs);
    next[key] = !!value;
    return next;
  }

  /** A plugin status (or nothing yet) as { connected, type }. Unknown until the plugin answers. */
  function normalizeStatus(status) {
    if (!status || typeof status !== 'object') return { connected: true, type: 'unknown' };
    var type = TYPES.indexOf(status.connectionType) >= 0 ? status.connectionType : 'unknown';
    var connected = typeof status.connected === 'boolean' ? status.connected : type !== 'none';
    if (!connected) type = 'none';
    return { connected: connected, type: type };
  }
  function isMetered(status) { var s = normalizeStatus(status); return s.connected && s.type === 'cellular'; }

  /**
   * May a download run right now?
   * { allowed: true } or { allowed: false, reason: 'offline' | 'wifi-only' | 'data-saver', label }.
   */
  function downloadDecision(prefs, status) {
    var p = readPrefs(prefs), s = normalizeStatus(status);
    if (!s.connected) return { allowed: false, reason: 'offline', label: LABELS.offline };
    if (s.type === 'cellular' && p.wifiOnly) return { allowed: false, reason: 'wifi-only', label: LABELS['wifi-only'] };
    if (s.type === 'cellular' && p.dataSaver) return { allowed: false, reason: 'data-saver', label: LABELS['data-saver'] };
    return { allowed: true, reason: null, label: '' };
  }

  /** Playback hints: with Data saver on a metered network, prefer the lowest bitrate the source offers. */
  function playbackHints(prefs, status) {
    var p = readPrefs(prefs);
    return { lowBitrate: p.dataSaver && isMetered(status), dataSaver: p.dataSaver, metered: isMetered(status) };
  }

  /** Did a status change flip the download decision? (So the queue only reacts to real changes.) */
  function decisionChanged(prefs, before, after) {
    return downloadDecision(prefs, before).allowed !== downloadDecision(prefs, after).allowed;
  }

  return {
    STORE_KEY: STORE_KEY, DEFAULTS: DEFAULTS, LABELS: LABELS,
    readPrefs: readPrefs, withPref: withPref, normalizeStatus: normalizeStatus, isMetered: isMetered,
    downloadDecision: downloadDecision, playbackHints: playbackHints, decisionChanged: decisionChanged,
  };
});
