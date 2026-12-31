// Plex, Jellyfin and Emby as playlists. One client for all three, used by the phones, the TV and the
// browser (shell/provider-runtime.js) and by the desktop app (desktop/media-source.cjs). It answers in the
// shapes of the Xtream client (shell/provider-client.js), so the rest of the app needs no changes. Titles
// have numeric ids; `refs` maps an id to what the server calls the file. Movies and series only.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./media-common.js'), require('./media-jellyfin.js'), require('./media-plex.js'));
  else root.RelayMediaServer = factory(root.RelayMediaCommon, root.RelayMediaJellyfin, root.RelayMediaPlex);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (M, Jellyfin, Plex) {
  'use strict';
  const LABELS = Object.freeze({ plex: 'Plex', jellyfin: 'Jellyfin', emby: 'Emby' });
  // A signed-in playlist travels through the places that keep a password (the Keychain, sending to a TV)
  // as this text in the password's place. The real password is never kept.
  const SESSION = 'relay-session:';
  const MAX_TEXT = 512;

  const isKind = (kind) => Object.prototype.hasOwnProperty.call(LABELS, String(kind));
  const text = (v) => (typeof v === 'string' ? v.slice(0, MAX_TEXT) : '');
  function newId() {
    const bytes = new Uint8Array(16);
    globalThis.crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  function packSession(creds) {
    return SESSION + JSON.stringify({ token: creds.token, userId: creds.userId, deviceId: creds.deviceId, serverName: creds.serverName, addresses: creds.addresses || [] });
  }
  /** `refs` with new ones added, or null when they bring nothing new. */
  function mergeRefs(refs, more) {
    return Object.keys(more).some((id) => refs[id] !== more[id]) ? { ...refs, ...more } : null;
  }
  /** The signed-in connection in saved credentials or in a connection carrying a session; null when it has none. */
  function restore(value) {
    const kind = value && (value.kind || value.type);
    if (!isKind(kind)) return null;
    let session = value;
    if (typeof value.pass === 'string' && value.pass.startsWith(SESSION)) { try { session = JSON.parse(value.pass.slice(SESSION.length)); } catch { return null; } }
    const host = text(value.host || value.url).replace(/\/+$/, '');
    if (!session || !text(session.token) || !(kind === 'plex' ? /^plex:\/\/[\w-]+$/ : /^https?:\/\/[^\s@]+$/i).test(host)) return null;
    const addresses = (Array.isArray(session.addresses) ? session.addresses : []).filter((a) => a && /^https?:\/\/[^\s@]+$/i.test(a.uri)).slice(0, 12).map((a) => ({ uri: text(a.uri), rank: Number(a.rank) || 0 }));
    if (kind === 'plex' && !addresses.length) return null;
    return { kind, host, user: text(value.user), pass: '', token: text(session.token), userId: text(session.userId), deviceId: text(session.deviceId), serverName: text(session.serverName), addresses };
  }
  /** What connect() takes to open this playlist again. */
  const connectionOf = (creds, name) => ({ name, type: creds.kind, url: creds.host, user: creds.user, pass: packSession(creds) });

  /** Replaces saved artwork references in a result with addresses `show(path)` gives. */
  function withArt(value, show) {
    if (typeof value === 'string') return value.startsWith(M.ART) ? show(value.slice(M.ART.length)) : value;
    if (Array.isArray(value)) return value.map((v) => withArt(v, show));
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, withArt(v, show)]));
  }
  function catalogWithArt(catalog, show) {
    const list = (items) => items.map((x) => (String(x.icon).startsWith(M.ART) ? { ...x, icon: withArt(x.icon, show) } : x));
    return { ...catalog, movies: list(catalog.movies), series: list(catalog.series) };
  }
  /** An artwork address as it may be saved: without the token. */
  function storedArt(url) {
    const at = /\/photo\/:\/transcode\?.*?[?&]url=([^&]+)/.exec(String(url || ''));
    return at && /[?&]X-Plex-Token=/.test(url) ? M.ART + decodeURIComponent(at[1]) : String(url || '');
  }

  // ---- network access of each platform -------------------------------------------------------------
  const parsed = (body) => { if (typeof body !== 'string') return body; try { return JSON.parse(body); } catch { return null; } };
  function fetchSend(fetch) {
    return async ({ method, url, headers, body, signal, raw }) => {
      const res = await fetch(url, { method, headers, body: body && JSON.stringify(body), signal, credentials: 'omit', cache: 'no-store' });
      return { status: res.status, data: raw ? null : parsed(await res.text()) };
    };
  }
  /** The phones' native HTTP: a page may not read another server's answers without its permission. */
  function nativeSend(http) {
    return async ({ method, url, headers, body, timeout, raw }) => {
      const res = await http.request({ method, url, headers, ...(body ? { data: body } : {}), responseType: raw ? 'text' : 'json', connectTimeout: Math.min(15000, timeout), readTimeout: timeout });
      return { status: res.status, data: parsed(res.data) };
    };
  }

  /** The other way round, for the page: the address with the token, or '' while no server is connected. */
  function shownArt(art) {
    const shell = globalThis.relayShell, path = String(art || '');
    return !path.startsWith(M.ART) ? path : shell && shell.artUrl ? shell.artUrl(path.slice(M.ART.length)) : '';
  }

  /** options: { send, plexAccount? }; see createCaller() in shell/media-common.js. */
  function createClient(options) {
    const call = M.createCaller(options.send), jellyfin = Jellyfin.create(call), plex = Plex.create(call, options.plexAccount);
    const of = (creds) => (creds.kind === 'plex' ? plex : jellyfin);
    const refOf = (creds, refs, id) => (refs && refs[Number(id)]) || (creds.kind === 'plex' ? '' : String(Number(id)));

    /** A saved session is used as it is; otherwise signs in with what the viewer entered. */
    async function signIn(input, signal) {
      const saved = restore(input);
      if (saved) return saved;
      if (typeof input.pass === 'string' && input.pass.startsWith(SESSION)) throw M.failure('This saved sign-in cannot be read. Add the playlist again.', 'invalid');
      return { pass: '', addresses: [], ...(input.type === 'plex' ? plex.finish(input) : await jellyfin.signIn({ ...input, deviceId: newId() }, signal)) };
    }
    async function accountInfo(creds, catalog) {
      await of(creds).check(creds);
      return { status: 'Active', typeLabel: LABELS[creds.kind], server: creds.serverName || LABELS[creds.kind], message: `${catalog.counts.movies} movies · ${catalog.counts.series} series`, trial: false, expires: null, created: null, activeConnections: 0, maxConnections: 0, formats: [], timezone: '' };
    }
    function streamUrl(creds, refs, kind, id, ext) {
      if (!['movie', 'series'].includes(kind) || !Number.isSafeInteger(Number(id)) || Number(id) <= 0) return null;
      const ref = refOf(creds, refs, id);
      return ref ? of(creds).streamUrl(creds, ref, ext) : null;
    }
    /** Why a title does not play, when the server has an answer the player cannot see; '' when unknown. */
    async function explain(creds, refs, kind, id, ext) {
      try { if (creds.kind === 'plex') await plex.locate(creds); } catch (err) { return err.message; }
      const url = streamUrl(creds, refs, kind, id, ext);
      if (!url) return 'This title is no longer in the library. Refresh the playlist.';
      try { await call(LABELS[creds.kind], { method: 'HEAD', url, headers: { Accept: '*/*' }, expect: 'none', timeout: M.SHORT_TIMEOUT_MS }); return ''; }
      catch (err) { return creds.kind === 'plex' && err.code === 403 ? Plex.PASS_NEEDED : err.code === 404 ? 'The file of this title is missing on the server.' : err.message; }
    }
    return Object.freeze({
      signIn, accountInfo, streamUrl, explain,
      importCatalog: (creds, name, signal) => of(creds).importCatalog(creds, name, signal),
      vod: (creds, refs, id, signal) => of(creds).vod(creds, refOf(creds, refs, id), id, signal),
      /** { detail, refs }: the details and the files of episodes newer than the last import. */
      series: (creds, refs, id, signal) => of(creds).series(creds, refOf(creds, refs, id) || String(id), id, signal),
      artUrl: (creds, path, width) => (creds.kind === 'plex' ? plex.artUrl(creds, path, width) : ''),
      locate: (creds) => (creds.kind === 'plex' ? plex.locate(creds) : Promise.resolve(creds.host)),
      recheck: () => plex.recheck(),
      plexStart: () => plex.start(newId()), plexPoll: (id) => plex.poll(id),
    });
  }
  return Object.freeze({ LABELS, SESSION, mergeRefs, cleanAddress: (address, kind) => (kind === 'plex' ? address : Jellyfin.serverAddress(address, LABELS[kind])), isKind, restore, connectionOf, withArt, catalogWithArt, storedArt, shownArt, fetchSend, nativeSend, createClient });
});
