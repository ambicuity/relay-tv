// The Mac App Store version runs in Apple's sandbox: it may open only its own files, the Downloads folder and
// folders the viewer picks, and it cannot start a VPN or change the screen's refresh rate.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

/** RELAY_STORE_BUILD=1 shows the same version from the source, for tests. */
const isStoreBuild = process.mas === true || process.env.RELAY_STORE_BUILD === '1';
const MAX_FOLDERS = 20; // earlier folders stay readable: finished files are not moved

/** Keeps the permission for picked folders (macOS "bookmarks") across restarts. */
function createFolderAccess({ file, app, warn = console.warn }) {
  function load() { try { const list = JSON.parse(fs.readFileSync(file, 'utf8')); return Array.isArray(list) ? list.filter((x) => x && typeof x.path === 'string' && typeof x.bookmark === 'string') : []; } catch { return []; } }
  function open(entry) { try { app.startAccessingSecurityScopedResource(entry.bookmark); } catch (err) { warn(`[store] folder not available: ${err.message}`); } }
  return Object.freeze({
    remember(folder, bookmark) {
      if (!bookmark) return;
      const entry = { path: folder, bookmark }, list = load().filter((x) => x.path !== folder).concat(entry).slice(-MAX_FOLDERS);
      fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(list)); open(entry);
    },
    restore() { load().forEach(open); },
  });
}
/** The Downloads folder. In the sandbox its path is a link inside the app's own storage: show the real one. */
function downloadsDir(app) {
  const dir = app.getPath('downloads');
  if (!isStoreBuild) return dir;
  try { return fs.realpathSync(dir); } catch { return dir; }
}
module.exports = { isStoreBuild, createFolderAccess, downloadsDir };
