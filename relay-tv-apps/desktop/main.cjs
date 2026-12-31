// Relay TV desktop shell (macOS + Windows). Serves the 1:1 design bundle from
// www/ over a private app:// scheme so fetch/CSS/mask-image behave like http.
'use strict';
const { app, BrowserWindow, Menu, protocol, net, session, shell, nativeTheme, ipcMain, clipboard, dialog } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');
const provider = require('./provider.cjs');
const storage = require('./storage.cjs');
const logos = require('./logos.cjs');
const secrets = require('./secrets.cjs');
const { isStoreBuild, createFolderAccess, downloadsDir } = require('./store.cjs');
const vpn = isStoreBuild ? null : require('./vpn.cjs');
const xmltv = require('./xmltv.cjs');
const pair = require('./pair.cjs');
const { createAppDvr } = require('./dvr.cjs');

// Tests point this at a scratch directory so they never touch the user's playlist or settings.
if (process.env.RELAY_USER_DATA) app.setPath('userData', process.env.RELAY_USER_DATA);

const APP_SCHEME = 'app';
const APP_HOST = 'relay';
const APP_ORIGIN = `${APP_SCHEME}://${APP_HOST}`;
const WWW_DIR = resolveWwwDir();
const WINDOW = { width: 1440, height: 900, minWidth: 960, minHeight: 600, background: '#1c1c1f' };
// The design draws its traffic lights at (20px, 18px); the real macOS ones go in the same spot.
const TRAFFIC_LIGHTS = { x: 20, y: 18 };
const WINDOW_ACTIONS = {
  close: (win) => win.close(),
  minimize: (win) => win.minimize(),
  toggleFullScreen: (win) => win.setFullScreen(!win.isFullScreen()),
  zoom: (win) => (win.isMaximized() ? win.unmaximize() : win.maximize()),
  isFullScreen: (win) => win.isFullScreen(),
};
// The dc-runtime compiles the design's logic with `new Function`, hence 'unsafe-eval';
// the design is styled inline, hence 'unsafe-inline' for styles only.
const CSP = [
  `default-src 'self' ${APP_ORIGIN}`,
  `script-src 'self' ${APP_ORIGIN} 'unsafe-eval'`,
  `style-src 'self' ${APP_ORIGIN} 'unsafe-inline'`,
  `img-src 'self' ${APP_ORIGIN} data: blob: https: http:`,
  `media-src 'self' ${APP_ORIGIN} blob:`,
  `font-src 'self' ${APP_ORIGIN} data:`,
  // TMDB (cast photos, shell/tmdb.js) and Trakt (shell/trakt.js) answer CORS requests; every other network call goes through the main process.
  `connect-src 'self' ${APP_ORIGIN} https://api.themoviedb.org https://api.trakt.tv`,
  `object-src 'none'`,
  `base-uri 'none'`,
].join('; ');

function resolveWwwDir() {
  const staged = path.join(__dirname, 'www');
  if (fs.existsSync(path.join(staged, 'index.html'))) return staged;
  const built = path.join(__dirname, '..', 'www', 'desktop');
  if (fs.existsSync(path.join(built, 'index.html'))) return built;
  throw new Error('Relay TV: web bundle not found. Run `npm run build:www` in relay-tv-apps first.');
}

protocol.registerSchemesAsPrivileged([
  { scheme: APP_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
]);

function isExternal(url) { return /^https?:\/\//i.test(url); }

async function serveBundle(request) {
  const url = new URL(request.url);
  if (url.host !== APP_HOST) return new Response('Not found', { status: 404 });
  let pathname;
  try { pathname = decodeURIComponent(url.pathname); } catch { return new Response('Bad request', { status: 400 }); }
  // app://relay/stream/<live|movie|series>/<id>[.<ext>] -> provider stream (same origin for the player)
  const stream = /^\/stream\/(live|movie|series)\/([^/]+)$/.exec(pathname);
  if (stream) { notePlayback(stream[1], stream[2]); return provider.proxyStream(request, stream[1], stream[2]); }
  // app://relay/recording/<id> -> a finished DVR recording from disk (byte ranges, desktop/dvr.cjs)
  const recording = /^\/recording\/([^/]+)$/.exec(pathname);
  if (recording) return dvr ? dvr.serveRecording(request, recording[1]) : new Response('Not found', { status: 404 });
  const subs = /^\/subs\/(movie|series)\/([^/]+)$/.exec(pathname);
  if (subs) return provider.proxySubtitles(request, subs[1], subs[2]);
  // app://relay/logo?u=<url> -> a channel logo from the app's own origin (readable pixels for the badge colour)
  if (pathname === '/logo') return logos.proxyLogo(request);
  // app://relay/art?p=<path> -> a poster from the connected Plex server (its token stays in this process)
  if (pathname === '/art') return provider.proxyArt(url.searchParams.get('p') || '');
  if (pathname === '/' || pathname === '') pathname = '/index.html';
  const file = path.normalize(path.join(WWW_DIR, pathname));
  if (!file.startsWith(WWW_DIR + path.sep)) return new Response('Forbidden', { status: 403 });
  let stat;
  try { stat = fs.statSync(file); } catch { return new Response('Not found', { status: 404 }); }
  if (!stat.isFile()) return new Response('Not found', { status: 404 });
  const res = await net.fetch(pathToFileURL(file).toString());
  const headers = new Headers(res.headers);
  if (file.endsWith('.html')) headers.set('Content-Security-Policy', CSP);
  return new Response(res.body, { status: res.status, headers });
}

function showMainWindow() {
  const win = BrowserWindow.getAllWindows()[0];
  if (!win) return createWindow();
  if (win.isMinimized()) win.restore();
  win.show();
}
function buildMenu() {
  const isMac = process.platform === 'darwin';
  // Deliberately omits roles whose default accelerators the design already
  // uses for its own shortcuts (⌘W, ⌘M, ⌘0, ⌃⌘F, ⌥⌘I, ⌘, …).
  const viewItems = [{ role: 'reload' }];
  if (!app.isPackaged) viewItems.push({ label: 'Toggle Developer Tools', accelerator: 'F12', click: (_item, win) => win && win.webContents.toggleDevTools() });
  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    { role: 'editMenu' },
    { label: 'View', submenu: viewItems },
    { label: 'Window', submenu: isMac ? [
      // No shortcuts here: a menu's ⌘W and ⌘M would run before the design's own (⌘W closes Settings first).
      { label: 'Minimize', click: (_item, win) => win && win.minimize() },
      { role: 'zoom' },
      { label: 'Close', click: (_item, win) => win && win.close() },
      { type: 'separator' },
      { label: 'Relay TV', click: showMainWindow },
      { role: 'front' },
    ] : [{ role: 'zoom' }, { role: 'quit' }] },
    { role: 'help', submenu: [{ label: 'Show First-Run Setup Again', click: (_item, win) => win && win.webContents.send('relay:onboarding-reset') }] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
  const isMac = process.platform === 'darwin';
  const win = new BrowserWindow({
    width: WINDOW.width, height: WINDOW.height, minWidth: WINDOW.minWidth, minHeight: WINDOW.minHeight,
    // macOS: hidden title bar with native traffic lights over the design's own. Windows: frameless;
    // the design's shortcuts (Ctrl+W / Ctrl+M / Ctrl+Shift+F) drive the window instead.
    ...(isMac ? { titleBarStyle: 'hidden', trafficLightPosition: TRAFFIC_LIGHTS } : { frame: false }),
    show: false, backgroundColor: WINDOW.background, title: 'Relay TV',
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), additionalArguments: isStoreBuild ? ['--relay-store'] : [], contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
  });
  win.setMenuBarVisibility(false);
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isExternal(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  const guardNavigation = (event, url) => {
    if (url.startsWith(`${APP_ORIGIN}/`)) return;
    event.preventDefault();
    if (isExternal(url)) shell.openExternal(url);
  };
  win.webContents.on('will-navigate', guardNavigation);
  win.webContents.on('will-redirect', guardNavigation);
  // Trackpad "swipe between pages" (macOS) and the mouse/keyboard back button (Windows) act as Back.
  win.on('swipe', (_event, direction) => { if (direction === 'left') win.webContents.send('relay:back'); });
  // The player's fullscreen button shows the real window state.
  win.on('enter-full-screen', () => win.webContents.send('relay:fullscreen', true));
  win.on('leave-full-screen', () => { displayRate.release(); win.webContents.send('relay:fullscreen', false); });
  win.on('closed', () => displayRate.release());
  win.on('app-command', (event, command) => { if (command === 'browser-backward') { event.preventDefault(); win.webContents.send('relay:back'); } });
  win.loadURL(`${APP_ORIGIN}/index.html`);
  return win;
}

// Relay Pro exists only where Apple sells it. It listens from the start: Apple may deliver a purchase at any time.
if (isStoreBuild) {
  const { createPurchase, createDockIcon } = require('./purchase.cjs');
  // RELAY_TEST_STORE: a stand-in for the App Store, for tests from the source only.
  const store = !app.isPackaged && process.env.RELAY_TEST_STORE ? require(process.env.RELAY_TEST_STORE) : require('electron').inAppPurchase;
  const purchase = createPurchase({ store, file: path.join(app.getPath('userData'), 'pro.json'), notify: (owned) => BrowserWindow.getAllWindows().forEach((w) => w.webContents.send('relay:pro-owned', owned)) });
  const dockIcon = createDockIcon({ app, folder: path.join(__dirname, 'pro-icons') });
  ipcMain.handle('relay:pro', (_event, op, payload) => {
    switch (op) {
      case 'status': return purchase.status();
      case 'price': return purchase.price();
      case 'buy': return purchase.buy();
      case 'restore': return purchase.restore();
      case 'icon': return dockIcon.set(payload, purchase.status().owned);
      default: throw new Error(`relay:pro: unknown op ${String(op)}`);
    }
  });
}

ipcMain.handle('relay:provider', async (_event, op, payload) => {
  switch (op) {
    case 'connect': return provider.connect(payload || {});
    case 'cancel': return provider.cancelConnect();
    case 'refresh': return provider.refresh();
    case 'status': return provider.status();
    case 'forget': return provider.forget();
    case 'account': return provider.accountInfo();
    case 'plexStart': return provider.plexStart();
    case 'plexPoll': return provider.plexPoll(String(payload));
    case 'explain': return provider.explain(payload && payload.kind, payload && payload.id, payload && payload.ext);
    case 'saved': return provider.savedAccounts();
    case 'switch': if (typeof payload !== 'string' || payload.length > 600) throw new Error('Choose a saved playlist.'); return provider.switchAccount(payload);
    case 'removeSaved': if (typeof payload !== 'string' || payload.length > 600) throw new Error('Choose a saved playlist.'); return provider.removeSavedAccount(payload);
    // After macOS Keychain refused the key: a fresh launch asks again ("Always Allow").
    case 'relaunch': if (!isStoreBuild) app.relaunch(); app.quit(); return true; // the sandbox cannot start it again
    default: throw new Error(`relay:provider: unknown op ${String(op)}`);
  }
});
// ---- folders the viewer picks; the App Store's sandbox needs their permission kept (desktop/store.cjs) ----
let folderAccess = null;
async function pickFolder(sender, title, current) {
  const result = await dialog.showOpenDialog(BrowserWindow.fromWebContents(sender), { title, buttonLabel: 'Use This Folder', defaultPath: current, properties: ['openDirectory', 'createDirectory'], securityScopedBookmarks: isStoreBuild });
  if (result.canceled || !result.filePaths[0]) return '';
  if (folderAccess) folderAccess.remember(result.filePaths[0], (result.bookmarks || [])[0]);
  return result.filePaths[0];
}
ipcMain.handle('relay:catalog', async () => {
  const catalog = await provider.windowCatalog();
  return catalog || (provider.credentialState() === 'locked' ? { locked: true, playlist: provider.lockedPlaylist() } : null);
});
ipcMain.handle('relay:series', (_event, id) => provider.getSeries(id));
ipcMain.handle('relay:vod', (_event, id) => provider.getVod(id));
ipcMain.handle('relay:epg', (_event, ids) => provider.getEpg(ids));
ipcMain.handle('relay:media', (_event, kind, id, ext) => provider.mediaInfo(kind, id, ext));
ipcMain.handle('relay:media-url', (_event, kind, id, ext) => provider.streamUrlFor(kind, id, ext));
ipcMain.handle('relay:media-release', () => { playbackActive = false; return provider.playerClosed(); });
ipcMain.handle('relay:downloads', async (event, op, payload) => {
  if (op === 'chooseFolder') {
    const dir = await pickFolder(event.sender, 'Choose a download folder', (await provider.downloadsOp('list')).folder);
    return dir ? provider.downloadsOp('setFolder', dir) : provider.downloadsOp('list');
  }
  if (op === 'reveal') { const file = String(payload || ''); if (path.isAbsolute(file) && fs.existsSync(file)) shell.showItemInFolder(file); return null; }
  if (op === 'openFolder') { const dir = (await provider.downloadsOp('list')).folder; fs.mkdirSync(dir, { recursive: true }); await shell.openPath(dir); return null; }
  return provider.downloadsOp(op, payload);
});
// Download progress reaches every window as it happens.
provider.onDownloadsChange((snapshot) => BrowserWindow.getAllWindows().forEach((w) => w.webContents.send('relay:downloads', snapshot)));
ipcMain.handle('relay:media-hash', (_event, kind, id, ext) => provider.subtitleHash(kind, id, ext));
ipcMain.handle('relay:net', (_event, req) => provider.netRequest(req));
ipcMain.handle('relay:clipboard', (_event, text) => { clipboard.writeText(String(text).slice(0, 4096)); });
ipcMain.handle('relay:storage', (_event, op, kind) => op === 'clear' ? storage.clear(kind) : storage.sizes());
ipcMain.handle('relay:xmltv', (_event, url) => xmltv.load(url));
ipcMain.handle('relay:pair', (_event, host, port, code, bundle) => pair.send(host, port, code, bundle));
ipcMain.handle('relay:secrets', (_event, op, slot, value) => op === 'set' ? secrets.set(slot, value) : secrets.get(slot));
// VPN tunnel bridge (desktop/vpn.cjs): the renderer asks, the main process holds the keys.
ipcMain.handle('relay:vpn', (_event, op, arg) => {
  if (!vpn) throw new Error('This version has no VPN. Use your provider’s app.');
  if (op === 'rank') return vpn.rank(typeof arg === 'string' ? arg.slice(0, 40) : '');
  if (op === 'connect') return vpn.connect();
  if (op === 'disconnect') return vpn.disconnect();
  if (op === 'status' || op === undefined) return vpn.status();
  throw new Error(`relay:vpn: unknown op ${String(op)}`);
});

// ---- DVR (desktop/dvr.cjs): the renderer pushes its timer schedule; the main process records ----
// Playback that holds a provider connection (a streamed title, not a downloaded file): a recording
// on a single-connection account fails instead of taking the connection from the viewer.
let dvr = null, playbackActive = false, dvrSleepBlock = null;
function notePlayback(kind, idWithExt) { if (kind === 'live' || !provider.downloadedFile(kind, idWithExt)) playbackActive = true; }
function startDvr() {
  const { powerSaveBlocker } = require('electron');
  dvr = createAppDvr({
    userData: app.getPath('userData'),
    defaultDir: path.join(isStoreBuild ? downloadsDir(app) : app.getPath('videos'), 'Relay TV Recordings'), // the sandbox opens Downloads, not Movies
    provider,
    isPlaybackActive: () => playbackActive,
    onChange: (snapshot) => {
      // Keep the Mac awake while something records.
      if (snapshot.recordingNow > 0 && dvrSleepBlock === null) dvrSleepBlock = powerSaveBlocker.start('prevent-app-suspension');
      if (snapshot.recordingNow === 0 && dvrSleepBlock !== null) { powerSaveBlocker.stop(dvrSleepBlock); dvrSleepBlock = null; }
      BrowserWindow.getAllWindows().forEach((w) => w.webContents.send('relay:dvr', snapshot));
    },
    log: (msg) => console.warn('[dvr]', msg),
  });
}
const DVR_OPS = {
  setTimers: (list) => dvr.setTimers(list),
  list: () => dvr.list(),
  remove: (id) => dvr.remove(id),
  folder: () => { const s = dvr.list(); return { folder: s.folder, defaultFolder: s.defaultFolder }; },
  setQuota: (gb) => dvr.setQuota(gb),
  usage: () => dvr.usage(),
};
ipcMain.handle('relay:dvr', async (event, op, payload) => {
  if (!dvr) throw new Error('Recording is not ready yet.');
  if (op === 'chooseFolder') {
    const dir = await pickFolder(event.sender, 'Choose a recordings folder', dvr.folder);
    if (dir) await dvr.setFolder(dir);
    return DVR_OPS.folder();
  }
  if (typeof op !== 'string' || !Object.prototype.hasOwnProperty.call(DVR_OPS, op)) throw new Error(`relay:dvr: unknown op ${String(op)}`);
  return DVR_OPS[op](payload);
});

ipcMain.handle('relay:window', (event, action) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const run = Object.prototype.hasOwnProperty.call(WINDOW_ACTIONS, action) ? WINDOW_ACTIONS[action] : null;
  if (!win || !run) throw new Error(`relay:window: unknown action ${String(action)}`);
  return run(win);
});

// The screen the window fills; its rate is only ever changed in full screen.
const displayRate = isStoreBuild ? { release() {} } : require('./display-rate.cjs').createDisplayRate();
ipcMain.handle('relay:display', (event, action, mode) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (action === 'reset' || isStoreBuild) return displayRate.release();
  if (!win || !win.isFullScreen()) return action === 'modes' ? { current: null, modes: [] } : Promise.reject(new Error('Only in full screen.'));
  const { screen } = require('electron');
  const display = screen.getDisplayMatching(win.getBounds());
  const center = { x: Math.round(display.bounds.x + display.bounds.width / 2), y: Math.round(display.bounds.y + display.bounds.height / 2) };
  const target = { id: display.id, ...(process.platform === 'win32' ? screen.dipToScreenPoint(center) : center) };
  if (action === 'modes') return displayRate.modes(target);
  if (action === 'set') return displayRate.hold(target, mode);
  throw new Error(`relay:display: unknown action ${String(action)}`);
});

app.whenReady().then(() => {
  // Files the page saves (diagnostic report, encrypted backup) get the system Save dialog; test runs
  // set RELAY_TEST_DOWNLOAD_DIR so the file lands there without a dialog.
  session.defaultSession.on('will-download', (_event, item) => {
    const dir = process.env.RELAY_TEST_DOWNLOAD_DIR;
    if (dir) item.setSavePath(path.join(dir, path.basename(item.getFilename())));
  });
  nativeTheme.themeSource = 'system';
  protocol.handle(APP_SCHEME, serveBundle);
  if (isStoreBuild) { folderAccess = createFolderAccess({ file: path.join(app.getPath('userData'), 'folders.json'), app }); folderAccess.restore(); }
  startDvr();
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  buildMenu();
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

// Temp files of the VOD cache are removed on quit (synchronously: quitting is never delayed).
app.on('will-quit', () => provider.shutdownSync());
app.on('will-quit', () => displayRate.release());
// A capture still running is recorded as interrupted; its partial file is finalized next launch.
app.on('will-quit', () => { if (dvr) dvr.close(); });
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
