// Settings pages for features the design never drew, built from the design's own settings rows
// (link / info / toggle) so they look native on macOS, Windows and Android TV:
//   Playlists ▸ Playlist health      — account, expiry, library, guide coverage, storage, errors
//   Manage EPG ▸ Logos and guide ids — manual channel-logo / XMLTV-id overrides (also in the
//                                      channel context menu: "Edit Logo and Guide ID…")
//   General ▸ Diagnostics ▸ Logs     — opt-in error reports (shell/error-reports.js)
//   Backup                           — encrypted backup export / restore (shell/backup.js)
(function () {
  'use strict';
  var isTv = !!window.__relayPinWindow, isElectron = !!(window.relayShell && window.relayShell.kind === 'electron');
  var DEVICE = isTv ? 'this TV' : 'this computer';

  function icon(name) { return new URL('vendor/lucide/icons/' + name + '.svg', document.baseURI).href; }
  function info(label, hint) { return { label: label, hint: hint }; }
  function link(label, name, action, hint, value) { return { label: label, hint: hint, value: value, icon: icon(name), isLink: true, click: action, hover: 'background:rgba(255,255,255,.04);' }; }
  function badge(row, text, good) { return Object.assign(row, { badge: text, badgeBg: good ? 'rgba(48,209,88,.18)' : 'rgba(255,69,58,.18)', badgeFg: good ? '#30d158' : '#ff453a' }); }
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
  function dialog(config) { return window.__relayDropdown ? window.__relayDropdown.dialog(Object.assign({ style: isElectron ? 'menu' : 'sheet' }, config)) : null; }
  function fmtTime(ms) { return new Date(ms).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); }
  function channels() { var L = window.__relayLive; return (L && (L.allChannels || L.channels)) || []; }

  // ---- channel overrides -----------------------------------------------------------------------
  function findChannel(query) {
    var q = String(query || '').trim().toLowerCase();
    if (!q) return null;
    var list = channels();
    return list.filter(function (c) { return String(c.num) === q; })[0] || list.filter(function (c) { return String(c.name).toLowerCase() === q; })[0] || list.filter(function (c) { return String(c.name).toLowerCase().indexOf(q) >= 0; })[0] || null;
  }
  function editChannel(c, ch) {
    var O = window.__relayChannelOverrides;
    if (!O) return;
    var cur = ch ? O.get(ch.sid) || { logo: '', epg: '' } : { logo: '', epg: '' };
    var fields = (ch ? [] : [{ name: 'channel', label: 'Channel number or name', placeholder: 'e.g. 101 or BBC One' }]).concat([
      { name: 'logo', label: 'Logo address (https://…)', placeholder: 'Leave empty to use the provider’s logo', value: cur.logo },
      { name: 'epg', label: 'XMLTV guide id', placeholder: (ch && ch.epg) || 'Leave empty to use the provider’s id', value: cur.epg },
    ]);
    dialog({
      title: ch ? 'Logo and guide id · ' + ch.name : 'Logo and guide id',
      message: 'Replace this channel’s logo or the id used to match your XMLTV guide. Save empty fields to go back to the provider’s.',
      fields: fields,
      primary: { label: 'Save', run: function (v) {
        var target = ch || findChannel(v.channel);
        if (!target) return Promise.reject(new Error('No channel matches “' + (v.channel || '') + '”.'));
        try { O.set(target.sid, { logo: v.logo, epg: v.epg }); } catch (err) { return Promise.reject(err); }
        if (v.epg !== cur.epg && window.__relayXmltvSources && window.__relayXmltvSources.list().length && window.__relayXmltvSources.refreshAll) window.__relayXmltvSources.refreshAll();
        c.flash('Saved for ' + target.name);
        c.setState({});
        return Promise.resolve();
      } },
    });
  }
  function overridesPage(c) {
    var O = window.__relayChannelOverrides, list = O ? O.list() : [], byId = Object.create(null);
    channels().forEach(function (ch) { byId[String(ch.sid)] = ch; });
    var rows = list.map(function (o) {
      var ch = byId[o.sid];
      var hint = [o.logo ? 'Custom logo' : '', o.epg ? 'Guide id ' + o.epg : ''].filter(Boolean).join(' · ');
      return link(ch ? ch.num + ' · ' + ch.name : 'Channel ' + o.sid, 'tv', function () { if (ch) editChannel(c, ch); else O.remove(o.sid); }, ch ? hint : 'Not in this playlist any more · click to remove');
    });
    return { title: 'Logos and guide ids', parent: 'Manage EPG', groups: [
      { footer: 'Right-click a channel (hold OK on the remote) and choose Edit Logo and Guide ID to change it directly.', rows: [link('Edit a channel…', 'pencil', function () { editChannel(c, null); })] },
      { title: 'Customised channels', rows: rows.length ? rows : [info('None yet', 'Every channel uses the logo and guide id from your provider.')] },
    ] };
  }

  // ---- playlist health -------------------------------------------------------------------------
  function healthPage() {
    var H = window.RelayPlaylistHealth || window.__relayPlaylistHealth, snap = H && H.snapshot ? H.snapshot() : null;
    var groups = [];
    if (!snap) return { title: 'Playlist health', parent: 'Playlists', groups: [{ rows: [info('Unavailable', 'Health data could not be loaded.')] }] };
    groups.push({ rows: [badge({ label: snap.needsAttention ? 'Needs attention' : 'Healthy', hint: snap.headline, icon: icon(snap.needsAttention ? 'circle-alert' : 'circle-check') }, snap.needsAttention ? 'Check' : 'OK', !snap.needsAttention)] });
    groups.push({ title: 'Account and library', rows: snap.rows.filter(function (r) { return !/^storage-/.test(r.id); }).map(function (r) { var row = info(r.label, r.value); return r.tone === 'bad' ? badge(row, r.value, false) : row; }) });
    var list = channels(), guided = list.filter(function (ch) { return ch.hasGuide; }).length;
    var E = window.__relayErrorReports, errs = E && E.enabled() ? E.list().filter(function (e) { return e.kind === 'playback'; }) : null;
    groups.push({ title: 'Guide and playback', rows: [
      info('Guide coverage', list.length ? guided + ' of ' + list.length + ' loaded channels have listings (' + Math.round(guided / list.length * 100) + '%)' : 'No channels loaded'),
      info('Playback errors', errs ? (errs.length ? errs.length + ' recorded · last ' + fmtTime(errs[errs.length - 1].at) : 'None recorded') : 'Turn on error reports in General ▸ Diagnostics to track them'),
    ] });
    groups.push({ title: 'Storage on ' + DEVICE, rows: snap.rows.filter(function (r) { return /^storage-/.test(r.id); }).map(function (r) { return info(r.label, r.value); }) });
    return { title: 'Playlist health', parent: 'Playlists', groups: groups };
  }

  // ---- diagnostics -----------------------------------------------------------------------------
  function diagnosticsGroup(c) {
    var E = window.__relayErrorReports;
    if (!E) return null;
    var on = E.enabled();
    var toggle = Object.assign({ label: 'Keep error reports', hint: 'Off by default. Records crashes and playback errors on ' + DEVICE + ' with passwords and links removed. Nothing is sent unless you choose to.', icon: icon('bug'), isToggle: true }, c.sw(on), {
      toggle: function (e) { if (e && e.stopPropagation) e.stopPropagation(); E.setEnabled(!on); c.setState({}); },
      click: function () { E.setEnabled(!on); c.setState({}); },
    });
    var rows = [toggle];
    if (on) rows.push(link('View error log', 'scroll-text', function () { c.ssub('Logs'); }, '', E.list().length + ' entries'));
    return { title: 'Diagnostics', rows: rows };
  }
  function logsPage(c) {
    var E = window.__relayErrorReports;
    if (!E) return { title: 'Logs', parent: 'General', groups: [{ rows: [info('Unavailable', 'Diagnostics could not be loaded.')] }] };
    var list = E.list().slice().reverse();
    var actions = [link('Export report…', 'download', function () { E.exportFile(); c.flash('Report saved'); }, 'A text file you can send to support')];
    if (E.canSend()) actions.push(link('Send report', 'send', function () { E.send().then(function () { c.flash('Report sent'); }, function (err) { c.confirm('Report not sent', err.message, 'OK', function () {}); }); }));
    actions.push(link('Clear log', 'trash-2', function () { E.clear(); c.setState({}); }));
    return { title: 'Logs', parent: 'General', groups: [
      { footer: E.enabled() ? 'Newest first. Passwords, stream links and e-mail addresses are removed before anything is stored.' : 'Error reports are off. Turn them on in General ▸ Diagnostics.', rows: list.length ? list.slice(0, 50).map(function (e) { return info(e.message + (e.count > 1 ? ' (×' + e.count + ')' : ''), fmtTime(e.at) + ' · ' + e.kind + (e.detail ? ' · ' + e.detail.split('\n')[0] : '')); }) : [info('No errors recorded', '')] },
      { rows: actions },
    ] };
  }

  // ---- backup ----------------------------------------------------------------------------------
  function pickFile() {
    return new Promise(function (resolve, reject) {
      var input = document.createElement('input');
      input.type = 'file'; input.accept = '.relaybackup,application/json';
      input.onchange = function () {
        var f = input.files && input.files[0];
        if (!f) return reject(new Error('No file chosen.'));
        var r = new FileReader();
        r.onload = function () { resolve(String(r.result || '')); };
        r.onerror = function () { reject(new Error('That file could not be read.')); };
        r.readAsText(f);
      };
      input.click();
    });
  }
  function backupGroups(c) {
    var B = window.__relayBackup;
    if (!B) return [{ rows: [info('Backup unavailable', 'Encryption is not available on ' + DEVICE + '.')] }];
    return [{ title: 'Encrypted backup', footer: 'The file is locked with your passphrase (AES-256). Keep it in iCloud Drive, Google Drive, Dropbox or anywhere you like, and restore it on any device with Relay TV. Provider passwords, API keys and VPN logins are never included — reconnect the playlist after restoring on a new device.', rows: [
      link('Export backup…', 'archive', function () {
        dialog({ title: 'Export backup', message: 'Choose a passphrase. You will need it to restore this backup; it cannot be recovered.', fields: [{ name: 'p1', label: 'Passphrase', secret: true }, { name: 'p2', label: 'Repeat passphrase', secret: true }],
          primary: { label: 'Export', run: function (v) { if (v.p1 !== v.p2) return Promise.reject(new Error('The passphrases do not match.')); return B.exportTo(v.p1).then(function () { c.flash('Backup saved'); }); } } });
      }, B.count() + ' items'),
      link('Restore from backup…', 'archive-restore', function () {
        pickFile().then(function (text) {
          dialog({ title: 'Restore backup', message: 'Enter the passphrase used when the backup was made. Your library on ' + DEVICE + ' will be replaced by the backup’s, then Relay reloads.', fields: [{ name: 'p', label: 'Passphrase', secret: true }],
            primary: { label: 'Restore', run: function (v) { return B.restoreFrom(text, v.p).then(function (r) { c.flash('Restored ' + r.restored + ' items'); setTimeout(function () { location.reload(); }, 900); }); } } });
        }, function (err) { if (err && err.message !== 'No file chosen.') c.confirm('Restore failed', err.message, 'OK', function () {}); });
      }),
    ] }, { rows: [info('Continuous sync', 'Not available: Relay has no account server. Use Send to TV to copy a playlist to a TV, or export and restore a backup.')] }];
  }

  // ---- install ---------------------------------------------------------------------------------
  function install(c) {
    if (!c || c.__relaySettingsExtras) return !!c;
    c.__relaySettingsExtras = true;
    var settingsData = c.settingsData.bind(c);
    c.settingsData = function () {
      var sub = c.state.ssub, tab = c.state.tab;
      if (sub === 'Playlist health') return normalized(healthPage());
      if (sub === 'Channel overrides') return normalized(overridesPage(c));
      if (sub === 'Logs') return normalized(logsPage(c));
      var data = settingsData();
      if (sub) return data;
      var groups = data.groups.slice();
      if (tab === 'playlists' && window.__relayLive) {
        var at = groups.findIndex(function (g) { return g.title === 'Account'; });
        groups.splice(at < 0 ? 1 : at + 1, 0, { title: 'Health', rows: [link('Playlist health', 'heart-pulse', function () { c.ssub('Playlist health'); }, 'Account, guide coverage, storage and playback errors')] });
      }
      if (tab === 'guide' && window.__relayChannelOverrides) groups.push({ title: 'Channels', rows: [link('Logos and guide ids', 'image', function () { c.ssub('Channel overrides'); }, 'Fix a wrong logo or XMLTV match', window.__relayChannelOverrides.list().length || '')] });
      if (tab === 'general') { var d = diagnosticsGroup(c); if (d) groups.push(d); }
      if (tab === 'backup') groups = backupGroups(c);
      return normalized(Object.assign({}, data, { groups: groups }));
    };
    // Channel context menu: "Edit Logo and Guide ID…".
    var ctxChannel = c.ctxChannel.bind(c);
    c.ctxChannel = function (ch) {
      var open = ctxChannel(ch);
      return function (e) {
        var menuAt = c.menuAt;
        c.menuAt = function (x, y, items, minW) {
          c.menuAt = menuAt;
          var extra = window.__relayChannelOverrides && ch && ch.sid !== undefined ? [{ sep: 1 }, { label: 'Edit Logo and Guide ID…', run: function () { editChannel(c, ch); } }] : [];
          return menuAt.call(c, x, y, items.concat(extra), minW);
        };
        try { return open(e); } finally { c.menuAt = menuAt; }
      };
    };
    var refresh = function () { c.setState({}); };
    if (window.__relayErrorReports) window.__relayErrorReports.onChange(refresh);
    if (window.__relayChannelOverrides) window.__relayChannelOverrides.onChange(refresh);
    return true;
  }
  window.__relaySettingsExtras = Object.freeze({ install: install, findChannel: findChannel });
  function start() {
    var tries = 0;
    var timer = setInterval(function () {
      var c = window.__relayDesign && window.__relayDesign.findRoot(function (l) { return typeof l.settingsData === 'function' && typeof l.ctxChannel === 'function'; });
      if (c && (isTv || isElectron) && !c.__relayDesktopFeatures) c = null; // wrap on top of desktop-features.js
      if (install(c) || ++tries > 400) clearInterval(timer);
    }, 50);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
