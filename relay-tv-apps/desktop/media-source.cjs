// Plex, Jellyfin and Emby for the desktop provider: the shared clients (shell/media-server.js) with this
// app's network access. Tokens stay in the main process; the window gets artwork through app://relay/art.
'use strict';
const path = require('node:path');
const fs = require('node:fs');

const ART_ORIGIN = 'app://relay/art?p=';
const ART_WIDTH = 480;

function sharedPath() {
  for (const dir of [path.join(__dirname, 'www'), path.join(__dirname, '..', 'www', 'desktop')]) {
    const file = path.join(dir, 'shell', 'media-server.js');
    if (fs.existsSync(file)) return file;
  }
  throw new Error('Relay TV: shared media server client not found. Run `npm run build:www` in relay-tv-apps first.');
}
const shared = require(sharedPath());
const windowArt = (artPath) => ART_ORIGIN + encodeURIComponent(artPath);

/** options: { fetch, plexAccount? }. `fetch` is Electron's net.fetch. */
function createMediaSource(options) {
  const client = shared.createClient({ send: shared.fetchSend(options.fetch), plexAccount: options.plexAccount });
  const refsOf = (catalog) => (catalog && catalog.refs) || {};

  /** { creds, catalog } for a sign-in, a saved session or a refresh. */
  async function load(input, signal) {
    const creds = await client.signIn(input, signal);
    return { creds, catalog: await client.importCatalog(creds, input.name, signal) };
  }
  /** { detail, refs }: `refs` are all files with those of new episodes, or null when there are none. */
  async function series(creds, catalog, id) {
    const { detail, refs } = await client.series(creds, refsOf(catalog), id);
    return { detail: shared.withArt(detail, windowArt), refs: shared.mergeRefs(refsOf(catalog), refs) };
  }
  /** One poster, with the token added here. */
  async function artResponse(creds, artPath) {
    await client.locate(creds);
    const url = creds.kind === 'plex' && /^\/[^\s"'<>\\]+$/.test(artPath) ? client.artUrl(creds, artPath, ART_WIDTH) : '';
    if (!url) return new Response('Not found', { status: 404 });
    const res = await options.fetch(url), type = res.headers.get('content-type') || '';
    if (!res.ok || !/^image\//i.test(type)) return new Response('Not found', { status: 404 });
    return new Response(res.body, { status: 200, headers: { 'content-type': type, 'cache-control': 'private, max-age=86400' } });
  }
  return Object.freeze({
    load, series, artResponse,
    vod: async (creds, catalog, id) => shared.withArt(await client.vod(creds, refsOf(catalog), id), windowArt),
    upstreamUrl(creds, catalog, kind, idWithExt) { const m = /^(\d+)(?:\.([a-z0-9]+))?$/i.exec(String(idWithExt || '')); return m ? client.streamUrl(creds, refsOf(catalog), kind, m[1], m[2]) : null; },
    explain: (creds, catalog, kind, id, ext) => client.explain(creds, refsOf(catalog), kind, id, ext),
    accountInfo: (creds, catalog) => client.accountInfo(creds, catalog),
    plexStart: client.plexStart, plexPoll: client.plexPoll,
    /** Before any address with a token is built: finds the server on this network. */
    ready: (creds) => client.locate(creds),
  });
}

module.exports = { createMediaSource, isKind: shared.isKind, restore: shared.restore, connectionOf: shared.connectionOf, forWindow: (catalog) => { const { refs, ...rest } = shared.catalogWithArt(catalog, windowArt); return rest; } };
