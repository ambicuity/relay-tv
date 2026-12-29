// Runs after every `cap copy` / `cap sync` (npm hook "capacitor:copy:after" in mobile/package.json).
// The iPhone app has its own front end: this puts www/ios in place of the shared phone bundle (and the
// Android TV bundle inside it), keeping the files Capacitor itself writes.
import { cp, readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FROM_CAPACITOR = new Set(['cordova.js', 'cordova_plugins.js', 'plugins']);

export async function stageIos(source, target) {
  if (!(await stat(path.join(source, 'index.html')).catch(() => null))) throw new Error('www/ios is missing: run "npm run build:www" first');
  for (const name of await readdir(target)) if (!FROM_CAPACITOR.has(name)) await rm(path.join(target, name), { recursive: true });
  await cp(source, target, { recursive: true });
}
if (process.argv[1] === fileURLToPath(import.meta.url) && process.env.CAPACITOR_PLATFORM_NAME === 'ios') {
  await stageIos(path.join(ROOT, 'www', 'ios'), path.join(ROOT, 'mobile', 'ios', 'App', 'App', 'public'));
  console.log('[ios] staged www/ios into the iPhone app');
}
