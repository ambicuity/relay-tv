// Settings rows for features the designs never drew. A yes/no setting is a switch and a setting with
// several values opens the list of them: a row that quietly changes its own value looks broken.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(root);
  else root.RelaySettingRows = factory(root);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';
  // The phone design's switch, for callers without a design instance at hand.
  function phoneSwitch(isOn) { return { swBg: isOn ? '#34c759' : '#e9e9eb', knobX: isOn ? '20px' : '0px' }; }
  /** The fields that make a row a switch. `run(next)` gets the new state; `look` is the design's own sw(). */
  function toggle(isOn, run, look) {
    var flip = function () { run(!isOn); };
    return Object.assign({ isToggle: true, isOn: !!isOn, click: flip, toggle: function (e) { if (e && e.stopPropagation) e.stopPropagation(); flip(); } }, (look || phoneSwitch)(!!isOn));
  }
  /** Opens the values of a setting in a sheet: options are { label, value, detail }. */
  function choose(title, options, current, onPick) {
    root.__relayDropdown.open({ style: 'sheet', title: title, options: options, current: current, onPick: function (value) { if (value !== current) onPick(value); } });
  }
  return Object.freeze({ toggle: toggle, choose: choose });
});
