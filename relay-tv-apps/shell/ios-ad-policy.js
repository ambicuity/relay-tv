// When the iPhone app may show ads, and when it may ask for a rating. Pure rules, no page and no plugin:
// shell/ios-ads.js applies them. Full-screen ads follow a natural pause and keep their distance (Google's
// placement rules); nobody who paid, earned a free hour, or uses a children's profile sees any.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RelayAdPolicy = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  var MINUTE = 60 * 1000, DAY = 24 * 60 * MINUTE;
  var FULL_GAP = 4 * MINUTE, FREE_FOR = 60 * MINUTE, AWAY = 5 * MINUTE, GOOD_VIDEO = MINUTE, TITLES = 4, QUIET_LAUNCHES = 1, OPEN_FROM_LAUNCH = 3;
  var RATE_VIDEOS = 3, RATE_AFTER = 3 * DAY, RATE_GAP = 120 * DAY; // Apple shows the question at most three times a year
  var EMPTY = Object.freeze({ launches: 0, firstAt: 0, fullAt: 0, freeUntil: 0, goodVideos: 0, ratedAt: 0, ratedVersion: '' });

  function parse(text) {
    var saved = null; try { saved = JSON.parse(text || 'null'); } catch (e) { saved = null; }
    if (!saved || typeof saved !== 'object') saved = {};
    return Object.freeze(Object.keys(EMPTY).reduce(function (all, k) {
      var v = saved[k], ok = k === 'ratedVersion' ? typeof v === 'string' : Number.isFinite(v) && v >= 0; all[k] = ok ? v : EMPTY[k]; return all;
    }, {}));
  }
  function isFree(state, now) { return state.freeUntil > now && state.freeUntil - now <= FREE_FOR; }
  function isServed(who) { return !who.owned && !who.isKids && !isFree(who.state, who.now); }
  function canInterrupt(state, now) { return state.launches > QUIET_LAUNCHES && Math.abs(now - state.fullAt) >= FULL_GAP; }
  function isGoodVideo(watchedMs) { return watchedMs >= GOOD_VIDEO; }
  function afterVideo(state, watchedMs, now) { return isGoodVideo(watchedMs) && canInterrupt(state, now); }
  function afterTitles(state, closed, now) { return closed >= TITLES && canInterrupt(state, now); }
  /** awayMs: how long the app was in the background; Infinity for a fresh start. */
  function onOpen(state, awayMs, now) { return (awayMs === Infinity ? state.launches >= OPEN_FROM_LAUNCH : awayMs >= AWAY) && canInterrupt(state, now); }
  function canAskRating(state, version, now) {
    return state.goodVideos >= RATE_VIDEOS && now - state.firstAt >= RATE_AFTER && state.ratedVersion !== version && now - state.ratedAt >= RATE_GAP;
  }
  return Object.freeze({ EMPTY: EMPTY, FREE_FOR: FREE_FOR, parse: parse, isFree: isFree, isServed: isServed, canInterrupt: canInterrupt, isGoodVideo: isGoodVideo, afterVideo: afterVideo, afterTitles: afterTitles, onOpen: onOpen, canAskRating: canAskRating });
});
