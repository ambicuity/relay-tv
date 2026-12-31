// The kinds of playlist the Add Playlist sheets offer on every device, what each one asks for, and Plex's
// sign-in with a code. Plex, Jellyfin and Emby bring movies and series; Relay does not show their live TV.
(function () {
  'use strict';
  var POLL_MS = 2000, PROGRESS_MS = 90, PROGRESS_STEP = 4;
  var TYPES = [
    { id: 'xtream', label: 'Xtream Codes', short: 'Xtream', desc: 'Server, username and password', icon: 'server' },
    { id: 'm3u', label: 'M3U playlist URL', short: 'M3U8', desc: 'An .m3u link, or your provider’s get.php link', icon: 'link' },
    { id: 'plex', label: 'Plex', short: 'Plex', desc: 'Movies and series from your Plex server', icon: 'square-play' },
    { id: 'jellyfin', label: 'Jellyfin', short: 'Jellyfin', desc: 'Movies and series from your Jellyfin server', icon: 'library' },
    { id: 'emby', label: 'Emby', short: 'Emby', desc: 'Movies and series from your Emby server', icon: 'clapperboard' },
  ];
  var FILE = { id: 'file', label: 'Playlist File', short: 'File', desc: 'Choose a file on this computer', icon: 'folder' };
  var PHONE_ORDER = ['m3u', 'xtream', 'plex', 'jellyfin', 'emby'];

  function find(id) { return TYPES.concat(FILE).filter(function (t) { return t.id === id; })[0]; }
  function isServer(id) { return id === 'plex' || id === 'jellyfin' || id === 'emby'; }
  function labelOf(id) { return id === 'm3u' ? 'M3U' : (find(id) || TYPES[0]).label; }
  /** [id, label, description, icon] rows, as the designs keep them. */
  function rows(withFile) { return TYPES.concat(withFile ? FILE : []).map(function (t) { return [t.id, t.label, t.desc, t.icon]; }); }
  /** The designs' field table with the media servers added: [name, label, placeholder, input type]. */
  function fields(table, end) {
    var server = function (kind) {
      return [['name', 'Name' + end, 'My ' + labelOf(kind)], ['url', 'Server' + end, 'http://192.168.1.10:8096'], ['user', 'Username' + end, ''], ['pass', 'Password' + end, 'Empty if you have none', 'password']];
    };
    return Object.assign({}, table, { plex: [], jellyfin: server('jellyfin'), emby: server('emby') });
  }
  /** Whether everything a type needs has been entered. */
  function isFilled(type, f) {
    var has = function (k) { return !!String(f[k] || '').trim(); };
    if (type === 'plex') return !!(f.pin && f.server);
    if (type === 'm3u' || type === 'file') return has('url');
    return has('url') && has('user') && (isServer(type) || !!f.pass);
  }
  /** The import's progress lines: a media server has no channels. */
  function steps(type, list) { return !isServer(type) ? list : [['Connecting', 0, 15], ['Movies', 15, 45], ['Series', 45, 75], ['Saving library', 75, 100]]; }

  function patchAdd(c, patch) { c.setState(function (s) { return s.add ? { add: Object.assign({}, s.add, patch) } : null; }); }
  function startImport(c) {
    patchAdd(c, { step: 3, prog: 0 });
    clearInterval(c.imp);
    c.imp = setInterval(function () {
      var a = c.state.add; if (!a || a.prog >= 100) return clearInterval(c.imp);
      patchAdd(c, { prog: Math.min(100, a.prog + PROGRESS_STEP) });
    }, PROGRESS_MS);
  }
  function sheetStyle(c) { return typeof c.closeSheet === 'function' ? 'dialog' : 'sheet'; } // the desktop and TV design closes sheets itself

  /** Plex: shows the code, waits until it is entered at plex.tv/link, lets the viewer pick a server, imports. */
  function plexSignIn(c) {
    var D = window.__relayDropdown, provider = window.relayShell && window.relayShell.provider, form = c.state.add, over = false, timer = 0, turn = 0;
    var isTv = !!window.__relayTv, box;
    if (!D || !provider || !provider.plexStart) return c.confirm('Couldn’t sign in to Plex', 'Plex is not available in this version.', 'OK', function () {});
    var stop = function () { over = true; clearTimeout(timer); };
    var isOpen = function (mine) { return !over && mine === turn && !!c.state.add && c.state.add.f === form.f; };
    function use(pin, server) {
      if (!c.state.add) return;
      patchAdd(c, { f: { name: server.name, pin: pin, server: server.id } });
      startImport(c);
    }
    function choose(pin, servers) {
      stop(); box.close();
      if (servers.length === 1) return use(pin, servers[0]);
      D.open({ style: sheetStyle(c) === 'sheet' ? 'sheet' : 'menu', title: 'Choose a Plex server', options: servers.map(function (s) { return { value: s.id, label: s.name, detail: s.owned ? '' : 'Shared with you' }; }),
        onPick: function (id) { use(pin, servers.filter(function (s) { return s.id === id; })[0]); } });
    }
    function wait(start, mine) {
      if (!isOpen(mine)) return;
      provider.plexPoll(start.id).then(function (r) {
        if (!isOpen(mine)) return;
        if (r.ready) choose(start.id, r.servers); else timer = setTimeout(wait, POLL_MS, start, mine);
      }, function (err) { if (isOpen(mine)) box.update({ code: '', status: '', error: messageOf(err) }); });
    }
    function begin() {
      var mine = ++turn;
      box.update({ code: '', status: 'Getting a code from Plex…' });
      return provider.plexStart().then(function (start) {
        if (!isOpen(mine)) return;
        box.update({ code: start.code, status: 'Waiting for you to enter the code…' });
        wait(start, mine);
      }, function (err) { if (isOpen(mine)) box.update({ status: '', error: messageOf(err) }); });
    }
    box = D.dialog({ style: sheetStyle(c), title: 'Sign in to Plex', message: 'Open plex.tv/link on ' + (isTv ? 'your phone or computer' : 'any device') + ', sign in and enter this code. Relay never sees your Plex password.',
      link: isTv ? null : { label: 'Open plex.tv/link', url: 'https://plex.tv/link' }, onClose: stop,
      primary: { label: 'New code', run: function () { clearTimeout(timer); return begin().then(function () { return true; }); } } });
    begin();
  }
  function messageOf(err) { return String(err && err.message || 'Something went wrong.').replace(/^Error invoking remote method '[^']+': (Error: )?/, ''); }

  /** Called when the first step is confirmed; true when the type has its own next step. */
  function next(c) {
    if (!c.state.add || c.state.add.type !== 'plex') return false;
    plexSignIn(c);
    return true;
  }
  window.__relayPlaylistTypes = Object.freeze({ rows: rows, fields: fields, steps: steps, isServer: isServer, isFilled: isFilled, labelOf: labelOf, next: next, phoneRows: PHONE_ORDER.map(find) });
})();
