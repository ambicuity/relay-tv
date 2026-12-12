// Desktop DVR in the design's own Recordings screen (Completed / Scheduled / Failed tabs) and
// Settings ▸ Manage EPG ▸ Recordings. The schedule (shell/dvr-timers.js) is pushed to the capture
// engine in the main process (desktop/dvr.cjs via window.relayShell.dvr) on boot and on every
// change; the engine's snapshot fills the screen. A completed recording plays in the normal
// player from app://relay/recording/<id>.
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.RelayDvrUI = api; api.start(); }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var GB = 1024 * 1024 * 1024;
  var TAB_OF = { completed: 'Completed', scheduled: 'Scheduled', recording: 'Scheduled', failed: 'Failed' };

  function fmtBytes(n) { n = Number(n) || 0; return n >= GB ? (n / GB).toFixed(1) + ' GB' : n >= 1048576 ? Math.round(n / 1048576) + ' MB' : n ? Math.max(1, Math.round(n / 1024)) + ' KB' : ''; }
  function fmtWhen(ms) { return ms ? new Date(ms).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : ''; }

  /** Design rows ({ title, sub, size, subFg, border, open }) for one tab of the snapshot. */
  function rows(snapshot, tab, handlers) {
    var items = (snapshot && snapshot.items) || [];
    return items.filter(function (r) { return TAB_OF[r.status] === tab; }).map(function (r, i) {
      var sub = r.status === 'recording' ? '● Recording now · ' + (r.channelName || '') + ' · until ' + new Date(r.end).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
        : r.status === 'failed' ? (r.message || 'Recording failed') + (r.file ? ' · partial recording kept' : '')
        : (r.channelName ? r.channelName + ' · ' : '') + fmtWhen(r.start);
      return { title: r.title, sub: sub, size: r.status === 'scheduled' ? '' : fmtBytes(r.bytes), subFg: r.status === 'failed' ? '#ff453a' : r.status === 'recording' ? '#ff453a' : '#8a8a92', border: i ? '1px solid rgba(255,255,255,.05)' : 'none', open: function () { handlers.open(r); }, ctx: function (e) { handlers.ctx(e, r); }, id: r.id };
    });
  }
  function summary(snapshot) {
    if (!snapshot) return 'Recording on this computer';
    var used = fmtBytes(snapshot.usedBytes) || '0 MB';
    var live = snapshot.recordingNow ? ' · ' + snapshot.recordingNow + ' recording now' : '';
    return 'Recording on this computer · ' + used + ' of ' + fmtBytes(snapshot.quotaBytes) + ' used' + live;
  }

  // ---- app wiring ------------------------------------------------------------------------------
  function install(c) {
    var D = window.relayShell && window.relayShell.dvr, T = window.__relayDvrTimers;
    if (!c || c.__relayDvrUI) return !!c;
    if (!D || !T) return true; // no engine on this platform: desktop-features keeps "unavailable"
    c.__relayDvrUI = true;
    var snap = null, lastError = '';
    function push() {
      return Promise.resolve(D.setTimers(T.list())).then(function (res) {
        snap = res.list || snap;
        lastError = res.rejected && res.rejected.length ? res.rejected[0].error : '';
        if (lastError) c.flash('Not scheduled: ' + lastError);
        c.setState({});
      }).catch(function (err) { lastError = err && err.message || 'Recordings could not be scheduled.'; c.setState({}); });
    }
    function play(r) {
      if (!(r.status === 'completed' || (r.status === 'failed' && r.file))) return c.flash(r.status === 'failed' ? (r.message || 'Recording failed') : r.status === 'recording' ? 'Still recording — open the channel to watch live' : 'Recording scheduled');
      c.setState({ player: { live: false, title: r.title, sub: 'RECORDING · ' + (r.channelName || ''), kind: 'recording', recordingId: r.id }, paused: false, zap: false, vodPct: 0, lastMove: Date.now(), menu: null });
    }
    function remove(r) {
      var timer = r.timerId && T.list().filter(function (t) { return t.id === r.timerId; })[0];
      var finish = function () { return Promise.resolve(D.remove(r.id)).then(function (s) { snap = s && s.items ? s : snap; c.setState({}); }, function (err) { c.confirm('Couldn’t delete', err.message, 'OK', function () {}); }); };
      if (r.status === 'scheduled' && timer && timer.kind === 'once') { T.remove(timer.id); return; }
      c.confirm('Delete “' + r.title + '”?', r.file ? 'The recording file is removed from this computer.' : 'This recording is removed from the list.', 'Delete', finish, true);
    }
    var handlers = { open: play, ctx: function (e, r) { e.preventDefault(); c.menuAt(e.clientX, e.clientY, [{ label: 'Play', disabled: !(r.status === 'completed' || r.file), run: function () { play(r); } }, { sep: 1 }, { label: r.status === 'scheduled' ? 'Cancel Recording' : 'Delete Recording', run: function () { remove(r); } }]); } };

    // Player source: a recording plays from the engine's own route.
    var offline = window.__relayOfflineUrl;
    window.__relayOfflineUrl = function (p) { if (p && p.recordingId && D.playbackUrl) return D.playbackUrl(p.recordingId); return offline ? offline(p) : null; };

    var render = c.renderVals.bind(c);
    c.renderVals = function () {
      var values = render();
      values.noDvr = false; values.hasDvr = true;
      values.dvrName = lastError ? lastError : summary(snap);
      values.recRows = rows(snap, c.state.recTab || 'Scheduled', handlers);
      values.recEmpty = !values.recRows.length;
      values.openDvr = function () { c.setState({ settings: true, focus: 'settings', tab: 'guide', ssub: 'DVR server' }); };
      var p = c.state.player, ch = p && p.live && window.__relayLive && (window.__relayLive.allChannels || window.__relayLive.channels || []).filter(function (x) { return x.i === p.ch; })[0];
      var recordingThis = !!(ch && snap && snap.items.some(function (r) { return r.status === 'recording' && String(r.channelSid) === String(ch.sid); }));
      values.recDot = recordingThis ? '#ff453a' : 'transparent';
      values.toggleRec = function () { if (ch) c.record(ch.now); };
      return values;
    };
    var settingsData = c.settingsData.bind(c);
    function link(label, name, action, hint, value) { return { label: label, hint: hint, value: value, icon: new URL('vendor/lucide/icons/' + name + '.svg', document.baseURI).href, isLink: true, click: action, hover: 'background:rgba(255,255,255,.04);', border: 'none', rowBg: 'transparent', showLabel: true, weight: 500 }; }
    function info(label, hint) { return { label: label, hint: hint, border: 'none', rowBg: 'transparent', showLabel: true, weight: 500, hover: '', click: function () {} }; }
    function border(groups) { groups.forEach(function (g) { g.rows.forEach(function (r, i) { r.border = i ? '1px solid rgba(255,255,255,.06)' : 'none'; }); }); return groups; }
    c.settingsData = function () {
      var data = settingsData();
      if (c.state.ssub === 'DVR server') {
        var folder = snap ? snap.folder : '', quota = snap ? Math.round(snap.quotaBytes / GB) : 50;
        return { title: 'Recordings', parent: 'Manage EPG', groups: border([
          { title: 'Where recordings are saved', footer: 'Relay records on this computer while it is on and Relay is open (it keeps the Mac awake while recording). Recordings start a minute early and end two minutes late.', rows: [
            link('Folder', 'folder', function () { Promise.resolve(D.chooseFolder()).then(function () { return D.list(); }).then(function (s) { snap = s; c.setState({}); }); }, folder, 'Change…'),
          ] },
          { title: 'Storage', footer: 'Recording stops when the limit is reached or the disk is nearly full; the part already recorded is kept.', rows: [
            info('Used', summary(snap).replace('Recording on this computer · ', '')),
            link('Limit', 'hard-drive', function () {
              var opts = ['10 GB', '25 GB', '50 GB', '100 GB', '250 GB', '500 GB'];
              c.popup({ preventDefault: function () {}, stopPropagation: function () {}, currentTarget: document.activeElement || document.body }, opts, quota + ' GB', function (o) { Promise.resolve(D.setQuota(parseInt(o, 10))).then(function () { return D.list(); }).then(function (s) { snap = s; c.setState({}); }); });
            }, '', quota + ' GB'),
          ] },
          { title: 'Schedule', rows: T.list().length ? T.list().map(function (t) { return link(t.title, 'clock', function () { c.confirm('Cancel “' + t.title + '”?', 'This recording will not be made.', 'Cancel Recording', function () { T.remove(t.id); }, true); }, (t.channelName ? t.channelName + ' · ' : '') + fmtWhen(t.start) + (t.kind !== 'once' ? ' · ' + t.kind : '')); }) : [info('Nothing scheduled', 'Choose a programme in the TV Guide and press Record.')] },
        ]) };
      }
      if (c.state.tab === 'guide' && !c.state.ssub) {
        data.groups = data.groups.map(function (g) { return g.title === 'Recordings' ? { title: 'Recordings', rows: [link('Recordings', 'circle-dot', function () { c.ssub('DVR server'); }, summary(snap).replace('Recording on this computer · ', ''))] } : g; });
      }
      return data;
    };
    if (D.onChange) D.onChange(function (s) { snap = s; c.setState({}); });
    T.onChange(push);
    Promise.resolve(D.list()).then(function (s) { snap = s; c.setState({}); }).then(push);
    return true;
  }

  function start() {
    if (typeof window === 'undefined') return;
    var tries = 0;
    var timer = setInterval(function () {
      var c = window.__relayDesign && window.__relayDesign.findRoot(function (l) { return typeof l.settingsData === 'function' && typeof l.guideRow === 'function'; });
      if (c && !c.__relayDesktopFeatures) c = null; // sit on top of desktop-features.js
      if (install(c) || ++tries > 400) clearInterval(timer);
    }, 50);
  }

  return { start: start, rows: rows, summary: summary, fmtBytes: fmtBytes };
});
