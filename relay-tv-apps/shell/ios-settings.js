// Settings on the iPhone: the list and pages in the app's own order. Every row does something in this
// version; services without support here (VPN tunnel, recording server, purchases, media servers) have no row.
(function () {
  'use strict';
  var CATEGORY_PAGES = { 'Live TV categories': 'live', 'Series categories': 'series', 'Movie categories': 'movies' };
  var TITLES = { 'What’s New': 'Changelog', 'Watch tracking': 'Trakt', 'Subtitle provider': 'Subtitles and metadata', 'User interface': 'User interface', 'Video player': 'Video player', Backup: 'Backup', EPG: 'EPG', General: 'General', Playlist: '' };

  function UI() { return window.__relayIosUI; }
  function row(label, icon, extra) { return Object.assign({ label: label, icon: icon ? UI().icon(icon) : '', iconBg: 'var(--ix-tile)', iconFg: 'var(--ix-accent)' }, extra); }
  function link(label, icon, run, extra) { return row(label, icon, Object.assign({ isLink: true, click: run }, extra)); }
  function toggle(label, icon, on, run, hint) {
    return row(label, icon, { hint: hint, isToggle: true, swBg: on ? '#34c759' : '#c4c4c6', knobX: on ? '20px' : '0px', click: run, toggle: function (e) { e.stopPropagation(); run(); } });
  }
  function group(groups, title) { return groups.filter(function (g) { return g.title === title; })[0]; }
  function rowsOf(groups, title) { var g = group(groups, title); return g ? g.rows : []; }
  function groupWith(groups, label) { return groups.filter(function (g) { return g.rows.some(function (r) { return r.label === label; }); })[0]; }

  // ---- main list -----------------------------------------------------------------------------------
  function playlists(c) {
    var A = window.__relayIosAccounts, list = A ? A.list() : [];
    var rows = list.map(function (a) { return link(a.name, a.icon, function () { c.setState({ iosPlaylist: a.id }); c.goSub('Playlist', { plEdit: 0 }); }, { iconBg: a.color, iconFg: '#fff' }); });
    return { title: 'Playlists', rows: rows.concat([link('Add playlist', 'plus', function () { c.openAdd(); })]) };
  }
  function main(c, groups) {
    var page = function (label, icon) { return link(label, icon, function () { c.goSub(label); }); };
    var find = function (list, label) { return list.filter(function (r) { return r.label === label; })[0]; };
    var support = rowsOf(groups, 'Support'), integrations = rowsOf(groups, 'Integrations'), config = window.__relayConfig || {};
    var keep = function (list, label, name, icon) { var r = find(list, label); return r ? [link(name, icon, r.click)] : []; };
    var review = /^\d{6,}$/.test(String(config.appStoreId || '')) ? [link('Rate the app', 'star', function () { window.open('https://apps.apple.com/app/id' + config.appStoreId + '?action=write-review', '_blank'); })] : [];
    return [
      playlists(c),
      { title: 'Advanced', rows: [page('General', 'settings'), page('Profiles', 'users'), page('User interface', 'sliders-horizontal'), page('Video player', 'play'), page('Backup', 'cloud'), page('EPG', 'book-open')] },
      { title: 'Integrations', rows: keep(integrations, 'Trakt', 'Trakt', 'square-check').concat(keep(integrations, 'Subtitles & metadata keys', 'Subtitles and metadata', 'captions')) },
      { title: 'Support', rows: keep(support, 'Help', 'Help', 'circle-help').concat(keep(support, 'What’s New', 'Changelog', 'newspaper'), review, keep(support, 'Acknowledgements', 'Acknowledgements', 'book-marked'), keep(support, 'Terms and Conditions', 'Terms and Conditions', 'signature')) },
      { mono: 'Relay TV ' + (config.version || ''), rows: [] },
    ].filter(function (g) { return g.mono || g.rows.length; });
  }

  // ---- pages ---------------------------------------------------------------------------------------
  function general(c, groups) {
    var E = window.__relayErrorReports, downloads = groupWith(groups, 'Download location'), out = [];
    if (downloads) out.push(Object.assign({}, downloads, { title: 'Downloads' }));
    if (E) {
      var on = E.enabled(), rows = [toggle('Keep error reports', 'bug', on, function () { E.setEnabled(!on); c.setState({}); })];
      if (on) rows.push(link('Share report', 'share', function () { Promise.resolve().then(E.exportFile).catch(function (err) { c.confirm('Couldn’t share the report', err.message, 'OK', function () {}); }); }, { value: E.list().length + ' entries' }));
      out.push({ title: 'Diagnostics', footer: 'Off by default. Reports stay on this iPhone, without passwords or links, until you share one.', rows: rows });
    }
    return out;
  }
  function videoPlayer(c) {
    var api = window.__relayPlayerPrefs, p = api.get(), P = window.__relayProfiles, me = P && P.active();
    var save = function (patch) { api.set(patch); c.setState({}); }, aspects = window.RelayPlayerPrefs.ASPECTS, size = window.RelayPlayerPrefs.SUBTITLE_SIZE;
    var aspect = aspects.filter(function (a) { return a.id === p.aspect; })[0] || aspects[0];
    return [
      { title: 'Playback', rows: [
        link('Picture', 'ratio', function () { window.__relayDropdown.open({ style: 'sheet', title: 'Picture', current: p.aspect, options: aspects.map(function (a) { return { label: a.label, value: a.id, detail: a.hint }; }), onPick: function (id) { save({ aspect: id }); } }); }, { value: aspect.label }),
      ].concat(me ? [toggle('Play next episode', 'skip-forward', me.autoplayNext, function () { P.update(me.id, { autoplayNext: !me.autoplayNext }); c.setState({}); })] : []) },
      { title: 'Subtitles', rows: [toggle('Find subtitles automatically', 'captions', p.autoSubtitles, function () { save({ autoSubtitles: !p.autoSubtitles }); })] },
      { title: 'Subtitles font size', rows: [{ icon: '', showLabel: false, isStepper: true, value: p.subtitleSize + ' px', dec: function () { save({ subtitleSize: p.subtitleSize - size.step }); }, inc: function () { save({ subtitleSize: p.subtitleSize + size.step }); }, decFg: p.subtitleSize > size.min ? '#000' : '#c7c7cc', incFg: p.subtitleSize < size.max ? '#000' : '#c7c7cc' }] },
    ];
  }
  function pickBackup() {
    return new Promise(function (resolve, reject) {
      var input = document.createElement('input'); input.type = 'file';
      input.onchange = function () { var f = input.files && input.files[0]; if (!f) return; f.text().then(resolve, function () { reject(new Error('That file could not be read.')); }); };
      input.click();
    });
  }
  function backup(c) {
    var B = window.__relayBackup, ask = window.__relayDropdown.dialog;
    if (!B) return [{ footer: 'Backups need encryption, which is not available on this iPhone.', rows: [] }];
    return [{ title: 'Encrypted backup', footer: 'Favorites, Continue watching, profiles, Home sections and guide sources, locked with your passphrase. Playlist logins and API keys are never included.', rows: [
      link('Create backup', 'cloud-upload', function () {
        ask({ style: 'sheet', title: 'Create backup', message: 'Choose a passphrase of at least 8 characters. It cannot be recovered.', fields: [{ name: 'one', label: 'Passphrase', secret: true }, { name: 'two', label: 'Repeat passphrase', secret: true }],
          primary: { label: 'Create', run: function (v) { return v.one !== v.two ? Promise.reject(new Error('The passphrases do not match.')) : B.exportTo(v.one); } } });
      }),
      link('Restore backup', 'cloud-download', function () {
        pickBackup().then(function (text) {
          ask({ style: 'sheet', title: 'Restore backup', message: 'Enter the passphrase of this backup. It replaces what is saved on this iPhone.', fields: [{ name: 'one', label: 'Passphrase', secret: true }],
            primary: { label: 'Restore', run: function (v) { return B.restoreFrom(text, v.one, window.__relayIosAccounts.adopt).then(function () { location.reload(); }); } } });
        }).catch(function (err) { c.confirm('Couldn’t restore', err.message, 'OK', function () {}); });
      }),
    ] }];
  }
  function content(c) {
    var S = window.__relayIosStore, lib = window.RelayIosData.libraryKey();
    return [{ footer: 'Hidden categories no longer appear in Live TV, Series, Movies and the TV Guide. Search still finds them.', rows: Object.keys(CATEGORY_PAGES).map(function (name) {
      var n = S.hidden(lib, CATEGORY_PAGES[name]).length;
      return link(name, { live: 'radio-tower', series: 'tv', movies: 'film' }[CATEGORY_PAGES[name]], function () { c.goSub(name); }, { value: n ? n + ' hidden' : '' });
    }) }];
  }
  function categories(c, kind) {
    var S = window.__relayIosStore, L = window.__relayLive, lib = window.RelayIosData.libraryKey();
    var names = !L ? [] : kind === 'live' ? L.liveCats : L.browse(kind === 'series' ? 'series' : 'movie', 'All', 0).categories.filter(function (n) { return n !== 'All'; });
    return [{ rows: names.map(function (name) { return toggle(name, '', !S.isHidden(lib, kind, name), function () { S.toggleHidden(lib, kind, name); }); }) }];
  }
  function playlistPage(c, groups) {
    var A = window.__relayIosAccounts, account = A && A.list().filter(function (a) { return a.id === c.state.iosPlaylist; })[0];
    if (!account) return groups;
    var remove = { title: 'Danger zone', footer: 'Removes the playlist and its login from this iPhone.', rows: [link('Delete playlist', 'trash-2', function () { UI().deletePlaylist(c, account.id); })] };
    var edit = link('Edit details', 'pencil', function () { UI().editPlaylist(c, account.id); });
    if (!account.active) return [{ rows: [link('Open this playlist', 'circle-play', function () { UI().switchPlaylist(c, account.id); }), edit] }, remove];
    var kept = groups.filter(function (g) { return g.title !== 'Danger zone'; }).map(function (g) { return g.title === 'Library' ? Object.assign({}, g, { footer: '' }) : g; });
    return kept.slice(0, 1).concat([{ title: 'Settings', rows: [edit, link('Manage content', 'list-checks', function () { c.goSub('Manage content'); })] }], kept.slice(1), [remove]);
  }

  /** Called with the groups the shared phone code made for the current page. */
  function arrange(c, groups) {
    var sub = c.state.sub;
    if (!sub) return main(c, groups);
    if (sub === 'General') return general(c, c.__relayMainGroups());
    if (sub === 'Profiles') { var g = group(c.__relayMainGroups(), 'Profiles'); return g ? [Object.assign({}, g, { title: '' })] : []; }
    if (sub === 'Video player') return videoPlayer(c);
    if (sub === 'Backup') return backup(c);
    if (sub === 'Manage content') return content(c);
    if (CATEGORY_PAGES[sub]) return categories(c, CATEGORY_PAGES[sub]);
    if (sub === 'Playlist') return playlistPage(c, groups);
    return groups;
  }
  function title(c, fallback) {
    var sub = c.state.sub;
    if (!sub) return 'Settings';
    if (sub === 'Playlist') { var A = window.__relayIosAccounts, a = A && A.list().filter(function (x) { return x.id === c.state.iosPlaylist; })[0]; return a ? a.name : fallback; }
    return TITLES[sub] || fallback;
  }
  window.__relayIosSettings = Object.freeze({ arrange: arrange, title: title });
})();
