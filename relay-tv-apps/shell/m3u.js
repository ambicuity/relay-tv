// Generic M3U playlists: plain provider-agnostic `.m3u`/`.m3u8` files and links.
// Parses `#EXTM3U` / `#EXTINF` into the app's own catalog shape (the same fields
// shell/provider-client.js imports from Xtream), so a future import step can feed
// it through the existing validator, storage and live-data layers unchanged.
// Xtream `get.php` links keep using the Xtream client (they carry credentials);
// this parser is for M3U sources with direct stream URLs.
// Pure and fully unit-tested; no DOM, no network, no storage.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RelayM3u = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var MAX_ENTRIES = 50000;
  var UNCATEGORIZED = 'Uncategorized';

  function fail(message) { throw new Error(message); }

  /** Attribute string of an #EXTINF line: key="quoted value" or key=bare pairs. */
  function parseAttrs(text) {
    var attrs = Object.create(null);
    var re = /([\w-]+)\s*=\s*("([^"]*)"|([^\s"]+))/g, m;
    while ((m = re.exec(text))) attrs[m[1].toLowerCase()] = m[3] !== undefined ? m[3] : m[4];
    return attrs;
  }

  function cleanName(display, url) {
    var name = String(display || '').trim();
    if (name) return name;
    try {
      var path = String(url || '').split('?')[0].replace(/\/+$/, '');
      name = decodeURIComponent(path.slice(path.lastIndexOf('/') + 1));
    } catch (e) { name = ''; }
    return name || 'Untitled channel';
  }

  function groupName(attrs) {
    return String(attrs['group-title'] || '').trim() || UNCATEGORIZED;
  }

  /**
   * Parses M3U text into a catalog matching the Xtream import shape
   * (version/categories/counts/liveStreams/movies/series). `name` labels the
   * playlist. Throws on non-playlist input or playlists without entries.
   */
  function parseM3u(text, name) {
    var lines = String(text === undefined || text === null ? '' : text).split(/\r?\n/);
    var first = -1;
    for (var i = 0; i < lines.length; i++) {
      if (lines[i].trim()) { first = i; break; }
    }
    if (first < 0 || lines[first].trim().slice(0, 7).toUpperCase() !== '#EXTM3U') {
      fail('This is not an M3U playlist (it must start with #EXTM3U).');
    }
    var entries = [];
    for (var k = first + 1; k < lines.length && entries.length < MAX_ENTRIES; k++) {
      var line = lines[k].trim();
      if (!line || line[0] !== '#' || line.slice(0, 7).toUpperCase() !== '#EXTINF') continue;
      // The display name starts at the first comma outside quotes: group titles
      // themselves may contain commas ("News, Local").
      var body = line.slice(7), inQuotes = false, comma = -1;
      for (var c = 0; c < body.length; c++) {
        if (body[c] === '"') inQuotes = !inQuotes;
        else if (body[c] === ',' && !inQuotes) { comma = c; break; }
      }
      var attrs = parseAttrs(comma >= 0 ? body.slice(0, comma) : body);
      var display = comma >= 0 ? body.slice(comma + 1) : '';
      // The stream URL is the next non-empty, non-comment line.
      var url = '';
      while (++k < lines.length) {
        var candidate = lines[k].trim();
        if (!candidate) continue;
        if (candidate[0] === '#') continue;
        url = candidate;
        break;
      }
      if (!url) continue; // a trailing EXTINF without a URL carries no stream
      entries.push({ attrs: attrs, display: display, url: url });
    }
    if (!entries.length) fail('This M3U playlist has no playable entries.');
    if (entries.length >= MAX_ENTRIES) fail('This M3U playlist is too large to import.');
    var catIds = Object.create(null), liveCategories = [];
    entries.forEach(function (e) {
      var g = groupName(e.attrs);
      if (!catIds[g]) { catIds[g] = 'm3u-' + (liveCategories.length + 1); liveCategories.push({ id: catIds[g], name: g }); }
    });
    var liveStreams = entries.map(function (e, i) {
      return {
        id: i + 1,
        name: cleanName(e.display, e.url),
        cat: catIds[groupName(e.attrs)],
        icon: String(e.attrs['tvg-logo'] || ''),
        epg: String(e.attrs['tvg-id'] || ''),
        num: i + 1,
        url: e.url,
      };
    });
    return {
      version: 1,
      importedAt: new Date().toISOString(),
      playlist: { name: String(name || 'M3U Playlist'), host: 'm3u' },
      account: { status: 'Active', expires: null, maxConnections: 1, formats: ['ts'] },
      counts: { live: liveStreams.length, movies: 0, series: 0 },
      liveCategories: liveCategories,
      liveStreams: liveStreams,
      vodCategories: [],
      seriesCategories: [],
      movies: [],
      series: [],
    };
  }

  /** Playlists also list ordinary video files: those play like a movie, not as a broadcast stream. */
  function isVideoFile(url) { return /^[^?#]+\.(mp4|m4v|mov)(?=[?#]|$)/i.test(String(url || '')); }

  return { parseM3u: parseM3u, isVideoFile: isVideoFile, MAX_ENTRIES: MAX_ENTRIES };
});
