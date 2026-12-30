// Touch arithmetic of the iPhone player (no DOM). Full screen is the upright phone's picture turned a quarter
// clockwise, so down the phone is to the right in the picture.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RelayIosScrub = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  var NEAR_PX = 44, FINE_PX = 60, END_GAP_S = 1;
  function clamp(v, min, max) { return Math.max(min, Math.min(max, v)); }

  /** A point on the phone as a point in the box: { x, y, width, height } in the picture's own directions. */
  function toLocal(clientX, clientY, rect, isTurned) {
    if (!isTurned) return { x: clientX - rect.left, y: clientY - rect.top, width: rect.width, height: rect.height };
    return { x: clientY - rect.top, y: rect.left + rect.width - clientX, width: rect.height, height: rect.width };
  }
  /** The next position (0–1) after the finger moved dx along a bar while `away` px from it: finer when far. */
  function step(fraction, dx, width, away) {
    var slow = 1 + Math.max(0, away - NEAR_PX) / FINE_PX;
    return clamp(fraction + (width > 0 ? dx / width / slow : 0), 0, 1);
  }
  /** Where a jump lands in seconds, or null while the length is unknown. */
  function jump(from, direction, seconds, duration) { return duration > 0 ? clamp(from + direction * seconds, 0, Math.max(0, duration - END_GAP_S)) : null; }
  /** -1 for the left third (back), 1 for the right third (forward), 0 between them. */
  function side(x, width) { return x < width / 3 ? -1 : x > width * 2 / 3 ? 1 : 0; }
  return Object.freeze({ toLocal: toLocal, step: step, jump: jump, side: side, clamp: clamp });
});
