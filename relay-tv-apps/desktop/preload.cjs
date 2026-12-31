'use strict';
const { contextBridge, ipcRenderer } = require('electron');
// The Mac App Store version cannot change the refresh rate or start a VPN (desktop/store.cjs).
const isStoreBuild = process.argv.includes('--relay-store');
const WINDOW_ACTIONS = ['close', 'minimize', 'toggleFullScreen', 'zoom'];
contextBridge.exposeInMainWorld('relayShell', Object.freeze({
  kind: 'electron',
  isStoreBuild,
  platform: process.platform,
  versions: Object.freeze({ electron: process.versions.electron, chrome: process.versions.chrome }),
  // The design's own window controls/shortcuts drive the real OS window through these.
  window: Object.freeze({
    ...Object.fromEntries(WINDOW_ACTIONS.map((action) => [action, () => ipcRenderer.invoke('relay:window', action)])),
    isFullScreen: () => ipcRenderer.invoke('relay:window', 'isFullScreen'),
    onFullScreen: (handler) => { ipcRenderer.on('relay:fullscreen', (_e, on) => handler(!!on)); },
  }),
  // The screen's refresh rate, in full screen only (shell/frame-rate.js).
  ...(isStoreBuild ? {} : { display: Object.freeze({
    modes: () => ipcRenderer.invoke('relay:display', 'modes'),
    set: (mode) => ipcRenderer.invoke('relay:display', 'set', Number(mode && mode.id)),
    reset: () => ipcRenderer.invoke('relay:display', 'reset'),
  }) }),
  // Relay Pro, sold by the App Store (desktop/purchase.cjs), and its Dock icons.
  ...(isStoreBuild ? { pro: Object.freeze({
    status: () => ipcRenderer.invoke('relay:pro', 'status'),
    price: () => ipcRenderer.invoke('relay:pro', 'price'),
    buy: () => ipcRenderer.invoke('relay:pro', 'buy'),
    restore: () => ipcRenderer.invoke('relay:pro', 'restore'),
    setIcon: (name) => ipcRenderer.invoke('relay:pro', 'icon', String(name)),
    onOwned: (handler) => { ipcRenderer.on('relay:pro-owned', (_e, owned) => handler({ owned: !!owned })); },
  }) } : {}),
  // Playlist provider (Xtream Codes) and the imported catalog, handled in the main process.
  provider: Object.freeze({
    connect: (cfg) => ipcRenderer.invoke('relay:provider', 'connect', cfg),
    cancel: () => ipcRenderer.invoke('relay:provider', 'cancel'),
    refresh: () => ipcRenderer.invoke('relay:provider', 'refresh'),
    status: () => ipcRenderer.invoke('relay:provider', 'status'),
    forget: () => ipcRenderer.invoke('relay:provider', 'forget'),
    account: () => ipcRenderer.invoke('relay:provider', 'account'),
    plexStart: () => ipcRenderer.invoke('relay:provider', 'plexStart'),
    plexPoll: (id) => ipcRenderer.invoke('relay:provider', 'plexPoll', String(id)),
    explain: (kind, id, ext) => ipcRenderer.invoke('relay:provider', 'explain', { kind, id: Number(id), ext }),
    relaunch: () => ipcRenderer.invoke('relay:provider', 'relaunch'),
    saved: () => ipcRenderer.invoke('relay:provider', 'saved'),
    switchTo: (key) => ipcRenderer.invoke('relay:provider', 'switch', String(key)),
    removeSaved: (key) => ipcRenderer.invoke('relay:provider', 'removeSaved', String(key)),
  }),
  catalog: Object.freeze({ get: () => ipcRenderer.invoke('relay:catalog') }),
  series: Object.freeze({ get: (id) => ipcRenderer.invoke('relay:series', id) }),
  vod: Object.freeze({ get: (id) => ipcRenderer.invoke('relay:vod', id) }),
  epg: Object.freeze({ get: (ids) => ipcRenderer.invoke('relay:epg', ids) }),
  media: Object.freeze({
    info: (kind, id, ext) => ipcRenderer.invoke('relay:media', kind, id, ext),
    streamUrl: (kind, id, ext) => ipcRenderer.invoke('relay:media-url', kind, id, ext),
    hash: (kind, id, ext) => ipcRenderer.invoke('relay:media-hash', kind, id, ext),
    release: () => ipcRenderer.invoke('relay:media-release'),
  }),
  // HTTP for the subtitle service only (allow-listed in the main process).
  net: Object.freeze({ request: (req) => ipcRenderer.invoke('relay:net', req) }),
  clipboard: Object.freeze({ writeText: (text) => ipcRenderer.invoke('relay:clipboard', String(text)) }),
  // Offline downloads (queue, folder, progress events) handled in the main process.
  downloads: Object.freeze({
    list: () => ipcRenderer.invoke('relay:downloads', 'list'),
    add: (spec) => ipcRenderer.invoke('relay:downloads', 'add', spec),
    pause: (id) => ipcRenderer.invoke('relay:downloads', 'pause', id),
    resume: (id) => ipcRenderer.invoke('relay:downloads', 'resume', id),
    remove: (id) => ipcRenderer.invoke('relay:downloads', 'remove', id),
    removeAll: () => ipcRenderer.invoke('relay:downloads', 'removeAll'),
    usage: () => ipcRenderer.invoke('relay:downloads', 'usage'),
    chooseFolder: () => ipcRenderer.invoke('relay:downloads', 'chooseFolder'),
    setFolder: (dir) => ipcRenderer.invoke('relay:downloads', 'setFolder', dir),
    reveal: (file) => ipcRenderer.invoke('relay:downloads', 'reveal', file),
    openFolder: () => ipcRenderer.invoke('relay:downloads', 'openFolder'),
    onChange: (handler) => { ipcRenderer.on('relay:downloads', (_e, snapshot) => handler(snapshot)); },
  }),
  // Local DVR (desktop/dvr.cjs): the renderer's timer list in, recordings and their status out.
  // A finished recording plays from app://relay/recording/<id>.
  dvr: Object.freeze({
    setTimers: (list) => ipcRenderer.invoke('relay:dvr', 'setTimers', Array.isArray(list) ? list : []),
    list: () => ipcRenderer.invoke('relay:dvr', 'list'),
    remove: (id) => ipcRenderer.invoke('relay:dvr', 'remove', String(id || '')),
    folder: () => ipcRenderer.invoke('relay:dvr', 'folder'),
    chooseFolder: () => ipcRenderer.invoke('relay:dvr', 'chooseFolder'),
    setQuota: (gb) => ipcRenderer.invoke('relay:dvr', 'setQuota', Number(gb)),
    usage: () => ipcRenderer.invoke('relay:dvr', 'usage'),
    playbackUrl: (id) => `app://relay/recording/${encodeURIComponent(String(id || ''))}`,
    onChange: (handler) => { ipcRenderer.on('relay:dvr', (_e, snapshot) => handler(snapshot)); },
  }),
  xmltv: Object.freeze({ load: (url) => ipcRenderer.invoke('relay:xmltv', url) }),
  // Send this playlist and synced settings to a TV on the local network (desktop/pair.cjs).
  pair: Object.freeze({ send: (host, port, code, bundle) => ipcRenderer.invoke('relay:pair', host, port, code, bundle) }),
  secrets: Object.freeze({ get: (slot) => ipcRenderer.invoke('relay:secrets', 'get', slot), set: (slot, value) => ipcRenderer.invoke('relay:secrets', 'set', slot, value) }),
  // VPN tunnel bridge (desktop/vpn.cjs via relay:vpn): no arguments — the main process reads the
  // saved configuration from protected storage itself, so keys never cross into the renderer.
  ...(isStoreBuild ? {} : { vpn: Object.freeze({
    status: () => ipcRenderer.invoke('relay:vpn', 'status'),
    connect: () => ipcRenderer.invoke('relay:vpn', 'connect'),
    disconnect: () => ipcRenderer.invoke('relay:vpn', 'disconnect'),
    // Fastest servers first for providers with a built-in list: [{ id, ms }] (TCP connect time).
    rank: (providerId) => ipcRenderer.invoke('relay:vpn', 'rank', String(providerId || '')),
  }) }),
  storage: Object.freeze({ sizes: () => ipcRenderer.invoke('relay:storage', 'sizes'), clear: (kind) => ipcRenderer.invoke('relay:storage', 'clear', kind) }),
  onBack: (handler) => { ipcRenderer.on('relay:back', () => handler()); },
  // Help ▸ Show First-Run Setup Again
  onOnboardingReset: (handler) => { ipcRenderer.on('relay:onboarding-reset', () => handler()); },
}));
