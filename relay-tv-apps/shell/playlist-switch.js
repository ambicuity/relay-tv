// Switching playlists on desktop. The design lists `state.playlists` in the sidebar pill's
// "Switch to" menu and Go ▸ Playlists, and selecting one only changes `state.pl`. Here the list
// comes from the playlists saved on this computer (desktop/accounts-vault.cjs, logins encrypted by
// the OS keychain), and choosing another one re-imports that playlist through the provider and
// reloads the app with its catalog — the same path as Add Playlist.
(function () {
  'use strict';
  var shell = window.relayShell;
  if (!shell || shell.kind !== 'electron' || !shell.provider || typeof shell.provider.saved !== 'function') return;
  var TAG = '[relay-switch]';
  var saved = [], switching = false;

  function hue(key) { var h = 0; for (var i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) % 360; return h; }
  function toDesign(list) { return list.map(function (a) { return { name: a.name, meta: a.host || '', h: hue(a.key), host: a.host || '', key: a.key }; }); }

  function apply(c) {
    if (saved.length < 2) return; // one playlist: the design's own single entry stays
    var playlists = toDesign(saved), active = Math.max(0, saved.findIndex(function (a) { return a.active; }));
    c.setState({ playlists: playlists, pl: active, plSel: active });
  }
  function load(c) {
    return Promise.resolve(shell.provider.saved()).then(function (list) { saved = Array.isArray(list) ? list : []; apply(c); })
      .catch(function (err) { console.warn(TAG + ' saved playlists unavailable', err && err.message); });
  }
  function switchTo(c, index) {
    var target = saved[index];
    if (!target || target.active || switching) return;
    switching = true;
    c.flash('Switching to ' + target.name + '…');
    Promise.resolve(shell.provider.switchTo(target.key)).then(function (summary) {
      if (window.__relayLibrary && window.__relayLibrary.saveProvider) window.__relayLibrary.saveProvider(summary);
      location.reload();
    }).catch(function (err) {
      switching = false;
      var msg = err && err.message ? err.message.replace(/^Error invoking remote method '[^']+': Error: /, '') : 'The playlist could not be loaded.';
      c.confirm('Couldn’t switch playlist', msg, 'OK', function () {});
    });
  }

  function install(c) {
    if (!c || c.__relayPlaylistSwitch) return !!c;
    c.__relayPlaylistSwitch = true;
    // Every path that selects a playlist ends in setState({ pl }) — intercept it.
    var setState = c.setState.bind(c);
    c.setState = function (patch, cb) {
      if (saved.length > 1 && !switching) {
        var resolved = typeof patch === 'function' ? patch(c.state, c.props) : patch;
        if (resolved && typeof resolved === 'object' && 'pl' in resolved && resolved.pl !== c.state.pl && !('playlists' in resolved) && saved[resolved.pl]) {
          var rest = Object.assign({}, resolved); delete rest.pl; delete rest.plSel;
          switchTo(c, resolved.pl);
          return Object.keys(rest).length ? setState(rest, cb) : undefined;
        }
        return setState(resolved, cb);
      }
      return setState(patch, cb);
    };
    load(c);
    return true;
  }
  window.__relayPlaylistSwitch = Object.freeze({ list: function () { return saved.slice(); }, reload: function () { var c = window.__relayDesign && window.__relayDesign.findRoot(function (l) { return Array.isArray(l.state.playlists); }); return c ? load(c) : Promise.resolve(); } });
  function start() {
    var tries = 0;
    var timer = setInterval(function () {
      var c = window.__relayDesign && window.__relayDesign.findRoot(function (l) { return Array.isArray(l.state.playlists) && typeof l.openAdd === 'function'; });
      if (c && !c.__relayDesktopFeatures) c = null;
      if (install(c) || ++tries > 400) clearInterval(timer);
    }, 50);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
