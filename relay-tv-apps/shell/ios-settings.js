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
    ].concat(window.__relayIosAds.group(link), [
      { title: 'Advanced', rows: [page('General', 'settings'), page('Profiles', 'users'), page('User interface', 'sliders-horizontal'), page('Video player', 'play'), page('Backup', 'cloud'), page('EPG', 'book-open')] },
      { title: 'Integrations', rows: keep(integrations, 'Trakt', 'Trakt', 'square-check').concat(keep(integrations, 'Subtitles & metadata keys', 'Subtitles and metadata', 'captions')) },
      { title: 'Support', rows: keep(support, 'Help', 'Help', 'circle-help').concat(keep(support, 'What’s New', 'Changelog', 'newspaper'), review, keep(support, 'Acknowledgements', 'Acknowledgements', 'book-marked'), keep(support, 'Terms and Conditions', 'Terms and Conditions', 'signature')) },
      { mono: 'Relay TV ' + (config.version || ''), rows: [] },
    ]).filter(function (g) { return g.mono || g.rows.length; });
  }

  // ---- pages ---------------------------------------------------------------------------------------
  function O() { return window.__relayIosPrefs; }
  function choices(key) { return window.RelayIosPrefs.CHOICES[key]; }
  /** Opens the list of choices for a setting of shell/ios-prefs.js. */
  function pick(label, icon, key, hint) {
    return link(label, icon, function () { window.__relayDropdown.open({ style: 'sheet', title: label, current: O().get(key), options: choices(key), onPick: function (v) { O().set(key, v); } }); }, { value: O().get(key), hint: hint });
  }
  function onOff(label, icon, key, hint) { return toggle(label, icon, O().get(key), function () { O().set(key, !O().get(key)); }, hint); }
  /** Every choice as its own row, the current one marked. */
  function radios(key, run) {
    return choices(key).map(function (v) { var on = O().get(key) === v; return { label: v, icon: '', isRadio: true, showLabel: true, rRing: on ? 'var(--ix-accent)' : '#8a8a8e', rDot: on ? 'var(--ix-accent)' : 'transparent', click: function () { O().set(key, v); if (run) run(); } }; });
  }
  function stepper(value, text, limits, save) {
    var can = 'var(--ix-text)', cannot = 'var(--ix-off)';
    return { icon: '', showLabel: false, isStepper: true, value: text, dec: function () { if (value > limits.min) save(value - limits.step); }, inc: function () { if (value < limits.max) save(value + limits.step); }, decFg: value > limits.min ? can : cannot, incFg: value < limits.max ? can : cannot };
  }
  function size(bytes) { return bytes < 1048576 ? Math.round(bytes / 1024) + ' KB' : (bytes / 1048576).toFixed(1) + ' MB'; }
  function editUserAgent(c) {
    window.__relayDropdown.dialog({ style: 'sheet', title: 'User agent', message: 'Some providers only answer apps with a certain name. Leave this empty unless yours asked for one.', fields: [{ name: 'agent', label: 'User agent', value: O().get('userAgent'), placeholder: 'RelayTV/2.0' }],
      primary: { label: 'Save', run: function (v) { var want = String(v.agent || '').trim(); if (O().set('userAgent', want) !== want) return Promise.reject(new Error('Use plain letters, numbers and symbols, up to 200 characters.')); c.toastMsg('Used from the next stream on'); } } });
  }
  var guideBytes = null;
  function measure(c) { var X = window.__relayXmltvSources; if (!X || guideBytes !== null) return; guideBytes = 0; X.cacheBytes().then(function (n) { guideBytes = n || 0; c.setState({}); }, function () {}); }
  function clearGuide(c) {
    c.confirm('Clear guide data?', 'Saved listings are removed from this iPhone and downloaded again when needed. Your guide sources stay.', 'Clear', function () {
      var X = window.__relayXmltvSources; if (window.__relayEpg) window.__relayEpg.forget();
      Promise.resolve(X && X.clearCache()).then(function () { guideBytes = null; c.toastMsg('Guide data cleared'); });
    });
  }
  function clearRow(c, label) { measure(c); return link(label, 'eraser', function () { clearGuide(c); }, { value: guideBytes ? size(guideBytes) : '' }); }
  function general(c, groups) {
    var E = window.__relayErrorReports, downloads = groupWith(groups, 'Download location'), L = window.__relayLive;
    var out = [
      { title: 'Playlist', footer: 'Out-of-date playlists are downloaded while you use the app.' + (L && L.importedAgo ? ' Last update: ' + L.importedAgo + '.' : ''), rows: [pick('Update playlists', 'refresh-cw', 'update')] },
      { title: 'Provider', footer: 'Change these only if channels do not play. With your own user agent, movies are sent through the app, so AirPlay may not find them; M3U8 channels keep the system’s name.', rows: [pick('Live TV format', 'radio-tower', 'streamFormat'), link('User agent', 'id-card', function () { editUserAgent(c); }, { value: O().get('userAgent') || 'Default' })] },
    ];
    if (downloads) out.push(Object.assign({}, downloads, { title: 'Downloads' }));
    out.push({ title: 'Clean up storage', rows: [clearRow(c, 'TV Guide data')] });
    if (E) {
      var on = E.enabled(), rows = [toggle('Keep error reports', 'bug', on, function () { E.setEnabled(!on); c.setState({}); })];
      if (on) rows.push(link('Share report', 'share', function () { Promise.resolve().then(E.exportFile).catch(function (err) { c.confirm('Couldn’t share the report', err.message, 'OK', function () {}); }); }, { value: E.list().length + ' entries' }));
      out.push({ title: 'Diagnostics', footer: 'Off by default. Reports stay on this iPhone, without passwords or links, until you share one.', rows: rows });
    }
    return out;
  }
  function profiles(c, groups) {
    var g = group(groups, 'Profiles'), P = window.__relayProfiles; if (!g) return [];
    return [Object.assign({}, g, { title: '' }), { footer: 'Shows the profiles each time the app starts. A profile with a PIN always asks.', rows: [toggle('Ask who’s watching', 'user-round-check', P.askOnLaunch(), function () { P.setAskOnLaunch(!P.askOnLaunch()); c.setState({}); })] }];
  }
  function isLocked() { return !window.__relayPro.isUnlocked(); }
  function userInterface(c) {
    var layout = (c.state.P || {}).epgLayout === 'Grid' ? 'Grid' : 'List';
    return [
      { title: 'Home', rows: [link('Home sections', 'house', function () { c.setState({ settings: false, sub: null, subStack: [], cust: true, tab: 'home', screen: null, cat: null }); }), pick('When the app opens', 'rocket', 'launch')] },
      { title: 'Titles', footer: 'Grouping shows one poster for the versions of a title (languages, qualities). Hold the poster to choose another version.', rows: [onOff('Group similar items', 'layers', 'groupSimilar'), onOff('Clean up names', 'sparkles', 'cleanNames', 'Hides tags such as “EN -” and “4K”')] },
      { title: 'Theme', footer: isLocked() ? 'System follows your iPhone. Light, Dark and the colours come with Relay Pro.' : '', rows: radios('theme').map(function (r) { return isLocked() && r.label !== 'System' ? Object.assign({}, r, { hint: 'Relay Pro', click: window.__relayPro.openPage }) : r; })
        .concat([link('Colours and app icon', 'palette', function () { window.__relayProPicker.open(); }, { value: O().get('accent') })]) },
      { title: 'EPG style', rows: radios('epgStyle') },
      { title: 'EPG layout', rows: ['List', 'Grid'].map(function (v) { return { label: v, icon: '', isRadio: true, showLabel: true, rRing: v === layout ? 'var(--ix-accent)' : '#8a8a8e', rDot: v === layout ? 'var(--ix-accent)' : 'transparent', click: function () { c.setP('epgLayout', v); } }; }) },
    ];
  }
  function videoPlayer(c) {
    var api = window.__relayPlayerPrefs, p = api.get(), P = window.__relayProfiles, me = P && P.active(), R = window.RelayPlayerPrefs, skip = String((c.state.P || {}).skip || '10');
    var save = function (patch) { api.set(patch); c.setState({}); }, aspects = R.ASPECTS, langs = [['Automatic', 'auto'], ['English', 'en'], ['French', 'fr'], ['Spanish', 'es'], ['German', 'de'], ['Italian', 'it'], ['Portuguese', 'pt'], ['Arabic', 'ar'], ['Turkish', 'tr'], ['Russian', 'ru'], ['Hindi', 'hi']];
    var aspect = aspects.filter(function (a) { return a.id === p.aspect; })[0] || aspects[0], lang = langs.filter(function (l) { return l[1] === p.subtitleLang; })[0] || langs[0];
    return [
      { title: 'Playback', rows: [
        link('Picture', 'ratio', function () { window.__relayDropdown.open({ style: 'sheet', title: 'Picture', current: p.aspect, options: aspects.map(function (a) { return { label: a.label, value: a.id, detail: a.hint }; }), onPick: function (id) { save({ aspect: id }); } }); }, { value: aspect.label }),
        link('Jump length', 'rotate-cw', function () { window.__relayDropdown.open({ style: 'sheet', title: 'Jump length', current: skip, options: ['10', '15', '30'].map(function (n) { return { label: n + ' seconds', value: n }; }), onPick: function (n) { c.setP('skip', n); } }); }, { value: skip + ' s' }),
      ].concat(me ? [toggle('Play next episode', 'skip-forward', me.autoplayNext, function () { P.update(me.id, { autoplayNext: !me.autoplayNext }); c.setState({}); })] : [], [onOff('Next episode button', 'pointer', 'nextButton', 'Appears near the end of an episode')]) },
    ].concat(window.RelayVideoSettings ? window.RelayVideoSettings.groups(window, {
      radio: function (r) { return { label: r.label, hint: r.hint, icon: '', isRadio: true, showLabel: true, rRing: r.isOn ? 'var(--ix-accent)' : '#8a8a8e', rDot: r.isOn ? 'var(--ix-accent)' : 'transparent', click: r.click }; },
      toggle: function (r) { return toggle(r.label, r.icon, r.isOn, r.click); },
    }, function () { c.setState({}); }) : [], [
      { title: 'Audio', rows: [pick('Preferred language', 'audio-lines', 'audioLang', 'When the video offers it')] },
      { title: 'Subtitles', rows: [
        toggle('Find subtitles automatically', 'captions', p.autoSubtitles, function () { save({ autoSubtitles: !p.autoSubtitles }); }),
        link('Subtitle language', 'languages', function () { window.__relayDropdown.open({ style: 'sheet', title: 'Subtitle language', current: lang[1], options: langs.map(function (l) { return { label: l[0], value: l[1] }; }), onPick: function (v) { save({ subtitleLang: v }); } }); }, { value: lang[0] }),
        pick('Subtitle style', 'type', 'captionStyle'),
      ] },
      { title: 'Subtitles font size', rows: [stepper(p.subtitleSize, p.subtitleSize + ' px', R.SUBTITLE_SIZE, function (v) { save({ subtitleSize: v }); })] },
      { title: 'Live TV buffer', footer: 'More seconds survive a weak connection better but start further behind. Applies to TS channels.', rows: [stepper(p.liveBuffer, p.liveBuffer + ' seconds', R.LIVE_BUFFER, function (v) { save({ liveBuffer: v }); })] },
      { title: 'Channel change delay', footer: 'While you change channels quickly, only the one you stop at is opened. Helps providers that allow one connection.', rows: [stepper(O().get('zapDelay'), O().get('zapDelay') + ' milliseconds', { min: 0, max: 2000, step: 250 }, function (v) { O().set('zapDelay', v); })] },
    ]);
  }
  function epg(c, groups) {
    var X = window.__relayXmltvSources, kept = groups.map(function (g) { return g.title === 'Custom XMLTV sources' ? Object.assign({}, g, { footer: 'Programmes from these guides fill in channels your provider has no guide for.', rows: g.rows.filter(function (r) { return r.label !== 'Refresh all'; }) }) : g; });
    return [{ title: 'Settings', rows: [onOff('Refresh automatically', 'history', 'epgAuto', 'Guide sources, every 12 hours'),
      link('Refresh now', 'refresh-cw', function () { if (window.__relayEpg) window.__relayEpg.forget(); if (X) X.refreshAll(); c.toastMsg('Refreshing the guide'); }), clearRow(c, 'Clear guide data')] }].concat(kept);
  }
  function trakt(groups) {
    var isSignedIn = groups.some(function (g) { return g.rows.some(function (r) { return /^Connected/.test(r.label); }); }); if (!isSignedIn) return groups;
    return groups.slice(0, 1).concat([{ footer: 'Sends what you watch to Trakt.', rows: [onOff('Sync playback progress', 'refresh-cw', 'traktSync')] }], groups.slice(1));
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
    if (sub === 'Profiles') return profiles(c, c.__relayMainGroups());
    if (sub === 'User interface') return userInterface(c);
    if (sub === 'EPG') return epg(c, groups);
    if (sub === 'Watch tracking') return trakt(groups);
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
