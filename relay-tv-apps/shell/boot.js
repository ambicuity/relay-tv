// Desktop boot gate: load the imported catalog (if a playlist is connected) before the design
// runtime starts, so the design's data hooks see real data from its first render.
(function () {
  var TAG = '[relay-boot]', ART_WAIT_MS = 1500;
  // The design runtime hides its raw template once it loads; until then keep it inert.
  var hide = document.createElement('style'); hide.textContent = 'x-dc{display:none!important}'; document.head.appendChild(hide);
  function startDesign() {
    var s = document.createElement('script');
    s.src = './support.js';
    document.head.appendChild(s);
  }
  var shell = window.relayShell;
  if (!shell || !shell.catalog) { startDesign(); return; }
  function unavailable(err, locked, lockedPlaylist) {
    var saved = window.__relayLibrary && window.__relayLibrary.load();
    var playlist = saved ? saved.playlists[0] : lockedPlaylist;
    if (playlist && window.__relayLiveData) {
      window.__relayLive = window.__relayLiveData.empty(playlist);
      // A placeholder: library-state must not save it over the real saved library.
      window.__relayCatalogUnavailable = true;
    }
    // Locked: the login is intact but macOS Keychain did not release its key, so reconnecting is wrong advice.
    window.__relayCatalogLocked = !!locked;
    if (locked) window.__relayCatalogError = 'macOS did not let Relay TV open your saved login (Keychain access was not allowed). ' + (shell.isStoreBuild ? 'Choose Quit, open Relay TV again' : 'Choose Relaunch') + ', then click Always Allow when macOS asks. Your playlist and library are still saved.';
    else if (saved && window.__relayLiveData) window.__relayCatalogError = 'Your saved playlist could not be loaded. Reconnect it using Add Playlist.';
    if (err) console.warn(TAG + ' catalog unavailable', err);
  }
  // Android: posters may need the app's own server (shell/art-url.js), which answers within milliseconds.
  var artReady = Promise.race([Promise.resolve(window.__relayLiveBaseReady), new Promise(function (resolve) { setTimeout(resolve, ART_WAIT_MS); })]);
  Promise.all([artReady]).then(function () { return shell.catalog.get(); }).then(function (catalog) {
    if (catalog && catalog.liveStreams && window.__relayLiveData) {
      window.__relayLive = window.__relayLiveData.build(catalog);
      window.__relayImportSummary = window.__relayLive.countsLine;
      console.info(TAG + ' catalog loaded: ' + window.__relayLive.countsLine);
    } else unavailable(null, !!(catalog && catalog.locked), catalog && catalog.playlist);
  }).catch(unavailable).then(startDesign);
})();
