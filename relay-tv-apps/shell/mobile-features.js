// Mobile (Android/iOS/web) parity with the desktop build once a real playlist is connected: real
// playlist/account details in Settings, and honest answers for features this build does not have
// on phones (offline downloads, DVR recording) instead of the design's simulated ones.
(function () {
  'use strict';
  var L = function () { return window.__relayLive; };
  var account = { data: null, error: '', pending: false, at: 0 };
  var ACCOUNT_TTL_MS = 60000;
  var root = null;

  function fmtNum(n) { return Number(n || 0).toLocaleString('en-US'); }
  function fmtDate(ms) { return ms ? new Date(ms).toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'Not available'; }
  function hostOf(url) { try { return new URL(url).host; } catch (e) { return ''; } }
  function loadAccount() {
    var shell = window.relayShell;
    if (account.pending || Date.now() - account.at < ACCOUNT_TTL_MS || !shell || !shell.provider || !shell.provider.account) return;
    account.pending = true;
    Promise.resolve().then(function () { return shell.provider.account(); })
      .then(function (a) { account.data = a; account.error = ''; })
      .catch(function (err) { account.error = err && err.message || 'Account details could not be loaded.'; })
      .then(function () { account.pending = false; account.at = Date.now(); if (root) root.setState({}); });
  }
  function explain(title, message) { root.confirm(title, message, 'OK', function () {}); }

  function playlistGroups(c, original) {
    var lib = L(), a = account.data, I = function (n) { return new URL('vendor/lucide/icons/' + n + '.svg', document.baseURI).href; };
    var row = function (label, icon, x) { return Object.assign({ label: label, icon: icon ? I(icon) : '', iconBg: '#e5e5ea', iconFg: '#3a3a3c' }, x); };
    var info = function (label, icon, value) { return row(label, icon, { value: value }); };
    loadAccount();
    var acct = window.__relayAccount && window.__relayAccount.get();
    var expired = acct && acct.problem;
    var status = a ? (a.status || 'Unknown') + (a.trial ? ' · Trial' : '') : account.error ? 'Unavailable' : 'Loading…';
    var first = original[0] || { rows: [] };
    var refreshGroup = original.find(function (g) { return g.title === 'Updates'; });
    var danger = original.find(function (g) { return g.title === 'Danger zone'; });
    var page = [
      { rows: [Object.assign({}, first.rows[0], { value: expired ? 'Expired' : 'Active' }), info('Type', 'list', 'Xtream Codes'), info('Server', 'server', lib.playlist.server || hostOf(lib.playlist.host) || 'Connected')] },
      { title: 'Account', footer: expired ? window.__relayAccount.message() : 'Reported by your provider. Username and password are never shown.', rows: [
        info('Status', expired ? 'circle-alert' : 'circle-check', expired && a && a.trial ? 'Trial expired' : status),
        info('Expires', 'calendar', a ? (a.expires ? fmtDate(a.expires) : 'Never') : '…'),
        info('Connections', 'users', a ? a.activeConnections + ' of ' + a.maxConnections + ' in use' : '…'),
        info('Stream formats', 'film', a && a.formats.length ? a.formats.map(function (f) { return f.toUpperCase(); }).join(', ') : '…'),
        info('Created', 'calendar-plus', a ? (a.created ? fmtDate(a.created) : 'Not reported') : '…'),
        info('Server time zone', 'globe', a ? a.timezone || 'Not reported' : '…')
      ] },
      { title: 'Library', footer: 'Category hiding and parental controls are not available in this version; every provider category stays visible.', rows: [
        info('Live TV', 'tv', lib.counts.live + ' channels · ' + lib.liveCats.length + ' categories'),
        info('Movies', 'film', lib.counts.movies + ' titles · ' + lib.vodCategories('movie').total + ' categories'),
        info('Series', 'tv-minimal-play', lib.counts.series + ' shows · ' + lib.vodCategories('series').total + ' categories'),
        info('TV Guide', 'calendar-range', (lib.guideChannels ? lib.guideChannels().filter(function (ch) { return ch.epg; }).length : 0) + ' channels with guide ids'),
        info('Last refreshed', 'history', lib.importedAt ? fmtDate(Date.parse(lib.importedAt)) : 'Not available')
      ] },
      refreshGroup ? Object.assign({}, refreshGroup, { rows: refreshGroup.rows.filter(function (r) { return r.label === 'Refresh now'; }) }) : null,
      // TV setup over Wi-Fi (shell/pair-ui.js): copy this playlist and settings to Relay TV on a TV.
      window.__relayPairUI && window.__relayPairUI.canSend() ? { title: 'Other devices', footer: 'Copies this playlist, API keys, guide sources, favorites, Continue Watching and Trakt sign-in to a TV on the same Wi-Fi.', rows: [row('Send to TV', 'tv', { isLink: true, click: function () { window.__relayPairUI.sendDialog(); } })] } : null,
      danger || null
    ].filter(Boolean);
    return window.RelayMobileSettings ? window.RelayMobileSettings.playlistPage(page, a) : page;
  }

  // ---- Settings ▸ Integrations (shell/integrations.js) ----------------------------------------------
  function settingsRow(label, icon, x) { return Object.assign({ label: label, icon: icon ? new URL('vendor/lucide/icons/' + icon + '.svg', document.baseURI).href : '', iconBg: '#e5e5ea', iconFg: '#3a3a3c' }, x); }
  /** Settings ▸ Video player (shell/video-settings.js) in the phone design's rows. */
  function videoGroups(c) {
    var V = window.RelayVideoSettings, accent = c.acc ? c.acc() : '#ff9f0a'; if (!V) return [];
    return V.groups(window, {
      radio: function (r) { return { label: r.label, hint: r.hint, icon: '', isRadio: true, showLabel: true, rRing: r.isOn ? accent : '#c7c7cc', rDot: r.isOn ? accent : 'transparent', click: r.click }; },
      toggle: function (r) { return settingsRow(r.label, r.icon, Object.assign({ hint: r.hint, isToggle: true, toggle: function (e) { if (e && e.stopPropagation) e.stopPropagation(); r.click(); }, click: r.click }, c.sw(r.isOn))); },
    }, function () { c.setState({}); });
  }
  function integrationsGroup(original) {
    var I = window.__relayIntegrations;
    if (!I) return original;
    return Object.assign({}, original, { rows: [
      settingsRow('Trakt', 'square-check', { value: I.trakt.summary(), isLink: true, click: function () { root.goSub('Watch tracking'); } }),
      settingsRow('Subtitles & metadata keys', 'captions', { value: keyCount(I), isLink: true, click: function () { root.goSub('Subtitle provider'); } }),
    ] });
  }
  function keyCount(I) { var n = I.KEYS.filter(function (k) { return I.keyStatus(k.name) !== 'Not set'; }).length; return n + ' of ' + I.KEYS.length + ' set'; }
  function traktGroups() {
    var I = window.__relayIntegrations, t = I && I.trakt, st = t && t.state();
    if (!t || !t.client()) return [{ footer: 'This build has no Trakt app id.', rows: [settingsRow('Trakt is not configured', 'circle-alert')] }];
    if (st.signedIn) return [
      { footer: 'Relay scrobbles what you watch and uses your Trakt resume points in Continue Watching.', rows: [settingsRow(st.username ? 'Connected as ' + st.username : 'Connected', 'circle-check')] },
      { rows: [settingsRow('Sign out of Trakt', 'log-out', { click: function () { t.signOut(); } })] },
    ];
    if (st.code) return [
      { title: 'Activate this device', footer: st.status, rows: [
        settingsRow(st.code, 'key-round', { value: 'Copy', click: function () { if (navigator.clipboard) navigator.clipboard.writeText(st.code).catch(function () {}); root.toastMsg('Code copied'); } }),
        settingsRow('Open trakt.tv/activate', 'external-link', { isLink: true, click: function () { window.open(st.url || 'https://auth.trakt.tv/activate', '_blank'); } }),
      ] },
      { rows: [settingsRow('Cancel', 'x', { click: function () { t.cancel(); } })] },
    ];
    return [{ footer: st.status || 'You enter a short code on trakt.tv (on this phone or any device) to connect Relay TV.', rows: [settingsRow(st.busy ? 'Connecting…' : 'Connect Trakt', 'log-in', { click: function () { if (!st.busy) t.connect(); } })] }];
  }
  function subtitleGroups() {
    var I = window.__relayIntegrations;
    if (!I) return [{ rows: [settingsRow('Unavailable', 'circle-alert')] }];
    return [
      { title: 'API keys', footer: 'Keys you save are kept in this device’s secure storage and replace the keys built into this app.', rows: I.KEYS.map(function (k) { return settingsRow(k.label, k.icon, { value: I.keyStatus(k.name), isLink: true, click: function () { I.editKey(k.name); } }); }) },
      { title: 'OpenSubtitles account', footer: 'Optional: signing in raises the OpenSubtitles download quota.', rows: [settingsRow('Sign in', 'log-in', { isLink: true, click: openSubtitlesSignIn })] },
    ];
  }
  // Settings ▸ Network ▸ VPN (shell/vpn.js): the design's Network group keeps its shape but the
  // fake VPN toggle shows the real status, and VPN settings is a real setup page. With no tunnel
  // bridge the rows say the connection is managed outside Relay.
  // The iPhone app has no tunnel bridge, so it must not offer VPN at all.
  function canUseVpn() { return !!(window.relayShell && window.relayShell.vpn) || !/\brelay-(ios|iphone)\b/.test(document.documentElement.className); }
  function vpnNetworkGroup(g) {
    var V = window.__relayVpn;
    if (!V || !g.rows) return g;
    var rows = g.rows.map(function (r) {
      if (r && r.label === 'VPN') return settingsRow('VPN', 'shield', { value: V.summary() });
      return r;
    });
    return Object.assign({}, g, { rows: rows });
  }
  function vpnPrefRow(V, label, ic, key, hint) {
    return settingsRow(label, ic, Object.assign({ hint: hint }, window.RelaySettingRows.toggle(V.getPrefs()[key], function () { V.togglePref(key); })));
  }
  // The provider's logo fills the design's icon tile (its background slot); the mask icon is hidden.
  function logoRow(providerId, label, x) {
    var UI = window.__relayVpnUI;
    return settingsRow(label, 'shield', Object.assign({ iconBg: UI ? UI.logoBackground(providerId, '#e5e5ea') : '#e5e5ea', iconFg: providerId && providerId !== 'custom' ? 'transparent' : '#3a3a3c' }, x));
  }
  function backToVpn() {
    root.setState(function (st) { var a = st.subStack || [], i = a.lastIndexOf('VPN settings'); return i >= 0 ? { sub: 'VPN settings', subStack: a.slice(0, i) } : { sub: 'VPN settings', subStack: [] }; });
  }
  function vpnSettingsGroups() {
    var V = window.__relayVpn, UI = window.__relayVpnUI;
    if (!V || !UI) return [{ rows: [settingsRow('Unavailable', 'circle-alert')] }];
    var st = V.status();
    if (!V.hasSetup()) return [
      { footer: 'Use your VPN subscription inside Relay: sign in with your account, or import a WireGuard or OpenVPN file.', rows: [settingsRow('Not set up', 'shield', { value: '' })] },
      { footer: 'Credentials stay in this device’s secure storage and are never synced or copied to other devices.', rows: [settingsRow('Set up VPN…', 'plus', { isLink: true, click: function () { root.goSub('VPN providers'); } })] },
    ];
    var busy = st.phase === 'connecting' || st.phase === 'disconnecting', where = V.location();
    var statusRows = [logoRow(st.setup.providerId, st.provider, { hint: V.summary(), value: st.phase === 'on' ? 'On' : '' })];
    if (V.available()) statusRows.push(settingsRow(busy ? 'Working…' : st.phase === 'on' ? 'Disconnect' : 'Connect', 'power', { isLink: true, click: function () {
      if (busy) return;
      (st.phase === 'on' ? V.disconnect() : V.connect()).catch(function (err) { root.toastMsg(err && err.message || 'The VPN did not connect'); });
    } }));
    else statusRows.push(settingsRow('Connect outside Relay', 'external-link', { hint: 'This device cannot open this kind of tunnel. Connect with your provider’s app; Relay follows the device connection.' }));
    var setupRows = st.setup.source === 'catalog' ? [
      settingsRow('Location', 'map-pin', { value: V.locationLabel(), isLink: true, click: function () { UI.loadRank(st.setup.providerId, false); root.goSub('VPN location'); } }),
      settingsRow('Protocol', 'arrow-left-right', { value: st.setup.proto === 'tcp' ? 'TCP' : 'UDP', isLink: true, click: function () {
        window.RelaySettingRows.choose('Protocol', [{ label: 'UDP', value: 'udp', detail: 'Faster' }, { label: 'TCP', value: 'tcp', detail: 'For strict networks' }], st.setup.proto === 'tcp' ? 'tcp' : 'udp', function (v) { UI.setProto(v).catch(function (err) { root.toastMsg(err.message); }); });
      } }),
    ] : [settingsRow('Location', 'map-pin', { value: V.locationLabel() || 'Unknown', hint: 'Detected from your ' + (st.setup.protocol === 'OpenVPN' ? 'OpenVPN' : 'WireGuard') + ' file' })];
    setupRows.push(settingsRow('Change provider or sign-in…', 'pencil', { isLink: true, click: function () { root.goSub('VPN providers'); } }));
    setupRows.push(settingsRow('Remove setup', 'trash-2', { click: function () { V.removeSetup().then(function () { root.toastMsg('VPN setup removed'); }); } }));
    var groups = [
      { rows: statusRows },
      { title: 'Setup', footer: 'Credentials stay in this device’s secure storage and are never synced or copied to other devices.' + androidTunnelHint(), rows: setupRows },
    ];
    if (V.available()) groups.push({ title: 'Automation', footer: 'While connected, all of this device’s traffic uses the VPN.', rows: [
      vpnPrefRow(V, 'Connect on launch', 'zap', 'autoConnect', 'Connect automatically when Relay opens'),
      vpnPrefRow(V, 'Disconnect on leave', 'log-out', 'autoDisconnect', 'Disconnect when Relay goes to the background'),
      vpnPrefRow(V, 'Kill switch', 'shield-off', 'killSwitch', 'Block streams unless the VPN tunnel is up'),
    ] });
    return groups;
  }
  // Android tunnels through the WireGuard app: it must hold the same configuration.
  function androidTunnelHint() {
    try {
      var cap = window.Capacitor, V = window.__relayVpn;
      if (cap && typeof cap.getPlatform === 'function' && cap.getPlatform() === 'android' && V && V.hasSetup() && V.status().setup.protocol === 'WireGuard') return ' Import the same file into the WireGuard app as the “Relay TV” tunnel; Relay then starts and stops it.';
    } catch (e) {}
    return '';
  }
  function vpnProviderGroups() {
    var V = window.__relayVpn, UI = window.__relayVpnUI;
    if (!V || !UI) return [{ rows: [settingsRow('Unavailable', 'circle-alert')] }];
    return [{ title: 'Choose your VPN provider', footer: 'Logos and names belong to their owners. Relay uses your existing subscription; it does not sell VPN service.', rows: V.PROVIDERS.map(function (p) {
      return logoRow(p.id, p.label, { hint: UI.providerHint(p), isLink: true, click: function () { UI.select(p.id); root.goSub(p.label); } });
    }) }];
  }
  function vpnMethodGroups(p) {
    var UI = window.__relayVpnUI;
    var rows = UI.methods(p).map(function (m) {
      return settingsRow(m.label, m.icon, { hint: m.hint, value: m.enabled ? '' : 'Unavailable', isLink: m.enabled, click: function () { if (m.enabled) UI.start(m.id, backToVpn); else root.toastMsg(m.hint); } });
    });
    return [
      { rows: [logoRow(p.id, p.label, { hint: p.site ? p.site.replace(/^https?:\/\/(www\.)?/, '') : 'Any WireGuard or OpenVPN provider' })] },
      { title: 'How do you want to connect?', footer: p.loginHint, rows: rows },
    ];
  }
  function vpnLocationGroups() {
    var V = window.__relayVpn, UI = window.__relayVpnUI;
    var data = UI.locations(), acc = root.acc ? root.acc() : '#007aff';
    var radio = function (item) {
      return settingsRow(window.__relayVpnCatalog.withFlag(item.flag, item.label), '', { hint: item.hint, isRadio: true, rRing: item.selected ? acc : '#c7c7cc', rDot: item.selected ? acc : 'transparent', click: function () {
        UI.pickLocation(item.id).then(function () { root.popSub(); }, function (err) { root.toastMsg(err.message); });
      } });
    };
    return [
      { rows: [radio(data.auto)] },
      { title: data.measuring ? 'All locations · measuring speed…' : 'All locations', footer: 'Times are how quickly each server answers from this device right now; lower is faster.', rows: data.items.map(radio).concat([settingsRow('Measure again', 'refresh-cw', { isLink: true, click: function () { UI.loadRank(V.status().setup.providerId, true); } })]) },
    ];
  }
  // Settings ▸ EPG: the provider's guide plus custom XMLTV sources (shell/xmltv-sources.js).
  function epgGroups() {
    var X = window.__relayXmltvSources, lib = L(), list = X.list();
    var withIds = lib && lib.guideChannels ? lib.guideChannels().filter(function (c) { return c.epg; }).length : 0;
    return [
      { title: 'Provider guide', footer: 'Guide data your provider supplies. Channels without a guide id show “No guide data” unless a source below covers them.', rows: [settingsRow('Channels with guide data', 'tv', { value: withIds.toLocaleString() })] },
      { title: 'Custom XMLTV sources', footer: 'Programmes from these guides fill in channels your provider has no guide for. They refresh every 12 hours.', rows:
        list.map(function (s) { return settingsRow(X.label(s.url), 'rss', { hint: X.describe(s.url), isLink: true, click: function () { X.sourceDialog(s.url); } }); })
          .concat([settingsRow('Add XMLTV source…', 'plus', { isLink: true, click: function () { X.addDialog(); } })], list.length ? [settingsRow('Refresh all', 'refresh-cw', { click: function () { X.refreshAll(); } })] : []) },
    ];
  }
  function openSubtitlesSignIn() {
    var dd = window.__relayDropdown, P = window.__relayPlayer;
    if (!dd || !P) return;
    dd.dialog({ style: 'sheet', title: 'OpenSubtitles', message: 'Sign in with your opensubtitles.com account.', fields: [{ name: 'user', label: 'Username' }, { name: 'pass', label: 'Password', secret: true }],
      primary: { label: 'Sign in', run: function (v) { return P.loginSubtitles(v.user, v.pass).then(function () { root.toastMsg('Signed in to OpenSubtitles'); }); } } });
  }

  function install(c) {
    if (!c || c.__relayMobileFeatures) return !!c;
    c.__relayMobileFeatures = true; root = c;
    var groups = c.settingsGroups.bind(c), download = c.download && c.download.bind(c), record = c.record && c.record.bind(c);
    // Channel tiles (guide rows, the player's channel list) show the provider's logo when it has one.
    var logo = c.logo.bind(c);
    c.logo = function (ch) {
      // logoArt is set (by shell/channel-logos.js) only once the logo has loaded; until then the initials show.
      // The whole logo lives in the badge's one `background` shorthand: separate background-size rules are
      // reset by React when the shorthand changes on a re-render, which blew logos up to full size.
      var base = logo(ch), art = L() && ch ? ch.logoArt : '';
      return art ? Object.assign({}, base, { logoBg: (ch.logoChip || '#fff') + ' ' + art + ' center/78% auto no-repeat', logoFg: 'transparent' }) : base;
    };
    c.settingsGroups = function () {
      var out = groups(), sub = c.state.sub;
      if (L() && sub === 'Playlist') return playlistGroups(c, out);
      if (sub === 'Watch tracking') return traktGroups();
      if (sub === 'Subtitle provider') return subtitleGroups();
      if (sub === 'VPN settings') return vpnSettingsGroups();
      if (sub === 'VPN providers' || sub === 'VPN provider') return vpnProviderGroups();
      if (sub === 'VPN location') return vpnLocationGroups();
      var vpnPick = window.__relayVpnUI && window.__relayVpnUI.selected();
      if (vpnPick && sub === vpnPick.label) return vpnMethodGroups(vpnPick);
      if (sub === 'EPG' && window.__relayXmltvSources) return epgGroups();
      // Only what this version really does, instead of the design's prototype content.
      if (L() && window.RelayMobileSettings) out = window.RelayMobileSettings.apply(out, sub, { config: window.__relayConfig, vpn: canUseVpn(), video: videoGroups(c), engine: window.__relayNativeVideo && window.__relayNativeVideo.available() ? window.__relayNativeVideo.name : '', row: settingsRow, open: function (url) { window.open(url, '_blank', 'noopener'); } });
      if (!sub) out = out.map(function (g) { return g.title === 'Integrations' ? integrationsGroup(g) : g.title === 'Network' ? vpnNetworkGroup(g) : g; });
      // Profiles (shell/profiles-ui.js): who is watching, and managing up to four profiles.
      if (!sub && window.__relayProfilesUI && window.__relayProfiles) {
        var P = window.__relayProfiles, n = P.list().length;
        out = out.slice(0, 1).concat([{ title: 'Profiles', footer: 'Up to ' + P.MAX + ' profiles, each with its own favorites, watchlist, Continue Watching and Trakt sign-in. The playlist is shared.', rows: [
          settingsRow('Switch profile', 'users', { value: P.active().name, isLink: true, click: function () { window.__relayProfilesUI.open(); } }),
          settingsRow('Manage profiles', 'user-pen', { value: n + ' of ' + P.MAX, isLink: true, click: function () { window.__relayProfilesUI.manage(); } }),
        ] }], out.slice(1));
      }
      // Android (shell/native-media.js): keep audio going when the app is in the background.
      var NM = window.__relayNativeMedia;
      if (!sub && NM && NM.available) {
        out = out.slice(0, 1).concat([{ title: 'Background playback', footer: 'When on, audio keeps playing after you leave Relay, with play and pause in the notification. Pressing Home while a video plays opens Picture in Picture when the device supports it.', rows: [
          settingsRow('Keep playing audio in the background', 'headphones', window.RelaySettingRows.toggle(NM.backgroundAudio(), function (on) { NM.setBackgroundAudio(on); c.setState({}); })),
        ] }], out.slice(1));
      }
      // Main Settings list: where downloads are saved (phones with the native downloader).
      var dl = window.__relayMobileDownloads;
      if (L() && !c.state.sub && dl && dl.available) {
        var I = function (n) { return new URL('vendor/lucide/icons/' + n + '.svg', document.baseURI).href; };
        var row = function (label, icon, x) { return Object.assign({ label: label, icon: icon ? I(icon) : '', iconBg: '#e5e5ea', iconFg: '#3a3a3c' }, x); };
        return out.slice(0, 1).concat([dl.settingsGroup(row)], out.slice(1));
      }
      return out;
    };
    if (typeof c.renderVals === 'function') {
      var renderVals = c.renderVals.bind(c);
      c.renderVals = function () {
        var values = renderVals();
        if (!L() || !window.RelayMobileSettings) return values;
        if (Array.isArray(values.pBtns)) values.pBtns = window.RelayMobileSettings.playerButtons(values.pBtns);
        if (values.menu && values.menu.items) values.menu = Object.assign({}, values.menu, { items: window.RelayMobileSettings.menuItems(values.menu.items, function () { c.setState({ menu: null }); window.__relayCatalogUI.refresh(c); }) });
        return values;
      };
    }
    // Downloads and DVR are desktop-only in this version: say so instead of pretending to start them.
    c.download = function (title, h) {
      if (!L()) return download && download(title, h);
      if (window.__relayMobileDownloads && window.__relayMobileDownloads.available) return; // replaced by the real downloader
      explain('Downloads are on the desktop app', 'Offline downloads are available in Relay TV for Mac and Windows. On this phone, movies and episodes play while you are online.');
    };
    c.record = function (title, sub, after) {
      if (!L()) return record && record(title, sub, after);
      explain('Recording unavailable', 'DVR recording is not available in this version. You can watch channels live from your playlist.');
    };
    if (window.__relayAccount) window.__relayAccount.subscribe(function () { account.at = 0; c.setState({}); });
    if (window.__relayIntegrations) window.__relayIntegrations.onChange(function () { c.setState({}); });
    if (window.__relayVpn) window.__relayVpn.onChange(function () { if (root) root.setState({}); });
    if (window.__relayVpnUI) window.__relayVpnUI.onChange(function () { if (root) root.setState({}); });
    if (window.__relayXmltvSources) window.__relayXmltvSources.onChange(function () { c.setState({}); });
    return true;
  }
  window.__relayMobileFeatures = Object.freeze({ install: install });
  var tries = 0;
  var timer = setInterval(function () {
    var c = window.__relayDesign && window.__relayDesign.findRoot(function (x) { return typeof x.settingsGroups === 'function' && typeof x.state.tab === 'string'; });
    if (install(c) || ++tries > 400) clearInterval(timer);
  }, 50);
})();
