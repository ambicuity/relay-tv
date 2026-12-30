// Settings ▸ Video player on every platform: the video engines this device has, and matching the screen's
// refresh rate. Each settings file turns these descriptions into its own rows.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(); else root.RelayVideoSettings = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  /** The engines to choose from; empty where there is only one. */
  function engines(win) {
    var N = win.__relayNativeVideo, isDesktop = !!(win.relayShell && win.relayShell.kind === 'electron');
    if (isDesktop) return [
      { id: 'auto', label: 'Automatic', hint: 'Plays directly and converts only what needs it' },
      { id: 'direct', label: 'Direct', hint: 'Never converts. Lightest on the computer; some files will not play' },
      { id: 'convert', label: 'FFmpeg', hint: 'Converts every video. For streams that stutter or show errors; uses more power' },
    ];
    if (!N || !N.available()) return [];
    var system = N.name === 'VLC' ? 'Apple' : 'Android WebView';
    return [
      { id: 'auto', label: 'Automatic', hint: 'The system player, then ' + N.name + ' when a video does not open' },
      { id: 'system', label: 'System player', hint: system + ' plays everything' },
      { id: 'native', label: N.name, hint: N.name === 'VLC' ? 'Plays more kinds of files. No AirPlay' : 'Android’s own video player. Plays more kinds of files' },
    ];
  }
  /** The choice in force: one another device made (a restored backup) counts as Automatic here. */
  function current(win, list) { var id = win.__relayPlayerPrefs ? win.__relayPlayerPrefs.get().engine : 'auto'; return list.some(function (e) { return e.id === id; }) ? id : 'auto'; }
  function hasRate(win) { return !!win.__relayFrameRate && win.__relayFrameRate.available(); }
  function rateHint(win) { return win.relayShell && win.relayShell.kind === 'electron' ? 'In full screen, changes the screen’s refresh rate to suit the video. The picture may go black for a moment' : 'Changes the screen’s refresh rate to suit the video. The picture may go black for a moment'; }
  /**
   * Settings groups. make.radio({ label, hint, isOn, click }) and make.toggle({ label, icon, hint, isOn, click })
   * return the platform's rows; `changed` runs after a choice.
   */
  function groups(win, make, changed) {
    var list = engines(win), chosen = current(win, list), out = [];
    var set = function (patch) { win.__relayPlayerPrefs.set(patch); changed(); };
    if (list.length) out.push({ title: 'Video engine', footer: 'Applies to the next video you open.', rows: list.map(function (e) { return make.radio({ label: e.label, hint: e.hint, isOn: e.id === chosen, click: function () { set({ engine: e.id }); } }); }) });
    if (hasRate(win)) { var on = win.__relayPlayerPrefs.get().matchRate; out.push({ title: 'Screen', rows: [make.toggle({ label: 'Match refresh rate', icon: 'gauge', hint: rateHint(win), isOn: on, click: function () { set({ matchRate: !on }); } })] }); }
    return out;
  }
  return Object.freeze({ engines: engines, current: current, groups: groups });
});
