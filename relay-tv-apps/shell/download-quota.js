// Per-profile downloads quota on phones. Every download is tagged with the profile that started it
// (shell/profiles.js ids); its bytes are the real file size once finished (refreshed from the native
// file system by shell/mobile-downloads.js) or the bytes received so far. A profile with a quota cannot
// start new downloads once its downloads use that much space. Pure logic only.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RelayDownloadQuota = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  var STORE_KEY = 'relay.mobile.downloads.quota.v1';
  var GB = 1073741824;
  var DEFAULT_PROFILE = 'p1';
  // 0 = unlimited (the default).
  var CHOICES = Object.freeze([0, 2 * GB, 5 * GB, 10 * GB, 20 * GB]);

  function formatBytes(bytes) {
    var n = Math.max(0, Number(bytes) || 0), g = n / GB;
    if (g >= 10) return g.toFixed(0) + ' GB';
    if (g >= 1) return g.toFixed(1).replace(/\.0$/, '') + ' GB';
    return Math.round(n / 1048576) + ' MB';
  }
  function quotaLabel(quota) { return quota > 0 ? formatBytes(quota) : 'Unlimited'; }
  function validQuota(q) { return CHOICES.indexOf(Number(q)) >= 0 ? Number(q) : 0; }

  /** Saved quotas: { [profileId]: bytes }, unknown values dropped. */
  function readQuotas(saved) {
    var v = saved;
    if (typeof saved === 'string') { try { v = JSON.parse(saved); } catch (e) { v = null; } }
    var out = {};
    if (v && typeof v === 'object' && !Array.isArray(v)) Object.keys(v).forEach(function (id) { var q = validQuota(v[id]); if (q > 0) out[id] = q; });
    return out;
  }
  function quotaFor(quotas, profileId) { return readQuotas(quotas)[profileId || DEFAULT_PROFILE] || 0; }
  function withQuota(quotas, profileId, quota) {
    var next = readQuotas(quotas), q = validQuota(quota), id = profileId || DEFAULT_PROFILE;
    if (q > 0) next[id] = q; else delete next[id];
    return next;
  }
  /** The next choice after `quota` (Settings row cycles Unlimited → 2 → 5 → 10 → 20 GB → Unlimited). */
  function nextChoice(quota) { var i = CHOICES.indexOf(validQuota(quota)); return CHOICES[(i + 1) % CHOICES.length]; }

  /** Space one download takes: the file size when finished, otherwise what has been received. */
  function itemBytes(item) {
    if (!item) return 0;
    var size = Number(item.size) || 0, received = Number(item.received) || 0;
    return Math.max(0, item.state === 'done' ? (size || received) : received);
  }
  function ownerOf(item) { return item && typeof item.profile === 'string' && item.profile ? item.profile : DEFAULT_PROFILE; }
  /** { [profileId]: bytes } over all downloads. Items saved before profiles were tagged belong to the first profile. */
  function usageByProfile(items) {
    return (items || []).reduce(function (acc, item) {
      var id = ownerOf(item), out = Object.assign({}, acc);
      out[id] = (out[id] || 0) + itemBytes(item);
      return out;
    }, {});
  }

  /**
   * May `profileId` start a new download?
   * { allowed, used, quota, remaining, message } (message is empty when allowed).
   */
  function check(input) {
    var id = input && input.profileId || DEFAULT_PROFILE;
    var quota = validQuota(input && input.quota);
    var used = usageByProfile(input && input.items)[id] || 0;
    if (!quota) return { allowed: true, used: used, quota: 0, remaining: Infinity, message: '' };
    var remaining = Math.max(0, quota - used);
    if (used < quota) return { allowed: true, used: used, quota: quota, remaining: remaining, message: '' };
    var who = input && input.profileName ? input.profileName + '’s' : 'This profile’s';
    return { allowed: false, used: used, quota: quota, remaining: 0,
      message: who + ' downloads use ' + formatBytes(used) + ' of the ' + formatBytes(quota) + ' limit. Remove downloads or raise the limit in Settings ▸ Downloads.' };
  }

  return {
    STORE_KEY: STORE_KEY, GB: GB, CHOICES: CHOICES, DEFAULT_PROFILE: DEFAULT_PROFILE,
    formatBytes: formatBytes, quotaLabel: quotaLabel, readQuotas: readQuotas, quotaFor: quotaFor, withQuota: withQuota, nextChoice: nextChoice,
    itemBytes: itemBytes, ownerOf: ownerOf, usageByProfile: usageByProfile, check: check,
  };
});
