// Keep the native desktop UI aligned with capabilities implemented by this build.
(function () {
  'use strict';
  // Electron, and the Android TV build (shell/tv-shell.js), whose provider runtime loads after this file.
  var isTv = !!window.__relayPinWindow;
  var DEVICE = isTv ? 'this TV' : 'this Mac';
  if (!isTv && !(window.relayShell && window.relayShell.kind === 'electron')) return;
  var isStore = !!(window.relayShell && window.relayShell.isStoreBuild); // the Mac App Store version has no VPN
  var shell = { get kind() { return window.relayShell && window.relayShell.kind; }, get provider() { return window.relayShell.provider; } };

  function install(root) {
    if (!root || root.__relayDesktopFeatures) return !!root;
    root.__relayDesktopFeatures = true;
    var settingsData = root.settingsData.bind(root);
    var render = root.renderVals.bind(root);
    var menuAt = root.menuAt.bind(root);
    var connection = null, connectionError = '', connectionPending = false;
    var icon = function (name) { return new URL('vendor/lucide/icons/' + name + '.svg', document.baseURI).href; };
    function explain(title, message) { root.confirm(title, message, 'OK', function () {}); }
    function unavailable(feature) { explain(feature + ' unavailable', feature + ' is not part of this app.'); }
    function page(title, parent, groups) { return { title: title, parent: parent, groups: groups }; }
    function info(label, hint) { return { label: label, hint: hint }; }
    function link(label, name, action, hint, value) { return { label: label, hint: hint, value: value, icon: icon(name), isLink: true, click: action, hover: 'background:rgba(255,255,255,.04);' }; }
    function normalized(data) {
      data.groups.forEach(function (group) { group.rows.forEach(function (row, i) {
        row.border = i ? '1px solid rgba(255,255,255,.06)' : 'none';
        if (!row.rowBg) row.rowBg = 'transparent';
        if (row.showLabel === undefined) row.showLabel = true;
        if (!row.weight) row.weight = 500;
        if (!row.hover) row.hover = '';
        if (!row.click) row.click = function () {};
      }); });
      return data;
    }
    function refresh() {
      if (root.state.prefs.offline) return root.flash('Turn off Simulate offline to refresh');
      if (!window.__relayCatalogUI) return explain('Refresh unavailable', 'The playlist catalog is not ready. Reopen Relay and try again.');
      return window.__relayCatalogUI.refresh(root);
    }
    function openConnection() {
      root.ssub('Connection');
      if (connectionPending) return;
      connectionPending = true; connection = null; connectionError = '';
      Promise.resolve().then(function () { return shell.provider.status(); }).then(function (result) {
        // Copy only the safe account summary, never credentials or stream URLs.
        var server = '';
        try { server = new URL(result.playlist && result.playlist.host).host; } catch (_) {}
        connection = { connected: result.connected, server: server, counts: result.counts, importedAt: result.importedAt };
      }).catch(function () { connectionError = 'Account information could not be loaded. Try Refresh now in Playlists.'; }).finally(function () { connectionPending = false; root.setState({}); });
    }
    // Live account summary for Settings ▸ Playlists (refetched at most once a minute).
    var account = { data: null, error: '', pending: false, at: 0 };
    var ACCOUNT_TTL_MS = 60000;
    function loadAccount(force) {
      if (account.pending || (!force && Date.now() - account.at < ACCOUNT_TTL_MS)) return;
      if (!shell.provider.account) { account.error = 'Account details are not available.'; return; }
      account.pending = true;
      Promise.resolve().then(function () { return shell.provider.account(); }).then(function (data) { account.data = data; account.error = ''; })
        .catch(function (err) { account.error = err && err.message || 'Account details could not be loaded.'; })
        .finally(function () { account.pending = false; account.at = Date.now(); root.setState({}); });
    }
    function fmtNum(n) { return Number(n || 0).toLocaleString('en-US'); }
    function fmtDate(ms) { return ms ? new Date(ms).toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'Not available'; }
    function fromNow(ms) {
      var d = ms - Date.now(), past = d < 0, m = Math.round(Math.abs(d) / 60000), h = Math.round(m / 60), days = Math.round(h / 24);
      var t = days >= 2 ? days + ' days' : h >= 2 ? h + ' hours' : m + ' minutes';
      return past ? 'expired ' + t + ' ago' : 'in ' + t;
    }
    function accountRows() {
      var a = account.data;
      if (!a) return [info(account.error ? 'Account unavailable' : 'Loading account…', account.error || 'Contacting your provider.')];
      var status = (a.status || 'Unknown') + (a.trial ? ' · Trial' : ''), ok = /^active$/i.test(a.status || '') && !(a.expires && a.expires <= Date.now());
      var rows = [
        { label: 'Status', hint: ok ? a.message || 'Reported by your provider' : (window.__relayAccount ? window.__relayAccount.message() : '') || 'Contact your provider.', icon: icon(ok ? 'circle-check' : 'circle-alert'), badge: ok ? status : (a.trial ? 'Trial expired' : status), badgeBg: ok ? 'rgba(48,209,88,.18)' : 'rgba(255,69,58,.18)', badgeFg: ok ? '#30d158' : '#ff453a' },
        info('Expires', a.expires ? fmtDate(a.expires) + ' · ' + fromNow(a.expires) : 'Never (unlimited)'),
        info('Connections', a.activeConnections + ' of ' + a.maxConnections + ' in use' + (a.maxConnections === 1 ? ' · one stream at a time' : '')),
        info('Created', fmtDate(a.created)),
        info('Stream formats', a.formats.length ? a.formats.map(function (f) { return f.toUpperCase(); }).join(', ') : 'Not reported'),
        info('Server', (a.server || 'Hidden') + (a.timezone ? ' · ' + a.timezone + ' time' : ''))
      ];
      return a.typeLabel ? [rows[0], info('Server', a.server)] : rows; // no provider account behind a link or a media server
    }
    function libraryRows() {
      var lib = window.__relayLive;
      if (!lib) return [info('No library loaded', 'Add a playlist to import its channels, movies and series.')];
      var c = lib.counts;
      return [
        info('Live TV', c.live + ' channels · ' + fmtNum(lib.liveCats.length) + ' categories'),
        info('Movies', c.movies + ' titles · ' + fmtNum(lib.vodCategories('movie').total) + ' categories'),
        info('Series', c.series + ' shows · ' + fmtNum(lib.vodCategories('series').total) + ' categories'),
        info('Last refreshed', lib.importedAt ? fmtDate(Date.parse(lib.importedAt)) : 'Not available')
      ];
    }
    // Settings ▸ General ▸ Profiles (shell/profiles-ui.js): up to four people per device.
    function profilesGroup() {
      var P = window.__relayProfiles, UI = window.__relayProfilesUI;
      if (!P || !UI) return [];
      var open = function (fn) { return function () { root.setState({ settings: false, focus: 'main' }); setTimeout(fn, 0); }; };
      return [{ title: 'Profiles', footer: 'Up to ' + P.MAX + ' profiles on ' + DEVICE + ', each with its own favorites, watchlist, Continue Watching, player settings and Trakt sign-in. The playlist is shared.', rows: [
        link('Switch profile', 'users', open(UI.open), '', P.active().name),
        link('Manage profiles', 'user-pen', open(UI.manage), '', P.list().length + ' of ' + P.MAX),
      ] }];
    }
    // Settings ▸ Network ▸ Integrations: Trakt and the API keys (shell/integrations.js).
    function integrationsGroup() {
      var I = window.__relayIntegrations;
      if (!I) return { title: 'Integrations', rows: [info('Unavailable', 'Integrations could not be loaded.')] };
      return { title: 'Integrations', footer: 'Keys you save are kept in ' + (isTv ? 'this TV’s protected storage' : '' + DEVICE + '’s Keychain-protected storage') + ' and replace the keys built into this app.', rows: [
        link('Trakt', 'square-check', function () { root.ssub('Watch tracking'); }, 'Scrobble what you watch and resume where you left off on any device', I.trakt.summary()),
      ].concat(I.KEYS.map(function (k) { return link(k.label, k.icon, function () { I.editKey(k.name); }, k.help, I.keyStatus(k.name)); }), [
        link('OpenSubtitles account', 'log-in', function () { root.ssub('Subtitle provider'); }, 'Optional sign-in for a higher OpenSubtitles download quota'),
      ]) };
    }
    // Settings ▸ Network ▸ VPN (shell/vpn.js, shell/vpn-setup-ui.js): the provider's logo and live
    // status, Connect, the location (Automatic or any server) for account sign-ins, automation once a
    // VPN is set up, and the setup pages: providers ▸ provider (how to set it up) ▸ location.
    var vpnBack = { 'VPN provider': 'VPN setup' };
    function logoRow(providerId, label, hint, action, value) {
      var UI = window.__relayVpnUI;
      var row = action ? link(label, 'shield', action, hint, value) : info(label, hint);
      delete row.icon;
      row.color = UI ? UI.logoBackground(providerId, 'rgba(255,255,255,.12)') : 'rgba(255,255,255,.12)';
      row.initial = providerId === 'custom' || !providerId ? '·' : '';
      return row;
    }
    function busy(st) { return st.phase === 'connecting' || st.phase === 'disconnecting'; }
    function vpnGroup() {
      var V = window.__relayVpn, managed = isTv ? 'Managed by the TV' : 'Managed by macOS';
      if (!V || !window.__relayVpnUI) return { title: 'VPN', rows: [info(managed, (isTv ? 'Configure a VPN using its app on the TV.' : 'Configure a VPN using its app or macOS System Settings.') + ' Relay does not connect a VPN or provide a kill switch.')] };
      var st = V.status(), rows = [];
      if (!V.hasSetup()) {
        rows.push(info('Not set up', 'Use your VPN subscription inside Relay: sign in with your account, or import a WireGuard or OpenVPN file.'));
        rows.push(link('Set up VPN…', 'plus', function () { root.ssub('VPN setup'); }));
        return { title: 'VPN', footer: 'Credentials stay in ' + DEVICE + '’s protected storage and are never synced or copied to other devices.', rows: rows };
      }
      var proto = st.setup.protocol === 'OpenVPN' ? 'OpenVPN' + (st.setup.source === 'catalog' ? ' ' + (st.setup.proto === 'tcp' ? 'TCP' : 'UDP') : '') : 'WireGuard';
      var head = logoRow(st.setup.providerId, st.provider, st.phase === 'on' ? V.locationLabel() + ' · ' + proto : V.summary());
      if (st.phase === 'on') { head.badge = 'Connected'; head.badgeBg = 'rgba(48,209,88,.18)'; head.badgeFg = '#30d158'; }
      else if (st.phase === 'error') { head.badge = 'Not connected'; head.badgeBg = 'rgba(255,69,58,.18)'; head.badgeFg = '#ff453a'; }
      rows.push(head);
      if (V.available()) rows.push(link(st.phase === 'on' ? 'Disconnect' : 'Connect', 'power', function () {
        if (busy(V.status())) return;
        (V.status().phase === 'on' ? V.disconnect() : V.connect()).catch(function () {});
      }, st.phase === 'on' ? 'All of ' + DEVICE + '’s traffic goes through ' + st.provider : 'Start the VPN now', busy(st) ? 'Working…' : ''));
      else rows.push(info('Connect outside Relay', 'This build cannot open this kind of tunnel. Connect with your provider’s app; Relay follows ' + DEVICE + '’s connection.'));
      var where = V.location();
      if (st.setup.source === 'catalog') {
        rows.push(link('Location', 'map-pin', function () { window.__relayVpnUI.loadRank(st.setup.providerId, false); root.ssub('VPN location'); }, where.auto && st.phase !== 'on' ? 'Picks the fastest server each time you connect' : '', V.locationLabel()));
        rows.push({ label: 'Protocol', icon: icon('arrow-left-right'), hint: 'UDP is faster; TCP gets through strict networks', isPopup: true, value: st.setup.proto === 'tcp' ? 'TCP' : 'UDP', open: function (e) {
          root.popup(e, ['UDP', 'TCP'], st.setup.proto === 'tcp' ? 'TCP' : 'UDP', function (v) { window.__relayVpnUI.setProto(v.toLowerCase()).catch(function (err) { explain('Protocol not changed', err.message); }); });
        } });
      } else {
        rows.push(info('Location', (V.locationLabel() || 'Unknown') + ' · detected from your ' + (st.setup.protocol === 'OpenVPN' ? 'OpenVPN' : 'WireGuard') + ' file'));
      }
      rows.push(link('Change provider or sign-in…', 'pencil', function () { root.ssub('VPN setup'); }, '', st.setup.protocol === 'OpenVPN' ? (st.setup.source === 'catalog' ? 'Account sign-in' : 'OpenVPN file') : 'WireGuard file'));
      var groups = { title: 'VPN', footer: 'Credentials stay in ' + DEVICE + '’s protected storage and are never synced or copied to other devices.' + (V.available() ? ' While connected, all of ' + DEVICE + '’s network traffic uses the VPN.' : ''), rows: rows };
      return groups;
    }
    function vpnAutomationGroup() {
      var V = window.__relayVpn;
      if (!V || !V.hasSetup() || !V.available()) return null;
      return { title: 'VPN automation', rows: [
        vpnPrefRow(V, 'Connect on launch', 'zap', 'autoConnect', 'Connect automatically when Relay opens'),
        vpnPrefRow(V, 'Disconnect on leave', 'log-out', 'autoDisconnect', 'Disconnect when Relay is sent to the background'),
        vpnPrefRow(V, 'Kill switch', 'shield-off', 'killSwitch', 'Block streams unless the VPN tunnel is up'),
        link('Remove VPN setup', 'trash-2', removeVpnSetup),
      ] };
    }
    function vpnPrefRow(V, label, ic, key, hint) {
      return Object.assign({ label: label, hint: hint, icon: icon(ic), hover: 'background:rgba(255,255,255,.04);' }, window.RelaySettingRows.toggle(V.getPrefs()[key], function () { V.togglePref(key); }, function (on) { return root.sw(on); }));
    }
    function removeVpnSetup() {
      var V = window.__relayVpn;
      if (!V) return;
      root.confirm('Remove VPN setup?', 'The saved provider, login and keys are deleted from ' + DEVICE + '’s protected storage. An active tunnel disconnects first.', 'Remove', function () {
        V.removeSetup().catch(function () {});
      });
    }
    function vpnSetupGroups() {
      var V = window.__relayVpn, UI = window.__relayVpnUI;
      if (!V || !UI) return [{ rows: [info('Unavailable', 'VPN setup could not be loaded.')] }];
      return [{ title: 'Choose your VPN provider', footer: 'Logos and names belong to their owners. Relay uses your existing subscription; it does not sell VPN service.', rows: V.PROVIDERS.map(function (p) {
        return logoRow(p.id, p.label, UI.providerHint(p), function () { UI.select(p.id); root.ssub('VPN provider'); });
      }) }];
    }
    function vpnProviderGroups() {
      var UI = window.__relayVpnUI, p = UI && UI.selected();
      if (!p) return [{ rows: [info('Choose a provider', 'Go back and choose your VPN provider.')] }];
      var done = function () { root.setState({ ssub: null }); };
      var rows = UI.methods(p).map(function (m) {
        var row = link(m.label, m.icon, function () { if (m.enabled) UI.start(m.id, done); else explain(m.label, m.hint); }, m.hint, m.enabled ? '' : 'Unavailable');
        if (!m.enabled) row.weight = 400;
        return row;
      });
      var head = logoRow(p.id, p.label, p.site ? p.site.replace(/^https?:\/\/(www\.)?/, '') : 'Any WireGuard or OpenVPN provider');
      return [{ rows: [head] }, { title: 'How do you want to connect?', footer: p.loginHint, rows: rows }];
    }
    function vpnLocationGroups() {
      var V = window.__relayVpn, UI = window.__relayVpnUI;
      if (!V || !UI) return [{ rows: [info('Unavailable', 'Locations could not be loaded.')] }];
      var data = UI.locations(), acc = root.acc ? root.acc() : '#ff9f0a';
      var radio = function (item) {
        return { label: window.__relayVpnCatalog.withFlag(item.flag, item.label), hint: item.hint, isRadio: true, weight: 500,
          radioBg: item.selected ? acc : 'rgba(255,255,255,.08)', radioRing: item.selected ? 'none' : 'inset 0 0 0 1px rgba(255,255,255,.3)', radioDot: item.selected ? '#fff' : 'transparent',
          click: function () { UI.pickLocation(item.id).then(function () { root.setState({ ssub: null }); }, function (err) { explain('Location not changed', err.message); }); },
          hover: 'background:rgba(255,255,255,.04);' };
      };
      return [
        { rows: [radio(data.auto)] },
        { title: data.measuring ? 'All locations · measuring speed…' : 'All locations', footer: 'Times are how quickly each server answers from ' + DEVICE + ' right now; lower is faster. Changing the location reconnects if the VPN is on.', rows: data.items.map(radio).concat([link('Measure again', 'refresh-cw', function () { UI.loadRank(V.status().setup.providerId, true); })]) },
      ];
    }
    if (window.__relayVpn) window.__relayVpn.onChange(function () { root.setState({}); });
    if (window.__relayVpnUI) window.__relayVpnUI.onChange(function () { root.setState({}); });
    // Settings ▸ TV Guide ▸ Custom XMLTV sources (shell/xmltv-sources.js).
    function xmltvGroup() {
      var X = window.__relayXmltvSources;
      if (!X) return { title: 'Custom XMLTV sources', rows: [info('Unavailable', 'Guide sources could not be loaded.')] };
      var list = X.list();
      return { title: 'Custom XMLTV sources', footer: 'Programmes from these guides fill channels your provider has no guide for (matched by guide id or channel name). They refresh every 12 hours.', rows:
        list.map(function (s) { return link(X.label(s.url), 'rss', function () { X.sourceDialog(s.url); }, X.describe(s.url)); })
          .concat([link('Add XMLTV source…', 'plus', function () { X.addDialog(); })], list.length ? [link('Refresh all', 'refresh-cw', function () { X.refreshAll(); })] : []) };
    }
    if (window.__relayXmltvSources) window.__relayXmltvSources.onChange(function () { root.setState({}); });
    function traktGroups() {
      var I = window.__relayIntegrations, t = I && I.trakt, st = t && t.state();
      if (!t || !t.client()) return [{ rows: [info('Trakt is not configured', 'This build has no Trakt app id. Add TRAKT_CLIENT_ID to docs/api_keys.env and rebuild.')] }];
      if (st.signedIn) return [
        { rows: [info(st.username ? 'Connected as ' + st.username : 'Connected', 'Relay scrobbles movies and episodes you watch and uses your Trakt resume points in Continue Watching.')] },
        { rows: [link('Sign out of Trakt', 'log-out', function () { t.signOut(); })] },
      ];
      if (st.code) return [
        { title: 'Activate Relay TV', footer: st.status, rows: [
          { label: st.code, hint: 'Enter this code on Trakt', icon: icon('key-round'), weight: 700 },
          link('Open trakt.tv/activate', 'external-link', function () { window.open(st.url || 'https://auth.trakt.tv/activate', '_blank', 'noopener'); }),
          link('Cancel', 'x', function () { t.cancel(); }),
        ] },
      ];
      return [{ footer: st.status || 'You enter a short code on trakt.tv (on any device) to connect ' + DEVICE + '.', rows: [link(st.busy ? 'Connecting…' : 'Connect Trakt', 'log-in', function () { if (!st.busy) t.connect(); })] }];
    }
    if (window.__relayIntegrations) window.__relayIntegrations.onChange(function () { root.setState({}); });

    /** Video engine and refresh rate (shell/video-settings.js) in the design's rows. */
    function videoGroups() {
      var V = window.RelayVideoSettings, accent = root.acc(); if (!V) return [];
      return V.groups(window, {
        radio: function (r) { return { label: r.label, hint: r.hint, isRadio: true, weight: 500, radioBg: r.isOn ? accent : 'rgba(255,255,255,.08)', radioRing: r.isOn ? 'none' : 'inset 0 0 0 1px rgba(255,255,255,.3)', radioDot: r.isOn ? '#fff' : 'transparent', click: r.click, hover: 'background:rgba(255,255,255,.04);' }; },
        toggle: function (r) { return Object.assign({ label: r.label, hint: r.hint, icon: icon(r.icon), isToggle: true, toggle: function (e) { if (e && e.stopPropagation) e.stopPropagation(); r.click(); }, click: r.click }, root.sw(r.isOn)); },
      }, function () { root.setState({}); });
    }

    function openPlayerPanel(panel) {
      if (!root.state.player) return explain('Start playback first', 'Open a channel, movie or episode, then use the player controls to change audio, subtitles and playback options.');
      root.setState({ settings: false, focus: 'main' });
      if (window.__relayPlayerUI) window.__relayPlayerUI.open(panel);
    }

    root.record = function () { unavailable('Recording and DVR'); };
    root.retrySync = refresh;
    root.menuAt = function (x, y, items, minW) {
      return menuAt(x, y, items.map(function (item) {
        if (item.label === 'Refresh Playlist') return Object.assign({}, item, { run: refresh });
        if (item.label && !item.run && !item.disabled) return Object.assign({}, item, { disabled: true });
        return item;
      }), minW);
    };
    root.settingsData = function () {
      var data = settingsData(), s = root.state, sub = s.ssub;
      if (sub === 'Connection') {
        var lib = window.__relayLive;
        var rows = connectionError ? [info('Unable to load connection', connectionError)] : !connection ? [info('Loading connection…')] : !connection.connected ? [info('No provider connected', 'Use Add Playlist to connect a playlist.')] : [
          info('Playlist', lib && lib.playlist && lib.playlist.name || 'Connected playlist'),
          info('Type', window.__relayPlaylistTypes.labelOf(lib && lib.playlist && lib.playlist.kind || (account.data && account.data.typeLabel === 'M3U' ? 'm3u' : 'xtream'))),
          info('Provider server', lib && lib.playlist && lib.playlist.server || connection.server || 'Connected'),
          info('Last imported', connection.importedAt ? fmtDate(Date.parse(connection.importedAt)) : 'Not available'),
          info('Account credentials', 'Username, password and stream links are kept private.')
        ];
        loadAccount(false);
        var guided = lib && lib.guideChannels ? lib.guideChannels().filter(function (c) { return c.epg; }).length : 0;
        return normalized(page('Connection', 'Playlists', [
          { title: 'Playlist', rows: rows },
          { title: 'Account', footer: account.data ? 'Updated ' + new Date(account.at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) : '', rows: accountRows() },
          { title: 'Library', rows: libraryRows().slice(window.__relayPlaylistTypes.isServer(lib && lib.playlist && lib.playlist.kind) ? 1 : 0).concat(lib && !window.__relayPlaylistTypes.isServer(lib.playlist && lib.playlist.kind) ? [info('TV Guide', fmtNum(guided) + ' channels have provider guide ids' + (window.__relayXmltvSources && window.__relayXmltvSources.list().length ? ' · ' + window.__relayXmltvSources.list().length + ' XMLTV source(s)' : ''))] : []) },
          { rows: [link('Refresh playlist now', 'refresh-cw', refresh), link('Refresh account details', 'rotate-cw', function () { loadAccount(true); })] }
        ]));
      }
      // Pages of the design that Relay fills elsewhere (shell/dvr-ui.js, shell/settings-extras.js) or does not have.
      var unavailablePages = {
        'Manage categories': ['Playlists', 'Every category from your provider is shown.'],
        'DVR server': ['Manage EPG', 'Recordings could not be loaded. Restart Relay TV and try again.'],
        'Logs': ['General', 'The error log could not be loaded. Restart Relay TV and try again.']
      };
      if (sub === 'Watch tracking') return normalized(page('Trakt', 'Network', traktGroups()));
      if (unavailablePages[sub]) return normalized(page(sub, unavailablePages[sub][0], [{ rows: [info(sub, unavailablePages[sub][1])] }]));
      if (sub === 'Help') return normalized(page('Help', 'Support', [
        { title: 'Connect a provider', rows: [info('Add Playlist', 'Use your provider’s Xtream server, username and password, or its get.php account link. An M3U link works too.')] },
        { title: 'Watch and browse', rows: [info('Live TV, Movies and Series', 'Choose a category or search, then open a channel or title. Right-click items to manage favorites and watchlist.'), info('Player controls', 'Move the pointer over the player to reveal playback controls. Audio and subtitles depend on the stream.')] },
        { title: 'TV Guide', rows: [info('Provider guide data', 'Guide coverage depends on the provider. Refresh the playlist from Playlists or Manage EPG. A channel without listings shows No guide data.')] },
        { title: 'Troubleshooting', rows: [info('A stream will not play', 'Check your connection and provider account, turn off Simulate offline in General, then retry another channel or refresh the playlist.')].concat(isStore ? [] : [info('VPN', window.__relayVpn && window.__relayVpn.available() ? 'Set it up in Settings ▸ Network ▸ VPN. While connected, all of the device’s traffic uses the VPN.' : (isTv ? 'Use a VPN app on the TV. Relay follows the TV’s network connection.' : 'Use a VPN app or macOS System Settings. Relay follows your Mac’s network connection.'))], isTv ? [] : [info('Watch offline', 'Right-click a movie or episode and choose Download. Record a channel from the guide while Relay TV is open.')]) }
      ]));
      if (sub === 'What’s New') return normalized(page(sub, 'Support', [{ title: 'In this version', rows: [info('Provider library', 'Xtream accounts and M3U links, browsing, search and provider refresh.'), info('Playback', 'Live TV, movies and series with available audio and subtitle controls.'), info('Local library', 'Favorites, watchlist and interface preferences are stored on ' + DEVICE + '.')] }]));
      if (sub === 'Acknowledgements') return normalized(page(sub, 'Support', [{ footer: 'The app bundle includes license files for its packaged dependencies. No third-party license grants rights to provider content.', rows: [info('Electron and Chromium', 'Desktop application runtime.'), info('FFmpeg', 'Media playback and stream processing.'), info('Lucide', 'Application icons.')] }]));
      var privacyUrl = (window.__relayConfig || {}).privacyUrl;
      if (sub === 'Terms and Conditions') return normalized(page(sub, 'Support', [{ rows: [info('Your provider content', 'Relay is a media player. It does not supply content. You are responsible for your provider account and permission to watch its content.'), info('Local data', 'Provider credentials and catalog are stored on ' + DEVICE + '. Playback contacts your provider; online subtitle requests contact OpenSubtitles when you use that service.')].concat(privacyUrl ? [link('Privacy policy', 'shield', function () { window.open(privacyUrl, '_blank'); })] : []) }]));
      if (sub === 'VPN setup') return normalized(page('VPN providers', 'Network', vpnSetupGroups()));
      if (sub === 'VPN provider') return normalized(page((window.__relayVpnUI && window.__relayVpnUI.selected() || { label: 'VPN' }).label, 'VPN providers', vpnProviderGroups()));
      if (sub === 'VPN location') return normalized(page('VPN location', 'Network', vpnLocationGroups()));
      if (sub) return data; // The player supplies real OpenSubtitles sign-in actions.
      if (s.tab === 'general') data.groups = profilesGroup().concat(window.__relayDownloads ? [window.__relayDownloads.settingsGroup(link, info)] : []).concat(data.groups.filter(function (group) { return group.title === 'Clean up storage' && !!window.__relayStorage; })).map(function (group) { return Object.assign({}, group, { rows: group.rows.map(function (row) { return row.label === 'Metadata (TMDB)' ? Object.assign({}, row, { label: 'Series details' }) : row; }) }); }).concat([{ title: 'Troubleshooting', rows: [{ label: 'Simulate offline', hint: 'Block playback and refresh in Relay for troubleshooting.', icon: icon('wifi-off'), isToggle: true, ...root.sw(s.prefs.offline), toggle: function (e) { if (e) e.stopPropagation(); root.setPref('offline', !s.prefs.offline); }, click: function () { root.setPref('offline', !s.prefs.offline); } }] }]);
      if (s.tab === 'playback') data.groups = [{ title: 'Player controls', footer: 'Available controls depend on the active stream. Relay manages buffering automatically.', rows: [link('Audio tracks', 'audio-lines', function () { openPlayerPanel('audio'); }), link('Subtitles', 'captions', function () { openPlayerPanel('subtitles'); }), { label: 'Skip interval', icon: icon('rotate-cw'), isSeg: true, opts: root.seg(['10', '15', '30'], String(s.prefs.skip), function (value) { root.setPref('skip', value); }) }] }].concat(videoGroups());
      if (s.tab === 'appearance') {
        var available = ['Home sections', 'Show favorites', 'Favorites first', 'Sidebar icon size', 'Accent color', 'Artwork size', 'System', 'Light', 'Dark', 'Colorful', 'Greyscale', 'Grid', 'List'];
        data.groups = data.groups.map(function (group) { return Object.assign({}, group, { rows: group.rows.filter(function (row) { return available.indexOf(row.label) !== -1; }) }); }).filter(function (group) { return group.rows.length; });
      }
      if (window.__relayMacPro) data.groups = window.__relayMacPro.groups(s.tab, data.groups, link);
      if (s.tab === 'playlists') {
        loadAccount(false);
        var lib = window.__relayLive, server = account.data && account.data.server || '';
        data.groups = data.groups.map(function (group, gi) {
          var acct = window.__relayAccount && window.__relayAccount.get();
          if (gi === 0 && lib) return Object.assign({}, group, { rows: group.rows.map(function (row) { return Object.assign({}, row, { hint: acct && acct.problem ? (acct.trial ? 'Trial expired' : acct.status || 'Expired') + ' · ' + lib.countsLine : lib.countsLine }); }) });
          if (group.title === 'Content') return { title: 'Library', footer: 'Every category from your provider is shown.', rows: libraryRows() };
          if (group.title === 'Danger zone') return group;
          return Object.assign({}, group, { rows: group.rows.filter(function (row) { return row.label !== 'Refresh automatically'; }).map(function (row) { return row.label === 'Connection' ? Object.assign({}, row, { click: openConnection, value: server }) : row; }) });
        });
        // TV setup over the local network (shell/pair-ui.js): a TV receives, a computer sends.
        var pairUI = window.__relayPairUI;
        if (pairUI && pairUI.canReceive()) data.groups.push({ title: 'Other devices', footer: 'Send a playlist, API keys, guide sources, favorites, Continue Watching and Trakt sign-in from Relay TV on your phone or computer, or type a playlist on your phone after scanning a QR code.', rows: [link('Set up from phone or computer', 'smartphone', function () { pairUI.receive(); })] });
        else if (pairUI && pairUI.canSend()) data.groups.push({ title: 'Other devices', footer: 'Copies this playlist and your API keys, guide sources, favorites, Continue Watching and Trakt sign-in to Relay TV on a TV on the same Wi-Fi.', rows: [link('Send to TV', 'tv', function () { pairUI.sendDialog(); })] });
        var at = data.groups.findIndex(function (g) { return g.title === 'Library'; });
        data.groups.splice(at < 0 ? data.groups.length : at, 0, { title: 'Account', footer: account.data ? 'Updated ' + new Date(account.at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) + ' · username and password are never shown.' : '', rows: accountRows() });
      }
      if (s.tab === 'guide') data.groups = [
        { title: 'Provider guide', footer: 'Guide data is supplied by your connected provider. Availability varies by channel.', rows: [link('Refresh playlist and guide', 'refresh-cw', refresh), link('Clear TV Guide cache', 'trash-2', function () { if (window.__relayStorage) window.__relayStorage.clear(root, 'guide'); }, '', window.__relayStorage ? window.__relayStorage.sizes.guide : '—')] },
        xmltvGroup(),
        { title: 'Recordings', rows: [link('DVR server', 'server', function () { root.ssub('DVR server'); }, '')] }
      ];
      if (s.tab === 'backup') data.groups = [{ rows: [info('Stored on ' + DEVICE + '', 'Your connected provider and library preferences are saved locally. This is not a cloud backup.')] }];
      if (s.tab === 'network') data.groups = (isStore ? [] : [vpnGroup(), vpnAutomationGroup()]).concat([integrationsGroup()]).filter(Boolean);
      if (s.tab === 'support') data.groups = [{ rows: [link('Help', 'circle-help', function () { root.ssub('Help'); }), link('What’s New', 'newspaper', function () { root.ssub('What’s New'); }), link('Acknowledgements', 'book-marked', function () { root.ssub('Acknowledgements'); }), link('Terms and Conditions', 'scroll-text', function () { root.ssub('Terms and Conditions'); }), link('Keyboard Shortcuts', 'keyboard', function () { root.setState({ settings: false, sheet: 'keys', focus: 'main' }); })] }];
      return normalized(data);
    };
    root.renderVals = function () {
      var values = render();
      values.noDvr = true; values.hasDvr = false; values.dvrName = ''; values.recRows = []; values.recEmpty = true;
      values.openDvr = function () { root.setState({ settings: true, focus: 'settings', tab: 'guide', ssub: 'DVR server' }); };
      values.toggleRec = function () { unavailable('Recording and DVR'); };
      values.recDot = 'transparent';
      // VPN pages nest (providers ▸ provider): Back returns one level instead of to the tab.
      if (vpnBack[root.state.ssub]) { var backTo = vpnBack[root.state.ssub]; values.ssubBack = function () { root.ssub(backTo); }; }
      values.streamErrMsg = root.state.prefs.offline ? 'Simulate offline is enabled. Turn it off in Settings → General to stream.' : values.streamErrMsg;
      // A red alert on the sidebar playlist pill while the provider account is expired or inactive.
      values.plAlert = window.__relayAccount ? window.__relayAccount.message() : '';
      return values;
    };
    root.setState({ downloads: [], recs: [], dvr: null, rec: false });
    if (window.__relayAccount) window.__relayAccount.subscribe(function () { account.at = 0; root.setState({}); });
    return true;
  }
  window.__relayDesktopFeatures = Object.freeze({ install: install });
  function start() {
    var tries = 0;
    var timer = setInterval(function () {
      var root = window.__relayDesign && window.__relayDesign.findRoot(function (candidate) { return typeof candidate.settingsData === 'function'; });
      if (install(root)) clearInterval(timer);
      else if (++tries > 200) { clearInterval(timer); console.warn('[relay-desktop-features] design root unavailable'); }
    }, 50);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
