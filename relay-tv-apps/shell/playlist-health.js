// Playlist health: one summary for the Playlists ▸ Connection screen — account
// status and expiry, per-kind counts, last refresh and storage use. The data
// already exists across shell/account-status.js, shell/live-data.js and
// shell/storage.js; this module only shapes it into rows, so the design's
// settings screen (or a future health card) can render it without new plumbing.
// Pure and fully unit-tested; the live snapshot reads globals defensively.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RelayPlaylistHealth = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function text(v, fallback) {
    var s = String(v === undefined || v === null ? '' : v).trim();
    return s || fallback;
  }

  /**
   * Shapes raw inputs into health rows. Every field is optional: unknown values
   * render as an em dash rather than failing the screen.
   * input: { account, playlistName, countsLine, refreshedAgo, storageSizes }
   * account: { status, expires, trial, expired, problem, message }
   */
  function summarize(input) {
    input = input || {};
    var account = input.account || {};
    var rows = [];
    rows.push({ id: 'playlist', label: 'Playlist', value: text(input.playlistName, '—'), tone: 'neutral' });
    var statusValue = text(account.status, account.expired ? 'Expired' : 'Active');
    var statusTone = account.expired || account.problem ? 'bad' : 'good';
    rows.push({ id: 'status', label: 'Account status', value: statusValue, tone: statusTone });
    var expiry = account.expires ? new Date(account.expires) : null;
    var expiryValid = expiry && !isNaN(expiry.getTime());
    rows.push({
      id: 'expires', label: account.trial ? 'Trial ends' : 'Expires',
      value: expiryValid ? expiry.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '—',
      tone: account.expired ? 'bad' : 'neutral',
    });
    rows.push({ id: 'counts', label: 'Library', value: text(input.countsLine, '—'), tone: 'neutral' });
    rows.push({ id: 'refreshed', label: 'Last refresh', value: text(input.refreshedAgo, '—'), tone: 'neutral' });
    var sizes = input.storageSizes || {};
    ['cache', 'guide', 'metadata'].forEach(function (key) {
      var label = key === 'cache' ? 'Temporary files' : key === 'guide' ? 'TV guide data' : 'Series details';
      rows.push({ id: 'storage-' + key, label: label, value: text(sizes[key], '—'), tone: 'neutral' });
    });
    var needsAttention = !!(account.expired || account.problem);
    var headline = needsAttention
      ? text(account.message, 'This playlist needs attention.')
      : 'This playlist is healthy.';
    return { rows: rows, headline: headline, needsAttention: needsAttention };
  }

  /** Reads the live app state; safe to call before the catalog loads. */
  function snapshot() {
    var live = (typeof window !== 'undefined' && window.__relayLive) || null;
    var account = null;
    try { account = (typeof window !== 'undefined' && window.__relayAccount) ? window.__relayAccount.get() : null; } catch (e) { account = null; }
    var sizes = {};
    try {
      var storage = (typeof window !== 'undefined' && window.__relayStorage) || null;
      if (storage && storage.sizes) sizes = { cache: storage.sizes.cache, guide: storage.sizes.guide, metadata: storage.sizes.metadata };
    } catch (e) {}
    return summarize({
      account: account,
      playlistName: live && live.playlist && live.playlist.name,
      countsLine: live && live.countsLine,
      refreshedAgo: live && live.importedAgo,
      storageSizes: sizes,
    });
  }

  return { summarize: summarize, snapshot: snapshot };
});
