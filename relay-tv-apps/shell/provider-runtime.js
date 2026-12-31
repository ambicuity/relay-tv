(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./provider-client.js'), require('./provider-store.js'), require('./media-server.js'));else {
    const api = factory(root.RelayProviderClient, root.RelayProviderStore, root.RelayMediaServer);
    root.RelayProviderRuntime = api;
    if (!root.relayShell) {
      try {
        root.relayShell = api.createRuntime({
          window: root
        });
      } catch {/* storage errors are surfaced by provider operations */}
    }
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (clientLib, storeLib, mediaLib) {
  'use strict';

  // randomUUID exists only in secure contexts and recent WebViews; any unique id serves here.
  function newLibraryId(win) {
    const c = win.crypto || globalThis.crypto;
    if (c && typeof c.randomUUID === 'function') return c.randomUUID();
    const bytes = new Uint8Array(16);
    if (c && typeof c.getRandomValues === 'function') c.getRandomValues(bytes);else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
    return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
  }
  // Reopening a playlist saved on this device (shell/ios-accounts.js) keeps its library id, and with it
  // the favourites and Continue Watching stored under that id.
  function savedLibraryId(input) { const id = input && input.libraryId; return typeof id === 'string' && /^[\w-]{8,64}$/.test(id) ? id : ''; }
  // Series details are re-read after this long so newly released episodes show up.
  const SERIES_TTL_MS = 10 * 60 * 1000;
  const LOCATE_WAIT_MS = 5000; // Plex's own relay is only tried after 2.5 s
  function createRuntime(options = {}) {
    const win = options.window || globalThis;
    const cap = win.Capacitor;
    const native = !!(cap && cap.isNativePlatform && cap.isNativePlatform());
    const plugin = name => cap.registerPlugin ? cap.registerPlugin(name) : cap.Plugins && cap.Plugins[name];
    // Native: the encrypted store keeps only the credentials; the catalog (no secrets, tens of MB)
    // stays in the WebView's IndexedDB so it never crosses the native bridge.
    const store = options.store || storeLib.createStore(native ? {
      native: plugin('RelayStore'),
      catalogDb: win.indexedDB || null
    } : {
      crypto: win.crypto,
      indexedDB: win.indexedDB
    });
    // Android streams catalog responses to a file (RelayHttp) and parses them in the WebView; large
    // providers' lists ran CapacitorHttp out of Java heap. Other native platforms keep CapacitorHttp.
    const fileHttp = native && cap.isPluginAvailable && cap.isPluginAvailable('RelayHttp') && typeof cap.convertFileSrc === 'function' ? plugin('RelayHttp') : null;
    // In-app VPN tunnel bridge (shell/vpn.js contract, mobile RelayVpn plugin): the native side
    // opens the tunnel with the saved setup. Without it the shell reports "managed outside Relay".
    const vpnPlugin = native && cap.isPluginAvailable && cap.isPluginAvailable('RelayVpn') ? plugin('RelayVpn') : null;
    const download = fileHttp ? async ({ url, timeoutMs, signal }) => {
      const id = 'dl-' + Date.now().toString(36) + Math.random().toString(36).slice(2);
      const stop = () => { fileHttp.cancel({ id }).catch(() => {}); };
      if (signal) signal.addEventListener('abort', stop, { once: true });
      const r = await fileHttp.download({ id, url, headers: { 'User-Agent': (win.__relayUserAgent && win.__relayUserAgent()) || 'RelayTV/2.0' }, connectTimeout: Math.min(30000, timeoutMs), readTimeout: timeoutMs });
      try {
        const res = await win.fetch(cap.convertFileSrc(r.path));
        let data = null;
        try { data = await res.json(); } catch { throw new Error('The server did not return valid JSON.'); }
        return { status: r.status, data };
      } finally {
        if (signal) signal.removeEventListener('abort', stop);
        fileHttp.remove({ path: r.path }).catch(() => {});
      }
    } : null;
    const client = options.client || clientLib.createClient(native ? (download ? { download, http: plugin('CapacitorHttp') } : {
      http: plugin('CapacitorHttp')
    }) : {
      fetch: win.fetch && win.fetch.bind(win)
    });
    // Plain M3U playlists (a file, or a link without Xtream credentials): parsed by shell/m3u.js into
    // the same catalog shape; each channel keeps its own stream URL.
    const M3U_MAX_BYTES = 40 * 1024 * 1024;
    const isM3u = creds => !!creds && creds.kind === 'm3u';
    // Plex, Jellyfin and Emby (shell/media-server.js).
    if (win.addEventListener) win.addEventListener('online', () => { if (account && isMedia(account.credentials)) { media.recheck(); locate(); } });
    const isMedia = creds => !!creds && mediaLib.isKind(creds.kind || creds.type);
    const media = options.media || mediaLib.createClient({ plexAccount: win.__relayPlexAccount, send: native ? request => mediaLib.nativeSend(plugin('CapacitorHttp'))(request) : mediaLib.fetchSend((url, init) => win.fetch(url, init)) });
    const refs = () => account.catalog.refs;
    /** Keeps the files of episodes newer than the import, so they also play after a restart. */
    let saving = Promise.resolve();
    function rememberRefs(more) {
      const merged = mediaLib.mergeRefs(account.catalog.refs, more);
      if (!merged || operation || forgetting) return;
      account = { credentials: account.credentials, catalog: { ...account.catalog, refs: merged } };
      saving = store.write(account).catch(err => console.warn('[relay-provider] new episodes could not be saved', err && err.message));
    }
    const showArt = path => account && isMedia(account.credentials) ? media.artUrl(account.credentials, path) : '';
    /** The server's address for this network: known before the first poster is asked for, but never waited for long. */
    let located = Promise.resolve();
    function locate() {
      const saved = account;
      located = !saved || !isMedia(saved.credentials) ? Promise.resolve() : Promise.race([media.locate(saved.credentials).then(() => {}, () => {}), new Promise(resolve => setTimeout(resolve, LOCATE_WAIT_MS))]);
    }
    function httpUrl(value) {
      try { const u = new URL(String(value || '').trim()); return (u.protocol === 'http:' || u.protocol === 'https:') && u.hostname ? u : null; } catch { return null; }
    }
    function isPlainM3u(input) {
      if (!input) return false;
      if (input.type === 'file') return true;
      const u = input.type === 'm3u' && httpUrl(input.url);
      return !!u && !(/\/get\.php$/i.test(u.pathname) && u.searchParams.get('username') && u.searchParams.get('password')) && !(input.user && input.pass);
    }
    function fnv(text) { let h = 0x811c9dc5; for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; } return ('0000000' + h.toString(16)).slice(-8); }
    async function fetchText(url, signal) {
      const http = native && plugin('CapacitorHttp');
      if (http) {
        const r = await http.request({ method: 'GET', url, responseType: 'text', headers: { 'User-Agent': (win.__relayUserAgent && win.__relayUserAgent()) || 'RelayTV/2.0' } });
        if (r.status < 200 || r.status >= 300) throw new Error('The playlist server answered ' + r.status + '.');
        return typeof r.data === 'string' ? r.data : String(r.data || '');
      }
      const res = await win.fetch(url, { signal });
      if (!res.ok) throw new Error('The playlist server answered ' + res.status + '.');
      return res.text();
    }
    async function loadMedia(input, signal) {
      const credentials = await media.signIn(input, signal);
      return { credentials, catalog: await media.importCatalog(credentials, input.name, signal) };
    }
    async function loadM3u(input, signal) {
      const parser = win.RelayM3u;
      if (!parser) throw new Error('M3U playlists are not supported in this build.');
      let text, source = '';
      if (input.type === 'file') {
        text = typeof input.content === 'string' ? input.content : '';
        if (!text) throw new Error('Choose an M3U playlist file.');
      } else {
        const u = httpUrl(input.url);
        if (!u) throw new Error('The M3U link is not a valid HTTP or HTTPS URL.');
        if (u.username || u.password) throw new Error('Remove the user name and password from the link.');
        source = u.href;
        text = await fetchText(source, signal);
      }
      if (text.length > M3U_MAX_BYTES) throw new Error('That playlist is too large to import.');
      const name = String(input.name || '').trim().slice(0, 80) || String(input.fileName || '').replace(/\.(m3u8?|txt)$/i, '').slice(0, 80) || 'M3U Playlist';
      const catalog = parser.parseM3u(text, name);
      const host = 'm3u:' + fnv(source || 'file:' + String(input.fileName || name));
      catalog.playlist = { name, host };
      catalog.account = { status: 'Active', expires: null, maxConnections: 0, formats: ['ts'], kind: 'm3u' };
      return { credentials: { kind: 'm3u', host, user: '', pass: '', source, name }, catalog };
    }
    function restoredCredentials(value) {
      if (isMedia(value)) { const saved = mediaLib.restore(value); if (!saved) throw new Error('The saved sign-in cannot be read. Add the playlist again.'); return saved; }
      return isM3u(value) ? { kind: 'm3u', host: String(value.host), user: '', pass: '', source: typeof value.source === 'string' ? value.source : '', name: String(value.name || '') } : clientLib.normalizeConnection(value);
    }
    // A library this device already downloaded for exactly this playlist (shell/ios-accounts.js).
    function savedLibrary(input, credentials) {
      const catalog = input && input.catalog;
      if (!catalog || !clientLib.validCatalog(catalog)) return null;
      const source = credentials ? '' : httpUrl(input.url).href;
      const login = credentials || { kind: 'm3u', host: 'm3u:' + fnv(source), user: '', pass: '', source, name: String(input.name || '') };
      return login.host === catalog.playlist.host ? { credentials: login, catalog: { ...catalog, playlist: { ...catalog.playlist, name: String(input.name || catalog.playlist.name) } } } : null;
    }
    let epg = null;
    let account = null,
      operation = null,
      forgetting = null,
      generation = 0,
      restoreError = null;
    const cache = new Map();
    const cachedAt = new Map();
    const vodCache = new Map();
    // Restoration errors remain visible to reads, but explicit reconnect/forget may repair them.
    const ready = store.read().then(value => {
      if (value && value.credentials && clientLib.validCatalog(value.catalog)) {
        const credentials = restoredCredentials(value.credentials);
        if (credentials.host === value.catalog.playlist.host) account = {
          credentials,
          catalog: value.catalog
        };
        locate();
      }
    }).catch(error => {
      restoreError = error;
    });
    async function get() {
      await ready;
      if (operation) try {
        await operation.promise;
      } catch {}
      if (restoreError) throw restoreError;
      if (!account || !isMedia(account.credentials)) return account ? account.catalog : null;
      await located;
      return mediaLib.catalogWithArt(account.catalog, showArt);
    }
    /** The library as it may be saved: artwork without a token. */
    async function storedCatalog() {
      const shown = await get();
      return shown && account ? account.catalog : null;
    }
    async function connect(input) {
      if (operation || forgetting) throw new Error('A playlist operation is already in progress.');
      const plain = isPlainM3u(input);
      const isServer = isMedia(input);
      const credentials = plain ? null : isServer ? mediaLib.restore(input) : clientLib.normalizeConnection(input);
      const op = {
        controller: new AbortController(),
        committing: false
      };
      // Reserve the mutation lock before the first await, including initial restoration.
      operation = op;
      op.promise = (async () => {
        await ready;
        if (op.controller.signal.aborted) throw new Error('Playlist import cancelled.');
        const saved = isServer && !credentials ? null : savedLibrary(input, credentials);
        const loaded = saved || (isServer ? await loadMedia(input, op.controller.signal) : plain ? await loadM3u(input, op.controller.signal) : { credentials, catalog: await client.importCatalog(credentials, input.name, op.controller.signal) });
        const catalog = loaded.catalog;
        if (op.controller.signal.aborted) throw new Error('Playlist import cancelled.');
        catalog.libraryId = account && account.credentials.host === loaded.credentials.host && account.credentials.user === loaded.credentials.user && account.catalog.libraryId || savedLibraryId(input) || newLibraryId(win);
        catalog.replacesLibrary = !!(account && (account.credentials.host !== loaded.credentials.host || account.credentials.user !== loaded.credentials.user || account.catalog.replacesLibrary));
        // Once atomic persistence starts, report its actual outcome even if Cancel is pressed.
        op.committing = true;
        const next = {
          credentials: loaded.credentials,
          catalog
        };
        await saving; // never let an older library land after this one
        await store.write(next);
        account = next;
        restoreError = null;
        generation++;
        cache.clear();
        vodCache.clear();
        epg = null;
        locate();
        return clientLib.summary(catalog);
      })();
      try {
        return await op.promise;
      } finally {
        if (operation === op) operation = null;
      }
    }
    /** Downloads the connected playlist again without touching the open one. `commit()` puts it in place,
        or answers null when the playlist was changed, removed or refreshed meanwhile. */
    async function prepare() {
      await ready;
      if (!account) throw new Error('No playlist is connected.');
      const from = account, startedAt = generation, plain = isM3u(from.credentials);
      if (plain && !from.credentials.source) return null; // a file: nothing to download
      const { signal } = new AbortController();
      const loaded = isMedia(from.credentials) ? await loadMedia(mediaLib.connectionOf(from.credentials, from.catalog.playlist.name), signal) : plain ? await loadM3u({ type: 'm3u', url: from.credentials.source, name: from.catalog.playlist.name }, signal)
        : { credentials: from.credentials, catalog: await client.importCatalog(from.credentials, from.catalog.playlist.name, signal) };
      const isCurrent = () => account === from && generation === startedAt && !operation && !forgetting;
      return { commit: async () => (isCurrent() ? connect({ ...loginOf(loaded.credentials), name: loaded.catalog.playlist.name, libraryId: from.catalog.libraryId, catalog: loaded.catalog }) : null) };
    }
    function loginOf(credentials) {
      return isMedia(credentials) ? mediaLib.connectionOf(credentials) : isM3u(credentials) ? { type: 'm3u', url: credentials.source } : { ...credentials };
    }
    async function refresh() {
      await ready;
      if (!account) throw new Error('No playlist is connected.');
      if (isMedia(account.credentials)) return connect(mediaLib.connectionOf(account.credentials, account.catalog.playlist.name));
      if (isM3u(account.credentials)) {
        if (!account.credentials.source) throw new Error('This playlist was imported from a file. Add the file again to update it.');
        return connect({ type: 'm3u', url: account.credentials.source, name: account.catalog.playlist.name });
      }
      return connect({
        ...account.credentials,
        name: account.catalog.playlist.name
      });
    }
    async function guide(ids) {
      await ready;
      if (restoreError) throw restoreError;
      if (!account) throw new Error('No playlist is connected.');
      if (isM3u(account.credentials) || isMedia(account.credentials)) return {}; // M3U guide data comes from XMLTV sources (tvg-id)
      const saved = account;
      if (!epg) epg = clientLib.createEpgCache(id => client.shortEpg(saved.credentials, id, 4));
      return epg.get(ids);
    }
    async function forget() {
      if (forgetting) return forgetting;
      const run = (async () => {
        await ready;
        if (operation) try {
          await operation.promise;
        } catch {}
        await saving;
        await store.clear();
        account = null;
        restoreError = null;
        generation++;
        cache.clear();
        vodCache.clear();
        epg = null;
        return {
          connected: false
        };
      })();
      // The async body first awaits ready, so this lock is installed synchronously.
      forgetting = run;
      try {
        return await run;
      } finally {
        forgetting = null;
      }
    }
    async function series(id) {
      await ready;
      if (restoreError) throw restoreError;
      id = Number(id);
      if (!account || !account.catalog.series.some(s => s.id === id)) throw new Error('This series is not in the connected library.');
      if (cache.has(id) && Date.now() - cachedAt.get(id) < SERIES_TTL_MS) return cache.get(id);
      const version = generation;
      const saved = account;
      const request = isMedia(saved.credentials) ? media.series(saved.credentials, refs(), id).then(r => { if (version === generation) rememberRefs(r.refs); return mediaLib.withArt(r.detail, showArt); }) : client.series(saved.credentials, id);
      const pending = request.then(result => {
        if (version !== generation) throw new Error('The connected playlist changed.');
        return result;
      }).catch(err => {
        if (cache.get(id) === pending) cache.delete(id);
        throw err;
      });
      cache.set(id, pending);
      cachedAt.set(id, Date.now());
      return pending;
    }
    async function vod(id) {
      await ready;
      if (restoreError) throw restoreError;
      id = Number(id);
      if (!account || !account.catalog.movies.some(m => m.id === id)) throw new Error('This movie is not in the connected library.');
      if (vodCache.has(id)) return vodCache.get(id);
      const version = generation;
      const saved = account;
      const request = isMedia(saved.credentials) ? media.vod(saved.credentials, refs(), id).then(r => mediaLib.withArt(r, showArt)) : client.vod(saved.credentials, id);
      const pending = request.then(result => {
        if (version !== generation) throw new Error('The connected playlist changed.');
        return result;
      }).catch(err => {
        if (vodCache.get(id) === pending) vodCache.delete(id);
        throw err;
      });
      vodCache.set(id, pending);
      return pending;
    }
    async function accountInfo() {
      await ready;
      if (restoreError) throw restoreError;
      if (!account) throw new Error('No playlist is connected.');
      if (isMedia(account.credentials)) return media.accountInfo(account.credentials, account.catalog);
      if (isM3u(account.credentials)) return { status: 'Active', typeLabel: 'M3U', message: 'M3U playlist · ' + account.catalog.counts.live + ' channels', trial: false, expires: null, created: null, activeConnections: 0, maxConnections: 0, formats: [], server: 'M3U playlist', timezone: '' };
      return client.accountSummary(account.credentials, undefined, 20000);
    }
    return Object.freeze({
      kind: native ? 'capacitor' : 'browser',
      provider: Object.freeze({
        connect,
        refresh,
        prepare,
        cancel: () => {
          if (operation && !operation.committing) operation.controller.abort();
        },
        status: async () => {
          const catalog = await get();
          return {
            connected: !!catalog,
            playlist: catalog && catalog.playlist,
            counts: catalog && catalog.counts,
            importedAt: catalog && catalog.importedAt
          };
        },
        forget,
        account: accountInfo,
        // TV setup from this device (shell/pair-ui.js): the connected playlist's login, sent once to the TV.
        exportConnection: async () => {
          await ready;
          if (account && isMedia(account.credentials)) return mediaLib.connectionOf(account.credentials, account.catalog.playlist.name);
          if (account && isM3u(account.credentials)) return account.credentials.source ? { name: account.catalog.playlist.name, url: account.credentials.source, user: '', pass: '', type: 'm3u' } : null;
          return account ? {
            name: account.catalog.playlist.name,
            url: account.credentials.host,
            user: account.credentials.user,
            pass: account.credentials.pass
          } : null;
        },
        // Plex sign-in with a code (shell/media-plex.js): connect({ type: 'plex', pin, server }) afterwards.
        plexStart: () => media.plexStart(),
        plexPoll: id => media.plexPoll(id),
        /** Why a title does not play; '' when there is nothing to add. */
        explain: async (kind, id, ext) => account && isMedia(account.credentials) ? media.explain(account.credentials, refs(), kind, id, ext) : ''
      }),
      catalog: Object.freeze({
        get,
        stored: storedCatalog
      }),
      artUrl: showArt,
      vpn: vpnPlugin ? Object.freeze({
        status: () => vpnPlugin.status(),
        connect: () => vpnPlugin.connect(),
        disconnect: () => vpnPlugin.disconnect(),
        importConfig: (config) => vpnPlugin.importConfig(config),
        removeConfig: () => vpnPlugin.removeConfig()
      }) : undefined,
      series: Object.freeze({
        get: series
      }),
      vod: Object.freeze({
        get: vod
      }),
      epg: Object.freeze({
        get: guide
      }),
      streamUrl: (kind, id, ext) => {
        if (account && isMedia(account.credentials)) return media.streamUrl(account.credentials, refs(), kind, id, ext);
        if (account && isM3u(account.credentials)) {
          const entry = kind === 'live' && account.catalog.liveStreams.find(x => x.id === Number(id));
          const direct = entry && httpUrl(entry.url);
          if (!direct) return null;
          return win.__relayLiveProxyBase && !win.RelayM3u.isVideoFile(direct.href) ? win.__relayLiveProxyBase + '?u=' + encodeURIComponent(direct.href) : direct.href;
        }
        if (kind === 'live' && account && win.__relayLiveProxyBase) {
          return win.__relayLiveProxyBase + '?u=' + encodeURIComponent(clientLib.streamUrl(account.credentials, 'live', id, 'ts'));
        }
        if (kind === 'live' && account) {
          // Native HLS avoids fetching TS via the WebView's CORS-constrained fetch API.
          // Providers without HLS still require a compatible TS player and transport.
          const formats = account.catalog.account && account.catalog.account.formats;
          const supportsHls = Array.isArray(formats) && formats.some(format => String(format).toLowerCase() === 'm3u8');
          let nativeHls = native;
          if (!nativeHls && win.document) {
            const video = win.document.createElement('video');
            nativeHls = !!video.canPlayType('application/vnd.apple.mpegurl');
          }
          const wanted = nativeHls && win.__relayLiveFormat ? win.__relayLiveFormat() : ''; // the iPhone's live format setting
          ext = wanted || (supportsHls && nativeHls ? 'm3u8' : 'ts');
        }
        return clientLib.streamUrl(account && account.credentials, kind, id, ext);
      }
    });
  }
  return {
    createRuntime
  };
});
