// The phone design's Settings contain prototype content: a paid plan, invented cache sizes and a device
// id, recording servers "found" on the network, and links that do nothing. Once a playlist is connected
// only what this version really does is listed. App Review rejects placeholder content and dead links.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RelayMobileSettings = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  var REAL_INTERFACE_ROWS = ['Home sections', 'List', 'Grid'];
  var REAL_ADVANCED_ROWS = ['User interface', 'EPG'];
  var VIDEO_PAGE = 'Video player';
  var VLC_SOURCE = 'https://code.videolan.org/videolan/VLCKit', VLC_LICENSE = 'https://www.gnu.org/licenses/old-licenses/lgpl-2.1.html';
  var UNAVAILABLE = ['General', 'Video player', 'Backup', 'DVR server', 'Logs', 'Manage categories'];
  var REAL_SUPPORT_ROWS = ['Help', 'What’s New', 'Acknowledgements', 'Terms and Conditions'];

  function keepRows(group, labels) { return Object.assign({}, group, { rows: group.rows.filter(function (r) { return labels.indexOf(r.label) !== -1; }) }); }
  function httpsUrl(value) { return /^https:\/\/[^\s]+$/i.test(String(value || '')) ? String(value) : ''; }

  /**
   * groups: the design's groups for `sub` (null = the main list).
   * env: { config, row(label, icon, extra), open(url), video: the Video player page's groups (none: no page), engine: the second engine's name, vpn: false when this app cannot open a tunnel }
   */
  function apply(groups, sub, env) {
    var row = env.row, config = env.config || {};
    var info = function (label, icon, hint) { return row(label, icon, { hint: hint }); };
    var web = function (label, icon, url) { return httpsUrl(url) ? [row(label, icon, { isLink: true, click: function () { env.open(httpsUrl(url)); } })] : []; };
    if (!sub) return groups.filter(function (g) { return g.title !== 'Subscription' && !(g.title === 'Network' && env.vpn === false); }).map(function (g) {
      if (g.title === 'Advanced') return keepRows(g, REAL_ADVANCED_ROWS.concat(env.video && env.video.length ? [VIDEO_PAGE] : []));
      if (g.title === 'Support') return Object.assign(keepRows(g, REAL_SUPPORT_ROWS), { footer: 'Relay TV ' + (config.version || '') });
      return g;
    });
    if (sub === 'User interface') return groups.map(function (g) { return keepRows(g, REAL_INTERFACE_ROWS); }).filter(function (g) { return g.rows.length; });
    if (sub === VIDEO_PAGE && env.video && env.video.length) return env.video;
    if (UNAVAILABLE.indexOf(sub) !== -1) return [{ footer: sub + ' is not available in this version.', rows: [] }];
    if (sub === 'Help') return [
      { title: 'Playlists', rows: [info('Add a playlist', 'list', 'Use your provider’s server, username and password, an M3U link, or your own Plex, Jellyfin or Emby server.'), info('Refresh', 'refresh-cw', 'Open your playlist in Settings and choose Refresh now.')] },
      { title: 'Watching', rows: [info('The TV Guide is empty', 'calendar-range', 'Guide data comes from your provider. You can add an XMLTV source in Settings ▸ EPG.'), info('A stream does not play', 'circle-alert', 'Check your connection and that your account is active. Some file types, such as MKV, cannot be played on every device.')] },
    ].concat(web('Contact support', 'mail', config.supportUrl).map(function (r) { return { rows: [r] }; }));
    if (sub === 'What’s New') return [{ title: 'Version ' + (config.version || ''), rows: [info('Your own playlists', 'list', 'Live TV with guide, movies and series.'), info('Downloads', 'download', 'Watch movies and episodes offline.'), info('Profiles', 'users', 'Favorites and progress for each person.')] }];
    if (sub === 'Acknowledgements') return [
      { title: 'Open source', rows: ['Capacitor — MIT'].concat(env.engine === 'Media3' ? ['AndroidX Media3 — Apache 2.0'] : [], [ 'React — MIT', 'Babel — MIT', 'mpegts.js — Apache 2.0', 'jsQR — Apache 2.0', 'qrcode-generator — MIT', 'Lucide Icons — ISC']).map(function (t) { return row(t, ''); }) },
      env.engine === 'VLC' ? { title: 'VLC', footer: 'This app uses MobileVLCKit by VideoLAN under the GNU Lesser General Public License 2.1, unchanged and as a separate library. You may replace it with your own build.', rows: [row('License text', 'scroll-text', { isLink: true, click: function () { env.open(VLC_LICENSE); } })].concat(web('Source code', 'external-link', VLC_SOURCE)) } : null,
      { title: 'Data', footer: 'This product uses the TMDB API but is not endorsed or certified by TMDB.', rows: ['TMDB', 'OpenSubtitles', 'SubSource', 'Trakt'].map(function (t) { return row(t, ''); }) },
    ].filter(Boolean);
    if (sub === 'Terms and Conditions') return [
      { title: 'Your content', footer: 'Relay is a media player. It does not provide any content. You are responsible for the playlists you add and for having the rights to view them.', rows: web('Terms of use', 'scroll-text', config.termsUrl) },
      { title: 'Your data', footer: 'Your playlist login and library are stored on this device. Relay contacts your provider, and any guide sources you add, and sends titles to TMDB, OpenSubtitles, SubSource and Trakt to show details, find subtitles and track what you watch. Only if you use them: trailers load from YouTube, ' + (env.vpn === false ? '' : 'a VPN sign-in goes to that VPN service, ') + 'and Send to TV copies your playlist login to that TV.', rows: web('Privacy policy', 'shield', config.privacyUrl) },
    ];
    return groups;
  }

  /** Recordings need a server this version cannot connect to; Reload and the category locks were mock-ups. */
  function menuItems(items, refresh) {
    return items.filter(function (i) { return ['Recordings', 'Manage categories', 'Hide locked', 'Show locked'].indexOf(i.label) === -1; })
      .map(function (i) { return i.label === 'Reload playlist' ? Object.assign({}, i, { run: refresh }) : i; });
  }

  /** The live player's button row: phones cannot record. */
  function playerButtons(buttons) { return buttons.filter(function (b) { return b.label !== 'Record' && b.label !== 'Recording'; }); }

  /** The Playlist page: an M3U link or a media server has no provider account to report on. */
  function playlistPage(groups, account) {
    if (!account || !account.typeLabel) return groups;
    return groups.filter(function (g) { return g.title !== 'Account'; }).map(function (g) {
      // A media server brings movies and series only.
      var shown = account.typeLabel === 'M3U' ? g.rows : g.rows.filter(function (r) { return r.label !== 'Live TV' && r.label !== 'TV Guide'; });
      return Object.assign({}, g, { rows: shown.map(function (r) { return r.label === 'Type' ? Object.assign({}, r, { value: account.typeLabel }) : r; }) });
    });
  }

  return Object.freeze({ apply: apply, menuItems: menuItems, playerButtons: playerButtons, playlistPage: playlistPage });
});
