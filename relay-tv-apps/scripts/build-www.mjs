// Builds the shared web bundle (www/desktop, www/mobile) from the Claude Design
// prototypes in the parent folder. The design files are never edited; every
// transformation applied here is recorded in www/build-manifest.json.
import { readFile, writeFile, mkdir, copyFile, readdir, rm, cp, rename } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { applyIosTemplates } from './ios-templates.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DESIGN_DIR = path.resolve(ROOT, '..');
const OUT = path.join(ROOT, 'www');
const NODE_MODULES = path.join(ROOT, 'node_modules');

const SUPPORT_TAG = '<script src="./support.js"></script>';
const LUCIDE_CDN = 'https://unpkg.com/lucide-static@0.469.0/icons/';
const LUCIDE_LOCAL = './vendor/lucide/icons/';
const DESIGN_VIEWPORT = '<meta name="viewport" content="width=device-width, initial-scale=1">';
const MOBILE_VIEWPORT = '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, user-scalable=no">';

// [package, version pinned by the design runtime (support.js), file in the package, output file]
const VENDOR_FILES = [
  ['mpegts.js', '1.8.2', 'dist/mpegts.js', 'vendor/mpegts.js'],
  ['react', '18.3.1', 'umd/react.production.min.js', 'vendor/react.production.min.js'],
  ['react-dom', '18.3.1', 'umd/react-dom.production.min.js', 'vendor/react-dom.production.min.js'],
  ['@babel/standalone', '7.29.0', 'babel.min.js', 'vendor/babel.min.js'],
  ['qrcode-generator', '2.0.4', 'dist/qrcode.js', 'vendor/qrcode.js'], // TV pairing QR code (shell/pair-ui.js)
  ['jsqr', '1.4.0', 'dist/jsQR.js', 'vendor/jsQR.js'], // phone QR scanner for Send to TV (shell/pair-ui.js)
];
const LUCIDE_VERSION = '0.469.0';

// Build-time data hooks for the desktop design: each exact source snippet is replaced so that,
// when a playlist is connected (`window.__relayLive`), the design reads real data; without one
// the original demo literal remains as the fallback.
const DESKTOP_DATA_HOOKS = [
  ["tg('Show favorites', 'showFavs', 'heart'), ", "tg('Show favorites', 'showFavs', 'heart'), tg('Favorites first', 'favFirst', 'list-ordered', 'Lists favorite channels first in Live TV and when changing channels.'), "],
  ['const ALLCH = CHANNELS.slice();', 'const ALLCH = CHANNELS.slice(); if (__RD) __RD.allChannels = ALLCH; window.__relayAllChannels = ALLCH;'],
  ['<input value="{{ r.value }}" onChange="{{ r.onChange }}" placeholder="{{ r.ph }}"', '<input type="{{ r.type }}" value="{{ r.value }}" onChange="{{ r.onChange }}" placeholder="{{ r.ph }}"'],
  ["const field = (k, ph, type) => ({ isField: true,", "const field = (k, ph, type) => ({ type: k === 'osPass' ? 'password' : (type || 'text'), isField: true,"],
  ['Set Up Your Server', 'Recordings unavailable'],
  ['Link Relay to a recording server to schedule recordings — they’ll run even when Relay isn’t open, with no local storage limits.', 'DVR recording is not available in this version. You can watch channels live from your playlist.'],
  ['>Set Up Server…</div>', '>About recordings</div>'],
  ['>Learn More</div>', '>DVR support is not connected</div>'],
  ['addFields: F[A.type].map(', "addFields: window.__relayPlaylistTypes.fields(F, ':')[A.type].filter(([key]) => key !== 'epg').map("],
  ['addTypes: types.map(', 'addTypes: window.__relayPlaylistTypes.rows(true).map('],
  ['importSteps: steps.map(', 'importSteps: window.__relayPlaylistTypes.steps(A.type, steps).map('],
  ['if (A.step === 1) set({ step: 2 });', 'if (A.step === 1) { if (!window.__relayPlaylistTypes.next(this)) set({ step: 2 }); }'],
  ['onClick="{{ toggleAddEpg }}"', 'title="Provider guide is requested automatically when you browse channels"'],
  ['<div>Download TV Guide data</div>', '<div>Provider guide loads when available</div>'],
  ["const SYS = { Blue: '#0a84ff',", "const __RD = window.__relayLive || null;\nconst SYS = { Blue: '#0a84ff',"],
  // Real clock: the demo pins NOW at 3:40; with a playlist the guide follows the wall clock (minutes since midnight).
  // Artwork: real posters/backdrops replace the placeholder gradient when an item has a cover.
  ['width:{{ posterW }};display:flex;flex-direction:column;gap:7px;">\n                      <div style="position:relative;aspect-ratio:2/3;border-radius:10px;overflow:hidden;background:repeating-linear-gradient(135deg,#202024 0 8px,#25252a 8px 16px);', 'width:{{ posterW }};display:flex;flex-direction:column;gap:7px;">\n                      <div style="position:relative;aspect-ratio:2/3;border-radius:10px;overflow:hidden;background:repeating-linear-gradient(135deg,#202024 0 8px,#25252a 8px 16px);background-image:{{ m.art }};'],
  ['width:{{ cardW }};display:flex;flex-direction:column;gap:7px;">\n                      <div style="aspect-ratio:16/9;border-radius:10px;background:repeating-linear-gradient(135deg,#202024 0 8px,#25252a 8px 16px);', 'width:{{ cardW }};display:flex;flex-direction:column;gap:7px;">\n                      <div style="aspect-ratio:16/9;border-radius:10px;background:repeating-linear-gradient(135deg,#202024 0 8px,#25252a 8px 16px);background-image:{{ m.art }};-webkit-text-fill-color:{{ m.slotFg }};'],
  ['<div onClick="{{ m.open }}" onContextMenu="{{ m.ctx }}" style="display:flex;flex-direction:column;gap:7px;">\n                    <div style="position:relative;aspect-ratio:2/3;border-radius:10px;overflow:hidden;background:repeating-linear-gradient(135deg,#202024 0 8px,#25252a 8px 16px);', '<div onClick="{{ m.open }}" onContextMenu="{{ m.ctx }}" style="display:flex;flex-direction:column;gap:7px;">\n                    <div style="position:relative;aspect-ratio:2/3;border-radius:10px;overflow:hidden;background:repeating-linear-gradient(135deg,#202024 0 8px,#25252a 8px 16px);background-image:{{ m.art }};'],
  ['font-family:ui-monospace,Menlo,monospace;font-size:10px;color:#6e6e76;">poster</div>', 'font-family:ui-monospace,Menlo,monospace;font-size:10px;color:#6e6e76;opacity:{{ m.slotOp }};">poster</div>', 'all'],
  ["{ title: 'Clean up storage', rows: [link('Temporary files', 'folder', null, '182 MB'), link('TV Guide data', 'book-open', null, '64 MB'), link('Metadata (TMDB)', 'popcorn', null, '1.2 GB')] },", "{ title: 'Clean up storage', rows: [link('Temporary files', 'folder', window.__relayStorage ? () => window.__relayStorage.clear(this, 'cache') : null, window.__relayStorage ? window.__relayStorage.sizes.cache : '182 MB'), link('TV Guide data', 'book-open', window.__relayStorage ? () => window.__relayStorage.clear(this, 'guide') : null, window.__relayStorage ? window.__relayStorage.sizes.guide : '64 MB'), link('Metadata (TMDB)', 'popcorn', window.__relayStorage ? () => window.__relayStorage.clear(this, 'metadata') : null, window.__relayStorage ? window.__relayStorage.sizes.metadata : '1.2 GB')] },"],
  // Live TV cards: real channel counts. Movies/Series: open as the same category grid, then list one category.
  ["count: (8 + (c.i * 7) % 11) + ' channels',", "count: __RD ? __RD.catCount(c.i) : (8 + (c.i * 7) % 11) + ' channels',"],
  ["return { isLiveCats: isL && ci < 0, isLiveCat: isL && ci >= 0, liveCats: cats,", "const vodGrid = !!__RD && (v === 'series' || v === 'movies') && !s.vodCat; const vodCats = vodGrid ? __RD.vodCategories(v === 'series' ? 'series' : 'movie', lq) : null;\n        return { isLiveCats: (isL && ci < 0) || vodGrid, isLiveCat: isL && ci >= 0, liveCats: vodGrid ? vodCats.cards.map(c => ({ ...c, open: () => this.setState({ vodCat: c.name, bCat: c.name, libraryBrowsePage: 0 }) })) : cats,"],
  ["liveCatCount: LIVE_CATS.length + ' categories',", "liveCatCount: vodGrid ? vodCats.total + ' categories' : LIVE_CATS.length + ' categories',"],
  ["isBrowse: ['series', 'movies', 'rec'].includes(v),", "isBrowse: ['series', 'movies', 'rec'].includes(v) && !(__RD && (v === 'series' || v === 'movies') && !s.vodCat),"],
  ["select: () => { this.setState({ player: null }); this.nav(id); }", "select: () => { this.setState({ player: null, vodCat: null }); this.nav(id); }"],
  ["const NOW = 220;", "let NOW = 220; const __guideStart = () => __RD ? Math.max(0, Math.floor((NOW - 30) / 30) * 30) : 180; const __guideTimes = (n) => Array.from({ length: n }, (_, i) => fmt(__guideStart() + 30 * i));"],
  ["renderVals() {\n    const s = this.state, P = this.props, acc = this.acc(), R = this.route();", "renderVals() {\n    if (__RD && window.__relayEpg) NOW = window.__relayEpg.nowMinutes();\n    const s = this.state, P = this.props, acc = this.acc(), R = this.route();"],
  ["guideTimes: ['3:00', '3:30', '4:00', '4:30', '5:00', '5:30'],\n      guideRows: CHANNELS.slice(0, 5).map(c => this.guideRow(c, 180, 180, false)),\n      nowLeft: 'calc(180px + (100% - 184px) * ' + ((NOW - 180) / 180).toFixed(4) + ')',", "guideTimes: __RD ? __guideTimes(6) : ['3:00', '3:30', '4:00', '4:30', '5:00', '5:30'],\n      guideRows: CHANNELS.slice(0, 5).map(c => this.guideRow(c, __guideStart(), 180, false)),\n      nowLeft: 'calc(180px + (100% - 184px) * ' + ((NOW - __guideStart()) / 180).toFixed(4) + ')',"],
  ["fullTimes: ['3:00', '3:30', '4:00', '4:30', '5:00', '5:30', '6:00', '6:30'].map(t => t + ' PM'),\n      fullRows: gRows.map(c => this.guideRow(c, 180, 240, true)),\n      fullNowLeft: 'calc(200px + (100% - 204px) * ' + ((NOW - 180) / 240).toFixed(4) + ')',", "fullTimes: __RD ? __guideTimes(8) : ['3:00', '3:30', '4:00', '4:30', '5:00', '5:30', '6:00', '6:30'].map(t => t + ' PM'),\n      fullRows: gRows.map(c => this.guideRow(c, __guideStart(), 240, true)),\n      fullNowLeft: 'calc(200px + (100% - 204px) * ' + ((NOW - __guideStart()) / 240).toFixed(4) + ')',"],
  ['const HEROES = [', 'const HEROES = __RD ? __RD.heroes : ['],
  ['const CONTINUE = [', 'const CONTINUE = __RD ? __RD.continueWatching : ['],
  ['const DISCOVER = [[', 'const DISCOVER = __RD ? __RD.discover : [['],
  ['const SERIES = [[', 'const SERIES = __RD ? __RD.series : [['],
  ['const MOVIES = [[', 'const MOVIES = __RD ? __RD.movies : [['],
  ['const CHANNELS = CH.map(([code, name, num, cat, progs], i) => {', 'const CHANNELS = __RD ? __RD.channels : CH.map(([code, name, num, cat, progs], i) => {'],
  ['const LIVE_CATS = [', 'const LIVE_CATS = __RD ? __RD.liveCats : ['],
  ['  if (CAT_CACHE[ci]) return CAT_CACHE[ci];', '  if (CAT_CACHE[ci]) return CAT_CACHE[ci];\n  if (__RD) return (CAT_CACHE[ci] = __RD.catChannels(ci, ALLCH));'],
  ["const COUNTS = { live: '2,418', series: '1,920', movies: '6,044' };", "const COUNTS = __RD ? __RD.counts : { live: '2,418', series: '1,920', movies: '6,044' };"],
  ["'2,418 channels · 1,920 series · 6,044 movies'", "(window.__relayImportSummary || '2,418 channels · 1,920 series · 6,044 movies')"],
  ['playChannel(i, list) { const c = ALLCH[i];', "playChannel(i, list) { const c = ALLCH[i]; if (!c) return this.confirm('No channel available', 'This playlist has no playable channel here. Choose another category or playlist.', 'OK', () => {});"],
  ["link('Refresh now', 'refresh-cw', null, '2 hours ago')", "link('Refresh now', 'refresh-cw', __RD ? () => window.__relayCatalogUI.refresh(this) : null, __RD ? __RD.importedAgo : '2 hours ago')"],
  ["  openTitle(title, kind) {", "  openTitle(title, kind, entry) {"],
  ["const t = HEROES.find(x => x.title === title) || pool.find(x => x.title === title) || { title, genre: 'Drama', rating: '7.0' };", "const t = (__RD ? entry || __RD.findTitle(title, kind) : HEROES.find(x => x.title === title) || pool.find(x => x.title === title)) || { title, genre: '', rating: '—' };"],
  ["  playVod(title, sub) { this.setState({ player: { live: false, title, sub },", "  playVod(title, sub, entry) { const item = __RD ? entry || __RD.findTitle(title, 'movie') : null; this.setState({ player: { live: false, title, sub, ...(__RD ? { sid: item && item.sid, kind: item && String(item.kind).toLowerCase(), ext: item && item.ext } : {}) },"],
  ["  ctxTitle(title, kind) {", "  ctxTitle(title, kind, entry) {"],
  ["run: () => this.playVod(title, kind === 'movie' ? 'Movie' : 'S1, E1')", "run: () => this.playVod(title, kind === 'movie' ? 'Movie' : 'S1, E1', entry || (__RD && __RD.findTitle(title, kind)) || { kind })"],
  ["run: () => this.openTitle(title, kind)", "run: () => this.openTitle(title, kind, entry)"],
  ["const withOpen = (arr, kind) => arr.map(x => ({ ...x, open: () => this.openTitle(x.title, kind), ctx: this.ctxTitle(x.title, kind) }));", "const withOpen = (arr, kind) => arr.map(x => ({ ...x, open: () => this.openTitle(x.title, __RD ? x.kind : kind, x), ctx: this.ctxTitle(x.title, __RD ? x.kind : kind, x) }));"],
  ["bCat: 'All', season: 0", "bCat: 'All', libraryBrowsePage: 0, season: 0"],
  ["let browseItems = [], browseCats = [], posters = false, chans = false, empty = false;", "let browseItems = [], browseCats = [], posters = false, chans = false, empty = false, providerBrowse = null;"],
  ["    if (RV === 'series' || RV === 'movies') { posters = true; const kind = RV === 'series' ? 'series' : 'movie';\n      const all = withOpen(kind === 'series' ? SERIES.concat(DISCOVER) : MOVIES.concat(DISCOVER.slice(0, 5)), kind);\n      browseCats = ['All'].concat([...new Set(all.map(x => x.genre))].slice(0, 7)); browseItems = all.filter(x => s.bCat === 'All' || x.genre === s.bCat); }\n", "    if (RV === 'series' || RV === 'movies') { posters = true; const kind = RV === 'series' ? 'series' : 'movie';\n      if (__RD) { providerBrowse = __RD.browse(kind, s.vodCat || 'All', s.libraryBrowsePage, window.__relayCatalogUI.browsePageSize()); browseCats = ['Categories', s.vodCat || 'All']; browseItems = withOpen(providerBrowse.items, kind); }\n      else { const all = withOpen(kind === 'series' ? SERIES.concat(DISCOVER) : MOVIES.concat(DISCOVER.slice(0, 5)), kind);\n        browseCats = ['All'].concat([...new Set(all.map(x => x.genre))].slice(0, 7)); browseItems = all.filter(x => s.bCat === 'All' || x.genre === s.bCat); }\n    }\n"],
  ["    const idx = [", "    const providerSearch = __RD ? __RD.search(this, q, s.scope, s.librarySearchPage, ALLCH) : null;\n    const idx = __RD ? [] : ["],
  ["const searchGroups = idx.filter", "const searchGroups = providerSearch ? providerSearch.groups : idx.filter"],
  ["const resultCount = searchGroups.reduce((a, g) => a + g.rows.length, 0);", "const resultCount = providerSearch ? providerSearch.total : searchGroups.reduce((a, g) => a + g.rows.length, 0);"],
  ["this.setState({ bCat: l })", "this.setState(__RD && l === 'Categories' ? { vodCat: null, bCat: 'All', libraryBrowsePage: 0 } : { bCat: l, libraryBrowsePage: 0 })"],
  ["this.setState({ q: e.target.value })", "this.setState({ q: e.target.value, librarySearchPage: 0 })"],
  ["this.setState({ scope: l })", "this.setState({ scope: l, librarySearchPage: 0 })"],
  ["browseCount: browseItems.length + (chans ? ' channels' : ' titles'),", "browseCount: (providerBrowse ? providerBrowse.total : browseItems.length) + (chans ? ' channels' : ' titles'),\n      libraryBrowsePaged: !!providerBrowse && providerBrowse.pages > 1,\n      libraryBrowsePage: providerBrowse ? (providerBrowse.page + 1) + ' / ' + providerBrowse.pages : '',\n      libraryBrowsePrev: () => providerBrowse && this.setState({ libraryBrowsePage: Math.max(0, providerBrowse.page - 1) }),\n      libraryBrowseNext: () => providerBrowse && this.setState({ libraryBrowsePage: Math.min(providerBrowse.pages - 1, providerBrowse.page + 1) }),"],
  ["searchGroups, resultCount: resultCount + ' results', noResults: !!q && !resultCount,", "searchGroups, resultCount: resultCount + ' results', noResults: !!q && !resultCount,\n      librarySearchPaged: !!providerSearch && providerSearch.pages > 1,\n      librarySearchPage: providerSearch ? (providerSearch.page + 1) + ' / ' + providerSearch.pages : '',\n      librarySearchPrev: () => providerSearch && this.setState({ librarySearchPage: Math.max(0, providerSearch.page - 1) }),\n      librarySearchNext: () => providerSearch && this.setState({ librarySearchPage: Math.min(providerSearch.pages - 1, providerSearch.page + 1) }),"],
  ["<div style=\"margin-left:auto;font-size:12px;color:#8a8a92;\">{{ browseCount }}</div>", "<div style=\"margin-left:auto;font-size:12px;color:#8a8a92;\">{{ browseCount }}</div><sc-if value=\"{{ libraryBrowsePaged }}\"><div style=\"display:flex;align-items:center;gap:8px;margin-left:12px;font-size:12px;\"><button type=\"button\" aria-label=\"Previous browse page\" onClick=\"{{ libraryBrowsePrev }}\">Previous</button><span aria-live=\"polite\">{{ libraryBrowsePage }}</span><button type=\"button\" aria-label=\"Next browse page\" onClick=\"{{ libraryBrowseNext }}\">Next</button></div></sc-if>"],
  ["<div style=\"margin-left:auto;font-size:12px;color:#8a8a92;white-space:nowrap;\">{{ resultCount }}</div>", "<div style=\"margin-left:auto;font-size:12px;color:#8a8a92;white-space:nowrap;\">{{ resultCount }}</div><sc-if value=\"{{ librarySearchPaged }}\"><div style=\"display:flex;align-items:center;gap:8px;margin-left:12px;font-size:12px;\"><button type=\"button\" aria-label=\"Previous search page\" onClick=\"{{ librarySearchPrev }}\">Previous</button><span aria-live=\"polite\">{{ librarySearchPage }}</span><button type=\"button\" aria-label=\"Next search page\" onClick=\"{{ librarySearchNext }}\">Next</button></div></sc-if>"],
  ["this.playVod(hero.title, hero.source)", "this.playVod(hero.title, hero.source, hero)"],
  ["this.openTitle(hero.title, hero.kind)", "this.openTitle(hero.title, hero.kind, hero)"],
  ["this.playVod(d.title, 'S' + (s.season + 1) + ', E' + (i + 1) + ' · ' + t)", "this.playVod(d.title, 'S' + (s.season + 1) + ', E' + (i + 1) + ' · ' + t, d)"],
  ["this.playVod(detail.title, n)", "this.playVod(detail.title, n, detail)"],
  ["playDetail: () => detail.isSeries ? this.playVod(detail.title, 'S1, E1 · ' + EP[0]) : this.playVod(detail.title, 'Movie · 1 hr 52 min'),", "playDetail: () => detail.isSeries ? this.playVod(detail.title, 'S1, E1 · ' + EP[0], detail) : this.playVod(detail.title, 'Movie', detail),"],
  ["(isSeries ? SERIES.concat(DISCOVER) : MOVIES.concat(DISCOVER)).filter", "(__RD ? (isSeries ? SERIES : MOVIES) : (isSeries ? SERIES.concat(DISCOVER) : MOVIES.concat(DISCOVER))).filter"],
  ["this.go({ v: 'detail', d: { ...t, kind } });", "this.go({ v: 'detail', d: { ...t, kind } }); if (__RD) window.__relayCatalogUI.opened(this, { ...t, kind });"],
  ["const item = __RD ? entry || __RD.findTitle(title, 'movie') : null; this.setState", "const item = __RD ? entry || __RD.findTitle(title, 'movie') : null; if (__RD && item && String(item.kind).toLowerCase() === 'series') return window.__relayCatalogUI.playSeries(this, item); this.setState"],
  ["    return {\n      acc, menuBarShown:", "    return window.__relayCatalogUI.desktop(this, {\n      acc, menuBarShown:"],
  ["      ...this.addData(),\n      settingsOpen: s.settings, focusSettings: () => s.focus !== 'settings' && this.setState({ focus: 'settings' }),\n      sw: { l: s.sPos.x + 'px', t: s.sPos.y + 'px', z: sFocused ? 40 : 19, shadow: sFocused ? '0 30px 90px rgba(0,0,0,.65),0 0 0 .5px rgba(255,255,255,.18)' : '0 16px 40px rgba(0,0,0,.45),0 0 0 .5px rgba(255,255,255,.12)' },\n      stl: sFocused ? { r: '#ff5f57', y: '#febc2e', title: '#ececee' } : { r: inactiveTL, y: inactiveTL, title: '#8a8a92' },\n      sDragStart: this.sDragStart, closeSettings: e => { e.stopPropagation(); this.setState({ settings: false, focus: 'main' }); },\n      settingsTabs: TABS.map(([id, label, icon]) => ({ label, iconUrl: ICON(icon), bg: s.tab === id ? 'rgba(255,255,255,.12)' : 'transparent', fg: s.tab === id ? acc : '#b4b4bb', select: () => this.setState({ tab: id, ssub: null }) })),\n      ...(() => { const D = s.downloads, used = D.reduce((a, d) => a + d.size * (d.pct / 100), 0);\n        return { dlEmpty: !D.length, dlStorage: used.toFixed(1) + ' GB used by downloads · 212 GB available', dlStoragePct: Math.min(100, used / 40 * 100).toFixed(1) + '%', dlClearAll: () => D.length && this.confirm('Remove all downloads?', 'This frees ' + used.toFixed(1) + ' GB on this Mac.', 'Remove All', () => this.setState({ downloads: [] }), true),\n          dlRows: D.map((d, i) => ({ title: d.title, active: d.state !== 'done', pct: d.pct + '%', border: i ? '1px solid rgba(255,255,255,.05)' : 'none',\n            meta: (d.sub ? d.sub + ' · ' : '') + (d.state === 'done' ? d.size + ' GB · Ready to watch' : d.state === 'paused' ? 'Paused · ' + d.pct + '% of ' + d.size + ' GB' : s.prefs.offline ? 'Waiting for network · ' + d.pct + '%' : 'Downloading · ' + d.pct + '% of ' + d.size + ' GB'),\n            metaFg: d.state === 'done' ? '#30d158' : '#8a8a92',\n            primaryIcon: ICON(d.state === 'done' ? 'play' : d.state === 'paused' ? 'download' : 'pause'), primaryTip: d.state === 'done' ? 'Play' : d.state === 'paused' ? 'Resume' : 'Pause',\n            primary: () => d.state === 'done' ? this.playVod(d.title, 'DOWNLOADED') : this.setState(st => ({ downloads: st.downloads.map((x, j) => j === i ? { ...x, state: x.state === 'paused' ? 'active' : 'paused' } : x) })),\n            play: () => d.state === 'done' ? this.playVod(d.title, 'DOWNLOADED') : this.flash('Still downloading'),\n            remove: () => this.setState(st => ({ downloads: st.downloads.filter((_, j) => j !== i) })),\n            ctx: e => { e.preventDefault(); this.menuAt(e.clientX, e.clientY, [{ label: 'Play', disabled: d.state !== 'done', run: () => this.playVod(d.title, 'DOWNLOADED') }, { label: 'Show Details', run: () => this.openTitle(d.title, d.kind) }, { sep: 1 }, { label: 'Remove Download', run: () => this.setState(st => ({ downloads: st.downloads.filter((_, j) => j !== i) })) }]); } })) }; })(),\n      plCtx: e => { e.preventDefault(); e.stopPropagation(); const p = s.playlists[s.pl]; this.menuAt(e.clientX, e.clientY, [{ header: p.name }, { label: 'Refresh Playlist', key: '⌘R', run: () => s.prefs.offline ? this.flash('Can’t refresh while offline') : this.flash(p.name + ' refreshed · 2,418 channels') }, { label: 'Edit Playlist…', run: () => this.setState({ settings: true, focus: 'settings', tab: 'playlists', plSel: s.pl, ssub: null }) }, { label: 'Manage Categories…', run: () => this.setState({ settings: true, focus: 'settings', tab: 'playlists', plSel: s.pl, ssub: 'Manage categories' }) }, { sep: 1 }, { header: 'Switch to' }].concat(s.playlists.map((q, i) => ({ label: q.name, check: i === s.pl, run: () => this.setState({ pl: i }) }))).concat([{ sep: 1 }, { label: 'Add Playlist…', key: '⌘N', run: this.openAdd }, { label: 'Delete “' + p.name + '”…', disabled: s.playlists.length < 2, run: () => this.confirm('Delete “' + p.name + '”?', 'Favorites and watch history for this playlist will be removed.', 'Delete', () => this.setState(st => ({ playlists: st.playlists.filter((_, i) => i !== st.pl), pl: 0, plSel: 0 })), true) }]), 230); },\n      ...(() => { const p = s.player; const ch = p && p.live ? ALLCH[p.ch] : null; const err = !!p && ((p.live && s.prefs.offline) || (ch && ch.code === 'SP2' && s.errRetry < 1)); return { streamErr: err, streamErrMsg: s.prefs.offline ? 'You’re offline. Live TV needs a connection — downloads still play.' : 'The provider didn’t respond (error 502). The channel may be temporarily off air.', streamRetry: () => this.setState(st => ({ errRetry: st.errRetry + 1 })), streamNext: () => this.stepCh(1) }; })(),\n      tabTitle: sd.title, settingsGroups: sd.groups, hasSSub: !!s.ssub, ssubParent: sd.parent || 'Back', ssubBack: () => this.setState({ ssub: null }),\n      pinOpen: !!s.pin, pinTitle: s.pin ? (s.pin.mode === 'create' ? 'Create a 4-Digit Parental PIN' : 'Enter Parental PIN') : '', pinMsg: s.pin ? (s.pin.err || (s.pin.mode === 'enter' && !s.pinCode ? 'Default PIN is 1234' : 'Used for locked categories')) : '', pinMsgFg: s.pin && s.pin.err ? '#ff453a' : '#8a8a92', pinVal: s.pin ? s.pin.v : '', pinRef: el => { this.pinEl = el; },\n      onPin: e => { const p = this.state.pin; if (!p) return; const v = e.target.value.replace(/\\D/g, '').slice(0, 4); if (v.length < 4) return this.setState({ pin: { ...p, v, err: '' } }); if (p.mode === 'create') { this.setState({ pin: null, pinCode: v }); p.onOk && p.onOk(); this.flash('Parental PIN created'); } else if (v === (this.state.pinCode || '1234')) { this.setState({ pin: null }); p.onOk && p.onOk(); } else this.setState({ pin: { ...p, v: '', err: 'Wrong PIN. Try again.' } }); },\n      pinCancel: () => this.setState({ pin: null }),\n      alertOpen: !!s.alert, alert: s.alert || {}, alertCancel: () => this.setState({ alert: null }), alertOk: () => { const a = s.alert; this.setState({ alert: null }); a && a.fn && a.fn(); },\n      noDvr: !s.dvr, hasDvr: !!s.dvr, dvrName: s.dvr ? 'Connected to ' + s.dvr + ' · 1.4 TB free' : '',\n      ...(() => { const all = s.recs; const rows = all.filter(r => r[1] === s.recTab).map((r, i) => ({ title: r[0], sub: r[2], size: r[3], subFg: r[1] === 'Failed' ? '#ff453a' : '#8a8a92', border: i ? '1px solid rgba(255,255,255,.05)' : 'none', open: () => r[1] === 'Completed' ? this.playVod(r[0], 'RECORDING') : this.flash(r[1] === 'Failed' ? 'Retry scheduled' : 'Recording scheduled') })); return { recRows: rows, recEmpty: !rows.length }; })(),\n      removePlaylist: () => this.setState(st => st.playlists.length > 1 ? { playlists: st.playlists.filter((_, i) => i !== st.plSel), plSel: 0, pl: 0 } : null), minusFg: s.playlists.length > 1 ? '#ececee' : '#5e5e64',\n      aboutOpen: s.about, closeAbout: () => this.setState({ about: false }),\n    };\n  }\n}\n", "      ...this.addData(),\n      settingsOpen: s.settings, focusSettings: () => s.focus !== 'settings' && this.setState({ focus: 'settings' }),\n      sw: { l: s.sPos.x + 'px', t: s.sPos.y + 'px', z: sFocused ? 40 : 19, shadow: sFocused ? '0 30px 90px rgba(0,0,0,.65),0 0 0 .5px rgba(255,255,255,.18)' : '0 16px 40px rgba(0,0,0,.45),0 0 0 .5px rgba(255,255,255,.12)' },\n      stl: sFocused ? { r: '#ff5f57', y: '#febc2e', title: '#ececee' } : { r: inactiveTL, y: inactiveTL, title: '#8a8a92' },\n      sDragStart: this.sDragStart, closeSettings: e => { e.stopPropagation(); this.setState({ settings: false, focus: 'main' }); },\n      settingsTabs: TABS.map(([id, label, icon]) => ({ label, iconUrl: ICON(icon), bg: s.tab === id ? 'rgba(255,255,255,.12)' : 'transparent', fg: s.tab === id ? acc : '#b4b4bb', select: () => this.setState({ tab: id, ssub: null }) })),\n      ...(() => { const D = s.downloads, used = D.reduce((a, d) => a + d.size * (d.pct / 100), 0);\n        return { dlEmpty: !D.length, dlStorage: used.toFixed(1) + ' GB used by downloads · 212 GB available', dlStoragePct: Math.min(100, used / 40 * 100).toFixed(1) + '%', dlClearAll: () => D.length && this.confirm('Remove all downloads?', 'This frees ' + used.toFixed(1) + ' GB on this Mac.', 'Remove All', () => this.setState({ downloads: [] }), true),\n          dlRows: D.map((d, i) => ({ title: d.title, active: d.state !== 'done', pct: d.pct + '%', border: i ? '1px solid rgba(255,255,255,.05)' : 'none',\n            meta: (d.sub ? d.sub + ' · ' : '') + (d.state === 'done' ? d.size + ' GB · Ready to watch' : d.state === 'paused' ? 'Paused · ' + d.pct + '% of ' + d.size + ' GB' : s.prefs.offline ? 'Waiting for network · ' + d.pct + '%' : 'Downloading · ' + d.pct + '% of ' + d.size + ' GB'),\n            metaFg: d.state === 'done' ? '#30d158' : '#8a8a92',\n            primaryIcon: ICON(d.state === 'done' ? 'play' : d.state === 'paused' ? 'download' : 'pause'), primaryTip: d.state === 'done' ? 'Play' : d.state === 'paused' ? 'Resume' : 'Pause',\n            primary: () => d.state === 'done' ? this.playVod(d.title, 'DOWNLOADED') : this.setState(st => ({ downloads: st.downloads.map((x, j) => j === i ? { ...x, state: x.state === 'paused' ? 'active' : 'paused' } : x) })),\n            play: () => d.state === 'done' ? this.playVod(d.title, 'DOWNLOADED') : this.flash('Still downloading'),\n            remove: () => this.setState(st => ({ downloads: st.downloads.filter((_, j) => j !== i) })),\n            ctx: e => { e.preventDefault(); this.menuAt(e.clientX, e.clientY, [{ label: 'Play', disabled: d.state !== 'done', run: () => this.playVod(d.title, 'DOWNLOADED') }, { label: 'Show Details', run: () => this.openTitle(d.title, d.kind) }, { sep: 1 }, { label: 'Remove Download', run: () => this.setState(st => ({ downloads: st.downloads.filter((_, j) => j !== i) })) }]); } })) }; })(),\n      plCtx: e => { e.preventDefault(); e.stopPropagation(); const p = s.playlists[s.pl]; this.menuAt(e.clientX, e.clientY, [{ header: p.name }, { label: 'Refresh Playlist', key: '⌘R', run: () => s.prefs.offline ? this.flash('Can’t refresh while offline') : this.flash(p.name + ' refreshed · 2,418 channels') }, { label: 'Edit Playlist…', run: () => this.setState({ settings: true, focus: 'settings', tab: 'playlists', plSel: s.pl, ssub: null }) }, { label: 'Manage Categories…', run: () => this.setState({ settings: true, focus: 'settings', tab: 'playlists', plSel: s.pl, ssub: 'Manage categories' }) }, { sep: 1 }, { header: 'Switch to' }].concat(s.playlists.map((q, i) => ({ label: q.name, check: i === s.pl, run: () => this.setState({ pl: i }) }))).concat([{ sep: 1 }, { label: 'Add Playlist…', key: '⌘N', run: this.openAdd }, { label: 'Delete “' + p.name + '”…', disabled: s.playlists.length < 2, run: () => this.confirm('Delete “' + p.name + '”?', 'Favorites and watch history for this playlist will be removed.', 'Delete', () => this.setState(st => ({ playlists: st.playlists.filter((_, i) => i !== st.pl), pl: 0, plSel: 0 })), true) }]), 230); },\n      ...(() => { const p = s.player; const ch = p && p.live ? ALLCH[p.ch] : null; const err = !!p && ((p.live && s.prefs.offline) || (ch && ch.code === 'SP2' && s.errRetry < 1)); return { streamErr: err, streamErrMsg: s.prefs.offline ? 'You’re offline. Live TV needs a connection — downloads still play.' : 'The provider didn’t respond (error 502). The channel may be temporarily off air.', streamRetry: () => this.setState(st => ({ errRetry: st.errRetry + 1 })), streamNext: () => this.stepCh(1) }; })(),\n      tabTitle: sd.title, settingsGroups: sd.groups, hasSSub: !!s.ssub, ssubParent: sd.parent || 'Back', ssubBack: () => this.setState({ ssub: null }),\n      pinOpen: !!s.pin, pinTitle: s.pin ? (s.pin.mode === 'create' ? 'Create a 4-Digit Parental PIN' : 'Enter Parental PIN') : '', pinMsg: s.pin ? (s.pin.err || (s.pin.mode === 'enter' && !s.pinCode ? 'Default PIN is 1234' : 'Used for locked categories')) : '', pinMsgFg: s.pin && s.pin.err ? '#ff453a' : '#8a8a92', pinVal: s.pin ? s.pin.v : '', pinRef: el => { this.pinEl = el; },\n      onPin: e => { const p = this.state.pin; if (!p) return; const v = e.target.value.replace(/\\D/g, '').slice(0, 4); if (v.length < 4) return this.setState({ pin: { ...p, v, err: '' } }); if (p.mode === 'create') { this.setState({ pin: null, pinCode: v }); p.onOk && p.onOk(); this.flash('Parental PIN created'); } else if (v === (this.state.pinCode || '1234')) { this.setState({ pin: null }); p.onOk && p.onOk(); } else this.setState({ pin: { ...p, v: '', err: 'Wrong PIN. Try again.' } }); },\n      pinCancel: () => this.setState({ pin: null }),\n      alertOpen: !!s.alert, alert: s.alert || {}, alertCancel: () => this.setState({ alert: null }), alertOk: () => { const a = s.alert; this.setState({ alert: null }); a && a.fn && a.fn(); },\n      noDvr: !s.dvr, hasDvr: !!s.dvr, dvrName: s.dvr ? 'Connected to ' + s.dvr + ' · 1.4 TB free' : '',\n      ...(() => { const all = s.recs; const rows = all.filter(r => r[1] === s.recTab).map((r, i) => ({ title: r[0], sub: r[2], size: r[3], subFg: r[1] === 'Failed' ? '#ff453a' : '#8a8a92', border: i ? '1px solid rgba(255,255,255,.05)' : 'none', open: () => r[1] === 'Completed' ? this.playVod(r[0], 'RECORDING') : this.flash(r[1] === 'Failed' ? 'Retry scheduled' : 'Recording scheduled') })); return { recRows: rows, recEmpty: !rows.length }; })(),\n      removePlaylist: () => this.setState(st => st.playlists.length > 1 ? { playlists: st.playlists.filter((_, i) => i !== st.plSel), plSel: 0, pl: 0 } : null), minusFg: s.playlists.length > 1 ? '#ececee' : '#5e5e64',\n      aboutOpen: s.about, closeAbout: () => this.setState({ about: false }),\n    });\n  }\n}\n"],
  ["else if (done) { const name = A.f.name", "else if (done) { if (!window.__relayCanFinishImport || !window.__relayCanFinishImport(this, A)) return; const name = A.f.name"],
  ["                  <div onMouseDown=\"{{ seasonPopup.open }}\" style=\"height:24px;padding:0 4px 0 11px;border-radius:999px;background:rgba(40,40,46,.34);backdrop-filter:blur(24px) saturate(190%) brightness(1.08);-webkit-backdrop-filter:blur(24px) saturate(190%) brightness(1.08);border:.5px solid rgba(255,255,255,.22);box-shadow:inset 0 1px 0 rgba(255,255,255,.22),inset 0 -1px 0 rgba(0,0,0,.15),0 6px 20px rgba(0,0,0,.25);display:flex;align-items:center;gap:8px;font-weight:600;white-space:nowrap;\">{{ seasonPopup.label }}<div style=\"width:16px;height:16px;border-radius:999px;background:{{ acc }};font-size:6px;line-height:5px;display:flex;flex-direction:column;align-items:center;justify-content:center;color:#fff;\"><div style=\"width:11px;height:11px;flex:none;background:currentColor;-webkit-mask:url(https://unpkg.com/lucide-static@0.469.0/icons/chevrons-up-down.svg) center/contain no-repeat;mask:url(https://unpkg.com/lucide-static@0.469.0/icons/chevrons-up-down.svg) center/contain no-repeat;\"></div></div></div>", "<sc-if value=\"{{ seriesStatus }}\"><div role=\"status\" style=\"padding:12px 0;\">{{ seriesStatus }}<sc-if value=\"{{ seriesRetryVisible }}\"><button type=\"button\" onClick=\"{{ seriesRetry }}\">Retry episodes</button></sc-if></div></sc-if>\n                  <div onMouseDown=\"{{ seasonPopup.open }}\" style=\"height:24px;padding:0 4px 0 11px;border-radius:999px;background:rgba(40,40,46,.34);backdrop-filter:blur(24px) saturate(190%) brightness(1.08);-webkit-backdrop-filter:blur(24px) saturate(190%) brightness(1.08);border:.5px solid rgba(255,255,255,.22);box-shadow:inset 0 1px 0 rgba(255,255,255,.22),inset 0 -1px 0 rgba(0,0,0,.15),0 6px 20px rgba(0,0,0,.25);display:flex;align-items:center;gap:8px;font-weight:600;white-space:nowrap;\">{{ seasonPopup.label }}<div style=\"width:16px;height:16px;border-radius:999px;background:{{ acc }};font-size:6px;line-height:5px;display:flex;flex-direction:column;align-items:center;justify-content:center;color:#fff;\"><div style=\"width:11px;height:11px;flex:none;background:currentColor;-webkit-mask:url(https://unpkg.com/lucide-static@0.469.0/icons/chevrons-up-down.svg) center/contain no-repeat;mask:url(https://unpkg.com/lucide-static@0.469.0/icons/chevrons-up-down.svg) center/contain no-repeat;\"></div></div></div>"],
  ["'Delete', () => this.setState(st => st.playlists.length > 1 ? { playlists: st.playlists.filter((_, i) => i !== st.plSel), plSel: 0, pl: 0 } : null), true))", "'Delete', () => __RD ? window.__relayCatalogUI.forget(this) : this.setState(st => st.playlists.length > 1 ? { playlists: st.playlists.filter((_, i) => i !== st.plSel), plSel: 0, pl: 0 } : null), true))"],
  ["removePlaylist: () => this.setState(st => st.playlists.length > 1 ? { playlists: st.playlists.filter((_, i) => i !== st.plSel), plSel: 0, pl: 0 } : null), minusFg:", "removePlaylist: () => __RD ? this.confirm('Remove playlist?', 'The saved account and library will be removed from this device.', 'Remove', () => window.__relayCatalogUI.forget(this), true) : this.setState(st => st.playlists.length > 1 ? { playlists: st.playlists.filter((_, i) => i !== st.plSel), plSel: 0, pl: 0 } : null), minusFg:"],
  // Detail page (provider metadata): hide empty Cast/Videos/Recommendations, show cast initials,
  // real episode stills, trailer thumbnails and recommendation posters (sized by the hook below).
  ["            </sc-if>\n\n            <div style=\"display:flex;flex-direction:column;gap:12px;\">\n              <div style=\"font-size:11px;font-weight:700;letter-spacing:.06em;color:rgba(255,255,255,.55);text-transform:uppercase;\">Cast</div>", "            </sc-if>\n\n            <sc-if value=\"{{ hasCast }}\"><div style=\"display:flex;flex-direction:column;gap:12px;\">\n              <div style=\"font-size:11px;font-weight:700;letter-spacing:.06em;color:rgba(255,255,255,.55);text-transform:uppercase;\">Cast</div>"],
  ["            </div>\n\n            <div style=\"display:flex;flex-direction:column;gap:12px;\">\n              <div style=\"font-size:11px;font-weight:700;letter-spacing:.06em;color:rgba(255,255,255,.55);text-transform:uppercase;\">Videos</div>", "            </div></sc-if>\n\n            <sc-if value=\"{{ hasVideos }}\"><div style=\"display:flex;flex-direction:column;gap:12px;\">\n              <div style=\"font-size:11px;font-weight:700;letter-spacing:.06em;color:rgba(255,255,255,.55);text-transform:uppercase;\">Videos</div>"],
  ["            </div>\n\n            <div style=\"display:flex;flex-direction:column;gap:12px;\">\n              <div style=\"font-size:11px;font-weight:700;letter-spacing:.06em;color:rgba(255,255,255,.55);text-transform:uppercase;\">Recommendations</div>", "            </div></sc-if>\n\n            <sc-if value=\"{{ hasSimilar }}\"><div style=\"display:flex;flex-direction:column;gap:12px;\">\n              <div style=\"font-size:11px;font-weight:700;letter-spacing:.06em;color:rgba(255,255,255,.55);text-transform:uppercase;\">Recommendations</div>"],
  ["                </sc-for>\n              </div>\n            </div>\n          </div>\n        </div>\n\n        <div onClick=\"{{ closeDetail }}\"", "                </sc-for>\n              </div>\n            </div></sc-if>\n          </div>\n        </div>\n\n        <div onClick=\"{{ closeDetail }}\""],
  // Cast circles: initials, with the TMDB photo layer (c.photoBg, shell/tmdb.js) on top when there is one.
  ["font-family:ui-monospace,Menlo,monospace;font-size:8px;color:rgba(255,255,255,.45);\">photo</div>", "font-family:ui-monospace,Menlo,monospace;font-size:8px;color:rgba(255,255,255,.45);font-size:15px;font-weight:600;font-family:inherit;position:relative;overflow:hidden;\"><div style=\"position:absolute;inset:0;background:{{ c.photoBg }};\"></div>{{ c.photo }}</div>"],
  ["<div style=\"position:absolute;inset:0;background:repeating-linear-gradient(135deg,rgba(255,255,255,.035) 0 12px,rgba(255,255,255,0) 12px 24px);\"></div>", "<div style=\"position:absolute;inset:0;background:repeating-linear-gradient(135deg,rgba(255,255,255,.035) 0 12px,rgba(255,255,255,0) 12px 24px);opacity:{{ p.texture }};\"></div>"],
  ["<div style=\"position:relative;aspect-ratio:16/9;border-radius:12px;overflow:hidden;background:repeating-linear-gradient(135deg,rgba(255,255,255,.06) 0 8px,rgba(255,255,255,.09) 8px 16px);box-shadow:0 0 0 .5px rgba(255,255,255,.12);\" style-hover=\"box-shadow:0 0 0 2px rgba(255,255,255,.6);\">\n                        <div style=\"position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-family:ui-monospace,Menlo,monospace;font-size:10px;color:rgba(255,255,255,.4);\">episode still</div>", "<div style=\"position:relative;aspect-ratio:16/9;border-radius:12px;overflow:hidden;background:repeating-linear-gradient(135deg,rgba(255,255,255,.06) 0 8px,rgba(255,255,255,.09) 8px 16px);box-shadow:0 0 0 .5px rgba(255,255,255,.12);\" style-hover=\"box-shadow:0 0 0 2px rgba(255,255,255,.6);\"><div style=\"position:absolute;inset:0;border-radius:inherit;background:{{ e.bg }};\"></div>\n                        <div style=\"position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-family:ui-monospace,Menlo,monospace;font-size:10px;color:rgba(255,255,255,.4);opacity:{{ e.slotOp }};\">episode still</div>"],
  ["<div style=\"position:relative;aspect-ratio:16/9;border-radius:12px;overflow:hidden;background:repeating-linear-gradient(135deg,rgba(255,255,255,.06) 0 8px,rgba(255,255,255,.09) 8px 16px);box-shadow:0 0 0 .5px rgba(255,255,255,.12);\" style-hover=\"box-shadow:0 0 0 2px rgba(255,255,255,.6);\">\n                      <div style=\"position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:34px;", "<div style=\"position:relative;aspect-ratio:16/9;border-radius:12px;overflow:hidden;background:repeating-linear-gradient(135deg,rgba(255,255,255,.06) 0 8px,rgba(255,255,255,.09) 8px 16px);background-image:{{ vd.art }};background-size:cover;background-position:center;box-shadow:0 0 0 .5px rgba(255,255,255,.12);\" style-hover=\"box-shadow:0 0 0 2px rgba(255,255,255,.6);\">\n                      <div style=\"position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:34px;"],
  ["<div style=\"aspect-ratio:2/3;border-radius:12px;background:repeating-linear-gradient(135deg,rgba(255,255,255,.06) 0 8px,rgba(255,255,255,.09) 8px 16px);box-shadow:0 0 0 .5px rgba(255,255,255,.12);display:flex;align-items:center;justify-content:center;font-family:ui-monospace,Menlo,monospace;font-size:10px;color:rgba(255,255,255,.4);\"", "<div style=\"aspect-ratio:2/3;border-radius:12px;background:repeating-linear-gradient(135deg,rgba(255,255,255,.06) 0 8px,rgba(255,255,255,.09) 8px 16px);background-image:{{ m.art }};box-shadow:0 0 0 .5px rgba(255,255,255,.12);display:flex;align-items:center;justify-content:center;font-family:ui-monospace,Menlo,monospace;font-size:10px;color:rgba(255,255,255,.4);-webkit-text-fill-color:{{ m.slotFg }};\""],
  // Movies/Series grid: catalog-ui measures its columns so every page fills whole rows.
  ['<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax({{ posterW }},1fr));gap:20px 12px;">', '<div data-relay-grid="browse" style="display:grid;grid-template-columns:repeat(auto-fill,minmax({{ posterW }},1fr));gap:20px 12px;">'],
  // Player seek bar: the overlay finds it to offer drag-to-scrub with a time tooltip.
  ["<div onClick=\"{{ seek }}\" style=\"flex:1;height:14px;display:flex;align-items:center;position:relative;cursor:pointer;\">", "<div data-relay-seekbar=\"1\" onClick=\"{{ seek }}\" style=\"flex:1;height:14px;display:flex;align-items:center;position:relative;cursor:pointer;\">"],
  // Account problems (expired trial): red alert on the sidebar playlist pill; Settings badges may be red
  // (invalid colour bindings fall back to the design's green declarations before them).
  ["<div style=\"flex:1;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;\">{{ current.name }}</div>\n          <div style=\"font-size:8px;color:#b4b4bb;line-height:7px;text-align:center;\">", "<div style=\"flex:1;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;\">{{ current.name }}</div>\n          <sc-if value=\"{{ plAlert }}\"><div role=\"img\" aria-label=\"{{ plAlert }}\" title=\"{{ plAlert }}\" data-relay-account-alert=\"1\" style=\"width:13px;height:13px;flex:none;background:#ff453a;-webkit-mask:url(./vendor/lucide/icons/circle-alert.svg) center/contain no-repeat;mask:url(./vendor/lucide/icons/circle-alert.svg) center/contain no-repeat;\"></div></sc-if>\n          <div style=\"font-size:8px;color:#b4b4bb;line-height:7px;text-align:center;\">"],
  ["background:rgba(48,209,88,.18);color:#30d158;\">{{ r.badge }}", "background:rgba(48,209,88,.18);color:#30d158;background:{{ r.badgeBg }};color:{{ r.badgeFg }};\">{{ r.badge }}"],
  // Offline downloads (desktop): the context menu passes the catalog entry; detail-page download
  // button; real artwork on download rows.
  ["{ label: 'Download', run: () => this.download(title, kind) }", "{ label: 'Download', run: () => this.download(title, kind, undefined, entry) }"],
  ["<div onMouseDown=\"{{ otherSources }}\"", "<sc-if value=\"{{ canDownload }}\"><div onClick=\"{{ downloadDetail }}\" title=\"{{ downloadTip }}\" aria-label=\"{{ downloadTip }}\" style=\"width:38px;height:38px;flex:none;border-radius:50%;background:rgba(40,40,46,.34);backdrop-filter:blur(24px) saturate(190%) brightness(1.08);-webkit-backdrop-filter:blur(24px) saturate(190%) brightness(1.08);border:.5px solid rgba(255,255,255,.22);box-shadow:inset 0 1px 0 rgba(255,255,255,.22),inset 0 -1px 0 rgba(0,0,0,.15),0 6px 20px rgba(0,0,0,.25);display:flex;align-items:center;justify-content:center;\" style-active=\"transform:scale(.96);\"><div style=\"width:17px;height:17px;flex:none;background:{{ downloadFg }};-webkit-mask:url({{ downloadIcon }}) center/contain no-repeat;mask:url({{ downloadIcon }}) center/contain no-repeat;\"></div></div></sc-if>\n                  <div onMouseDown=\"{{ otherSources }}\""],
  ["<div onClick=\"{{ d.play }}\" style=\"width:52px;height:78px;flex:none;border-radius:8px;background:repeating-linear-gradient(135deg,#2a2a2f 0 6px,#2f2f34 6px 12px);display:flex;align-items:center;justify-content:center;font-family:ui-monospace,Menlo,monospace;font-size:8px;color:#6e6e76;\">poster</div>", "<div onClick=\"{{ d.play }}\" style=\"width:52px;height:78px;flex:none;border-radius:8px;background:repeating-linear-gradient(135deg,#2a2a2f 0 6px,#2f2f34 6px 12px);background-image:{{ d.art }};background-size:cover;background-position:center;display:flex;align-items:center;justify-content:center;font-family:ui-monospace,Menlo,monospace;font-size:8px;color:#6e6e76;opacity:{{ d.slotOp }};\">poster</div>"],
  // Ratings/facts row: each colour chip is masked by its icon (star, calendar, clock…).
  ["<div style=\"width:12px;height:12px;border-radius:3px;background:{{ r.c }};\"></div>", "<div style=\"width:14px;height:14px;flex:none;border-radius:3px;background:{{ r.c }};-webkit-mask:{{ r.mask }};mask:{{ r.mask }};\"></div>"],
  ['background-image:{{ m.art }};', 'background-image:{{ m.art }};background-size:cover;background-position:center;background-repeat:no-repeat;', 'all'],
  ["['TV Guide', 75, 100]", "['Saving library', 75, 100]"],
  // Channel badges: the provider logo once it has loaded (shell/channel-logos.js), else the initials.
  ["color:#d6d6da;\">{{ f.code }}</div>", "color:#d6d6da;{{ f.logoStyle }}\">{{ f.code }}</div>"],
  ["justify-content:center;\">{{ r.code }}</div>", "justify-content:center;{{ r.logoStyle }}\">{{ r.code }}</div>", 'all'],
  ["justify-content:center;\">{{ f.code }}</div>", "justify-content:center;{{ f.logoStyle }}\">{{ f.code }}</div>", 'all'],
  ["justify-content:center;\">{{ gSel.code }}</div>", "justify-content:center;{{ gSel.logoStyle }}\">{{ gSel.code }}</div>"],
  ["margin-bottom:4px;\">{{ player.code }}</div>", "margin-bottom:4px;{{ player.logoStyle }}\">{{ player.code }}</div>"],
  ["justify-content:center;\">{{ z.code }}</div>", "justify-content:center;{{ z.logoStyle }}\">{{ z.code }}</div>"],
  ["gSel = { code: c.code,", "gSel = { code: c.code, logoStyle: c.logoStyle,"],
  ["player = { ...p, vod: false, code: c.code,", "player = { ...p, vod: false, code: c.code, logoStyle: c.logoStyle,"],
  // Guide blocks without programme data carry no start time ("12:00" was midnight of an all-day block).
  ["return { time: fmt(p.st), title: p.title,", "return { time: p.noTime ? '' : fmt(p.st), title: p.title,"],
  // TV Guide: the provider's own categories in the dropdown; a category shows all its channels (with guide data).
  ["const gCats = ['All', 'Sports', 'News', 'Movies', 'Kids', 'Entertainment'];", "const gCats = __RD ? ['All'].concat(__RD.liveCats.filter(n => !/acco?unt|information/i.test(n))) : ['All', 'Sports', 'News', 'Movies', 'Kids', 'Entertainment'];"],
  ["const gRows = CHANNELS.filter(c => (s.gCat === 'All' || c.cat === s.gCat) && (!s.gQ || c.ps.some(p => p.title.toLowerCase().includes(s.gQ.toLowerCase()))));", "const gRows = (__RD && s.gCat !== 'All' && __RD.liveCats.indexOf(s.gCat) >= 0 ? __RD.catChannels(__RD.liveCats.indexOf(s.gCat), ALLCH) : CHANNELS.filter(c => s.gCat === 'All' || !__RD && c.cat === s.gCat)).filter(c => !s.gQ || c.ps.some(p => p.title.toLowerCase().includes(s.gQ.toLowerCase())));"],
  // Menus taller than the window scroll (shell/design-menus.js sets menu.maxH).
  ["<div style=\"position:absolute;left:{{ menu.x }};top:{{ menu.y }};z-index:96;min-width:{{ menu.minW }};padding:5px;", "<div style=\"position:absolute;left:{{ menu.x }};top:{{ menu.y }};z-index:96;min-width:{{ menu.minW }};max-height:{{ menu.maxH }};overflow-y:auto;padding:5px;"],
  // Continue Watching cards: the title's artwork (shell/progress.js via catalog-ui.js).
  ["<div style=\"position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-family:ui-monospace,Menlo,monospace;font-size:10px;color:#6e6e76;\">{{ c.slot }}</div>", "<div style=\"position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-family:ui-monospace,Menlo,monospace;font-size:10px;color:#6e6e76;background:{{ c.bg }};\">{{ c.slot }}</div>"],
  // Player: a long title stops short of the centred transport buttons (ellipsis) instead of running under them.
  ["<div style=\"display:flex;align-items:flex-end;gap:16px;\">\n              <div style=\"flex:1;min-width:0;display:flex;flex-direction:column;gap:6px;\">\n                <sc-if value=\"{{ player.live }}\">", "<div style=\"display:flex;align-items:flex-end;gap:16px;justify-content:space-between;\">\n              <div style=\"flex:1;min-width:0;max-width:calc(50% - 110px);display:flex;flex-direction:column;gap:6px;\">\n                <sc-if value=\"{{ player.live }}\">"],
  // Titles without a rating show no empty badge.
  ["background:rgba(0,0,0,.6);font-variant-numeric:tabular-nums;\">{{ m.rating }}</div>", "background:rgba(0,0,0,.6);font-variant-numeric:tabular-nums;opacity:{{ m.ratingOp }};\">{{ m.rating }}</div>"],
  ["border-radius:5px;background:rgba(0,0,0,.6);\">{{ m.rating }}</div>", "border-radius:5px;background:rgba(0,0,0,.6);opacity:{{ m.ratingOp }};\">{{ m.rating }}</div>"],
  // Hero line: an empty year or rating drops out with its separator.
  ["<div>{{ hero.genre }}</div><div style=\"color:#6e6e76;\">·</div><div>{{ hero.year }}</div><div style=\"color:#6e6e76;\">·</div><div>★ {{ hero.rating }}</div>", "<div>{{ hero.genre }}</div><div style=\"color:#6e6e76;display:{{ hero.yearShow }};\">·</div><div style=\"display:{{ hero.yearShow }};\">{{ hero.year }}</div><div style=\"color:#6e6e76;display:{{ hero.ratingShow }};\">·</div><div style=\"display:{{ hero.ratingShow }};\">★ {{ hero.rating }}</div>"],
  // Guide days carry real weekday names; only today's listings exist, so other days explain that.
  ["guideDays: this.seg(['Today', 'Wed', 'Thu', 'Fri', 'Sat'], ['Today', 'Wed', 'Thu', 'Fri', 'Sat'][s.gDay], l => this.setState({ gDay: ['Today', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(l) })),", "guideDays: __RD ? this.seg(__RD.dayLabels(), 'Today', l => { if (l !== 'Today') this.flash('Listings for ' + l + ' are not published yet — providers send today’s guide.'); }) : this.seg(['Today', 'Wed', 'Thu', 'Fri', 'Sat'], ['Today', 'Wed', 'Thu', 'Fri', 'Sat'][s.gDay], l => this.setState({ gDay: ['Today', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(l) })),"],
  // Live TV and the TV Guide are one screen: the guide grid (provider categories, logos, listings) under the Live TV name.
  ["const NAV = [['home','Home','house','⌘1'],['live','Live TV','tv','⌘2'],['guide','TV Guide','calendar-range','⌘3'],['series','Series','tv-minimal-play','⌘4'],['movies','Movies','film','⌘5'],['rec','Recordings','circle-dot','⌘6'],['downloads','Downloads','download','']];", "const NAV = [['home','Home','house','⌘1'],['live','Live TV','tv','⌘2'],['guide','TV Guide','calendar-range','⌘3'],['series','Series','tv-minimal-play','⌘4'],['movies','Movies','film','⌘5'],['rec','Recordings','circle-dot','⌘6'],['downloads','Downloads','download','']].filter(n => !__RD || n[0] !== 'guide').filter(n => !window.__relayPinWindow || (n[0] !== 'downloads' && n[0] !== 'rec'));"],
  ["nav(v) { const r = this.route();", "nav(v) { if (__RD && v === 'live') v = 'guide'; const r = this.route();"],
  ["guide: 'TV Guide', series: 'Series'", "guide: __RD ? 'Live TV' : 'TV Guide', series: 'Series'"],
  ["const navItems = NAV.map(([id, label, icon]) => { const a = RV === id && !s.q;", "const navItems = NAV.map(([id, label, icon]) => { const a = (RV === id || __RD && id === 'live' && RV === 'guide') && !s.q;"],
];

// Mobile Previous/Next pager in the design's style: pill buttons (dimmed at either end) around "Page x / y".
function mobilePager(prefix, label) {
  const btn = (fn, op, text) => `<div role="button" onClick="{{ ${prefix}${fn} }}" style="height:36px;min-width:104px;padding:0 14px;border-radius:18px;background:#fff;box-shadow:0 1px 2px rgba(0,0,0,.06),0 0 0 .5px rgba(0,0,0,.04);display:flex;align-items:center;justify-content:center;gap:6px;font-size:15px;font-weight:600;color:#1c1c1e;opacity:{{ ${prefix}${op} }};" style-active="transform:scale(.97);">${text}</div>`;
  return `<sc-if value="{{ ${prefix}Paged }}"><div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:12px 0 4px;">${btn('Prev', 'PrevOp', '<span style="font-size:20px;line-height:1;margin-top:-2px;">‹</span>Previous')}<span aria-live="polite" style="font-size:13px;font-weight:600;color:#8e8e93;font-variant-numeric:tabular-nums;text-align:center;">${label}</span>${btn('Next', 'NextOp', 'Next<span style="font-size:20px;line-height:1;margin-top:-2px;">›</span>')}</div></sc-if>`;
}
const MOBILE_DATA_HOOKS = [
  ["const PLAYLISTS = [{ name: 'Home Fiber', h: 75 }, { name: 'Sports Pack', h: 25 }, { name: 'Euro Mix', h: 150 }, { name: 'Cinema Vault', h: 290 }, { name: 'Kids Corner', h: 220 }];",
    "const PLAYLISTS = window.__relayLibrary.mobilePlaylists([{ name: 'Home Fiber', h: 75 }, { name: 'Sports Pack', h: 25 }, { name: 'Euro Mix', h: 150 }, { name: 'Cinema Vault', h: 290 }, { name: 'Kids Corner', h: 220 }]);"],
  ["val('Refresh now', 'refresh-cw', '2 hours ago', () => this.toastMsg(p.name + ' refreshed'))", "val('Refresh now', 'refresh-cw', __RD ? __RD.importedAgo : '2 hours ago', () => __RD ? window.__relayCatalogUI.refresh(this) : this.toastMsg(p.name + ' refreshed'))"],
  ["this.toastMsg('Playlist added');", "this.toastMsg('Playlist added'); if (!window.__relayOnboarding || !window.__relayOnboarding.isActive()) window.__relayLibrary.adoptFromDesign(this);"],
  ["const SYS = { Orange:", "const __RD = window.__relayLive || null;\nconst SYS = { Orange:"],
  ["const HEROES = [", "const HEROES = __RD ? __RD.heroes.map(x => ({ ...x, kind: x.kind.toUpperCase(), bg: x.tint })) : ["],
  ["const SERIES = [[", "const SERIES = __RD ? __RD.series.slice(0, 8).map(x => [x.title, x.genre]) : [["],
  ["const MOVIES = [[", "const MOVIES = __RD ? __RD.movies.slice(0, 8).map(x => [x.title, x.genre]) : [["],
  ["const CHANNELS = [", "const CHANNELS = __RD ? __RD.channels : ["],
  ["const LIVE_CATS = [", "const LIVE_CATS = __RD ? __RD.liveCats : ["],
  ["  openTitle(t, kind, h) {", "  openTitle(t, kind, h, entry) { if (__RD) { const item = entry || __RD.findTitle(t, String(kind || 'series').toLowerCase()); if (!item) return this.confirm('Title unavailable', 'Choose a title from your playlist.', 'OK', () => {}); return window.__relayCatalogUI.openMobile(this, item); }"],
  ["  playLive(i) {", "  playLive(i) { if (__RD && !CHANNELS[i]) return this.confirm('No channel available', 'Choose a channel from your playlist.', 'OK', () => {});"],
  ["this.setState({ tab: t, cat: null, screen: null, q: '', menu: null }", "this.setState({ tab: t, cat: null, screen: null, q: '', menu: null, libraryBrowsePage: 0, librarySearchPage: 0 }"],
  ["    if (q) {", "    if (q && !__RD) {"],
  ["    return {\n      ...addVals,", "    return window.__relayCatalogUI.mobile(this, {\n      ...addVals,"],
  ["      toast: s.toast,\n    };\n  }\n}", "      toast: s.toast,\n    });\n  }\n}"],
  ["else if (done) { PLAYLISTS.push", "else if (done) { if (!window.__relayCanFinishImport || !window.__relayCanFinishImport(this, A)) return; PLAYLISTS.push"],
  ["done ? '2,418 channels · 1,920 series · 6,044 movies'", "done ? (window.__relayImportSummary || 'Playlist imported')"],
  ["this.setState({ q: e.target.value })", "this.setState({ q: e.target.value, librarySearchPage: 0 })"],
  ["this.setState({ scope: l })", "this.setState({ scope: l, librarySearchPage: 0 })"],
  ["            <div style=\"font-size:13px;color:#8e8e93;padding:0 4px 4px;\">{{ catCount }}</div>", "            <div style=\"font-size:13px;color:#8e8e93;padding:0 4px 4px;\">{{ catCount }}</div>\n" + mobilePager('libraryBrowse', 'Page {{ libraryBrowsePage }}')],
  ["            <sc-if value=\"{{ noResults }}\"><div style=\"padding:80px 20px;text-align:center;\"><div style=\"font-size:20px;font-weight:700;\">No Results</div><div style=\"color:#8e8e93;margin-top:4px;\">for “{{ q }}”</div></div></sc-if>", "            <sc-if value=\"{{ noResults }}\"><div style=\"padding:80px 20px;text-align:center;\"><div style=\"font-size:20px;font-weight:700;\">No Results</div><div style=\"color:#8e8e93;margin-top:4px;\">for “{{ q }}”</div></div></sc-if>\n<div style=\"padding:0 16px;\">" + mobilePager('librarySearch', '{{ resultCount }} · {{ librarySearchPage }}') + "</div>"],
  ["              <sc-if value=\"{{ detail.isSeries }}\"><div style=\"display:flex;flex-direction:column;gap:10px;\"><div style=\"display:flex;align-items:center;justify-content:space-between;\"><div style=\"font-size:12px;font-weight:700;letter-spacing:.06em;opacity:.6;\">EPISODES</div><div onClick=\"{{ nextSeason }}\" style=\"height:30px;padding:0 10px 0 12px;border-radius:15px;background:rgba(255,255,255,.18);backdrop-filter:blur(16px);display:flex;align-items:center;gap:6px;font-size:14px;font-weight:600;\">{{ seasonLabel }}<div style=\"width:13px;height:13px;flex:none;background:currentColor;-webkit-mask:url(https://unpkg.com/lucide-static@0.469.0/icons/chevrons-up-down.svg) center/contain no-repeat;mask:url(https://unpkg.com/lucide-static@0.469.0/icons/chevrons-up-down.svg) center/contain no-repeat;\"></div></div></div>", "<sc-if value=\"{{ seriesStatus }}\"><div role=\"status\" style=\"padding:12px 0;\">{{ seriesStatus }}<sc-if value=\"{{ seriesRetryVisible }}\"><button type=\"button\" onClick=\"{{ seriesRetry }}\">Retry episodes</button></sc-if></div></sc-if>\n              <sc-if value=\"{{ detail.isSeries }}\"><div style=\"display:flex;flex-direction:column;gap:10px;\"><div style=\"display:flex;align-items:center;justify-content:space-between;\"><div style=\"font-size:12px;font-weight:700;letter-spacing:.06em;opacity:.6;\">EPISODES</div><sc-if value=\"{{ manySeasons }}\"><div role=\"button\" aria-haspopup=\"listbox\" onClick=\"{{ nextSeason }}\" style=\"height:30px;padding:0 10px 0 12px;border-radius:15px;background:rgba(255,255,255,.18);backdrop-filter:blur(16px);display:flex;align-items:center;gap:6px;font-size:14px;font-weight:600;\" style-active=\"transform:scale(.95);background:rgba(255,255,255,.32);\">{{ seasonLabel }}<div style=\"width:13px;height:13px;flex:none;background:currentColor;-webkit-mask:url(https://unpkg.com/lucide-static@0.469.0/icons/chevrons-up-down.svg) center/contain no-repeat;mask:url(https://unpkg.com/lucide-static@0.469.0/icons/chevrons-up-down.svg) center/contain no-repeat;\"></div></div></sc-if><sc-if value=\"{{ oneSeason }}\"><div style=\"font-size:14px;font-weight:600;opacity:.85;\">{{ seasonLabel }}</div></sc-if></div>"],
  ["<div style=\"width:11px;height:11px;border-radius:3px;background:{{ r.c }};\"></div>{{ r.src }}", "<div style=\"width:13px;height:13px;flex:none;border-radius:3px;background:{{ r.c }};-webkit-mask:{{ r.mask }};mask:{{ r.mask }};\"></div>{{ r.src }}"],
  // Phone fixes found on a real device: Android-only system chrome, real artwork/initials/logos instead
  // of placeholder labels, wrapping facts row, no empty guide times, supported playlist types only.
  ["<div style=\"position:absolute;top:0;left:0;right:0;height:54px;display:flex;align-items:center;justify-content:space-between;padding:4px 34px 0 46px;", "<div data-relay-fake-chrome=\"status\" style=\"position:absolute;top:0;left:0;right:0;height:54px;display:flex;align-items:center;justify-content:space-between;padding:4px 34px 0 46px;"],
  ["<div style=\"position:absolute;top:11px;left:50%;transform:translateX(-50%);width:124px;height:36px;border-radius:18px;background:#000;z-index:81;", "<div data-relay-fake-chrome=\"island\" style=\"position:absolute;top:11px;left:50%;transform:translateX(-50%);width:124px;height:36px;border-radius:18px;background:#000;z-index:81;"],
  ["<div style=\"position:absolute;bottom:8px;left:50%;transform:translateX(-50%);width:138px;height:5px;border-radius:3px;background:{{ homeInd }};", "<div data-relay-fake-chrome=\"home\" style=\"position:absolute;bottom:8px;left:50%;transform:translateX(-50%);width:138px;height:5px;border-radius:3px;background:{{ homeInd }};"],
  ["color:rgba(255,255,255,.45);\">drop hero key art</div>", "color:rgba(255,255,255,.45);opacity:{{ hero.slotOp }};\">drop hero key art</div>"],
  ["color:rgba(0,0,0,.35);\">poster</div>", "color:rgba(0,0,0,.35);opacity:{{ m.slotOp }};\">poster</div>", "all"],
  ["<div style=\"font-size:11px;color:#8e8e93;font-variant-numeric:tabular-nums;white-space:nowrap;\">until {{ r.nextTime }}</div>", "<sc-if value=\"{{ r.nextTime }}\"><div style=\"font-size:11px;color:#8e8e93;font-variant-numeric:tabular-nums;white-space:nowrap;\">until {{ r.nextTime }}</div></sc-if>", "all"],
  ["<div style=\"display:flex;gap:30px;\"><sc-for list=\"{{ dRatings }}\"", "<div style=\"display:flex;flex-wrap:wrap;gap:12px 24px;\"><sc-for list=\"{{ dRatings }}\""],
  ["<div style=\"position:relative;height:107px;border-radius:12px;background:repeating-linear-gradient(135deg,rgba(255,255,255,.1) 0 8px,rgba(255,255,255,.15) 8px 16px);\">", "<div style=\"position:relative;height:107px;border-radius:12px;background:repeating-linear-gradient(135deg,rgba(255,255,255,.1) 0 8px,rgba(255,255,255,.15) 8px 16px);\"><div style=\"position:absolute;inset:0;border-radius:inherit;background:{{ e.bg }};\"></div>"],
  ["<div style=\"width:54px;height:54px;border-radius:50%;background:repeating-linear-gradient(135deg,rgba(255,255,255,.12) 0 6px,rgba(255,255,255,.18) 6px 12px);\"></div>", "<div style=\"width:54px;height:54px;border-radius:50%;background:repeating-linear-gradient(135deg,rgba(255,255,255,.12) 0 6px,rgba(255,255,255,.18) 6px 12px);display:flex;align-items:center;justify-content:center;font-size:17px;font-weight:600;color:rgba(255,255,255,.85);position:relative;overflow:hidden;\"><div style=\"position:absolute;inset:0;background:{{ c.photoBg }};\"></div>{{ c.photo }}</div>"],
  // "Next Channel" belongs to live errors only: a movie has no next channel.
  ["<div onClick=\"{{ streamNext }}\" style=\"height:30px;padding:0 14px;border-radius:15px;background:rgba(255,255,255,.2);display:flex;align-items:center;font-size:14px;font-weight:600;\">Next Channel</div>", "<sc-if value=\"{{ streamHasNext }}\"><div onClick=\"{{ streamNext }}\" style=\"height:30px;padding:0 14px;border-radius:15px;background:rgba(255,255,255,.2);display:flex;align-items:center;font-size:14px;font-weight:600;\">Next Channel</div></sc-if>"],
  ["return { streamErr: err, streamErrMsg:", "return { streamHasNext: !!p && p.live, streamErr: err, streamErrMsg:"],
  ["color:#48484a;\">video stream</div>", "color:#48484a;opacity:{{ videoLabelOp }};\">video stream</div>"],
  ["color:#3a3a40;\">video stream</div>", "color:#3a3a40;opacity:{{ videoLabelOp }};\">video stream</div>"],
  ["<div onClick=\"{{ toggleAddEpg }}\" style=\"display:flex;align-items:center;", "<div onClick=\"{{ toggleAddEpg }}\" style=\"display:flex;display:{{ addEpgDisplay }};align-items:center;"],
  ["const addTypes = [['xtream', 'Xtream Codes', 'Server, username and password', 'server'], ['m3u', 'M3U playlist URL', 'A link to an .m3u or .m3u8 file', 'link'], ['file', 'Playlist file', 'Import from Files', 'folder']];", "const addTypes = __RD || window.relayShell ? window.__relayPlaylistTypes.rows(false) : [['xtream', 'Xtream Codes', 'Server, username and password', 'server'], ['m3u', 'M3U playlist URL', 'A link to an .m3u or .m3u8 file', 'link'], ['file', 'Playlist file', 'Import from Files', 'folder']];"],
  ["addFields: addF[A.type].map(", "addFields: window.__relayPlaylistTypes.fields(addF, '')[A.type].map("],
  ["importSteps: [['Connecting', 0, 15], ['Channels', 15, 45], ['Series & movies', 45, 75], ['TV Guide', 75, 100]].map(", "importSteps: window.__relayPlaylistTypes.steps(A.type, [['Connecting', 0, 15], ['Channels', 15, 45], ['Series & movies', 45, 75], ['Saving library', 75, 100]]).map("],
  ["addNext: () => { if (A.step === 1) setA({ step: 2 });", "addNext: () => { if (A.step === 1) { if (!window.__relayPlaylistTypes.next(this)) setA({ step: 2 }); }"],
  // The Library's Continue watching row only when it has items.
  ["animation:mFade .25s both;\">\n            <div style=\"display:flex;flex-direction:column;gap:10px;\">\n              <div style=\"padding:0 16px;font-size:19px;font-weight:700;color:#8e8e93;\">Continue watching</div>", "animation:mFade .25s both;\">\n            <sc-if value=\"{{ hasLibCont }}\"><div style=\"display:flex;flex-direction:column;gap:10px;\">\n              <div style=\"padding:0 16px;font-size:19px;font-weight:700;color:#8e8e93;\">Continue watching</div>"],
  ["                </sc-for>\n              </div>\n            </div>\n\n            <sc-if value=\"{{ isLive }}\">", "                </sc-for>\n              </div>\n            </div></sc-if>\n\n            <sc-if value=\"{{ isLive }}\">"],
  ["'Saved securely in your Keychain.'", "(window.relayShell && window.relayShell.kind === 'browser' ? 'Saved in this browser’s encrypted local storage.' : 'Saved securely on this device.')"],
  ["this.toastMsg(p.name + ' deleted'); this.popSub();", "if (__RD) return window.__relayCatalogUI.forget(this); this.toastMsg(p.name + ' deleted'); this.popSub();"],
  // Downloads screen: real free space (the design's demo text stays the default).
  ["<div style=\"color:#8e8e93;\">212 GB free</div>", "<div style=\"color:#8e8e93;\">{{ dlFree }}</div>"],
  ["dlUsed: used.toFixed(1) + ' GB used by downloads',", "dlUsed: used.toFixed(1) + ' GB used by downloads', dlFree: '212 GB free',"],
  // Channel badges without a logoBg binding (search results, guide grid): the logo via logoStyle.
  ["justify-content:center;\">{{ r.code }}</div>", "justify-content:center;{{ r.logoStyle }}\">{{ r.code }}</div>"],
  ["10px rgba(242,242,247,.9);\">{{ r.code }}</div>", "10px rgba(242,242,247,.9);{{ r.logoStyle }}\">{{ r.code }}</div>"],
  ["gDays: segs(['Today', 'Tue', 'Wed', 'Thu', 'Fri'], ['Today', 'Tue', 'Wed', 'Thu', 'Fri'][s.gDay], l => this.setState({ gDay: ['Today', 'Tue', 'Wed', 'Thu', 'Fri'].indexOf(l) })),", "gDays: __RD ? segs(__RD.dayLabels(), 'Today', l => { if (l !== 'Today') this.toastMsg('Listings for ' + l + ' are not published yet — providers send today’s guide.'); }) : segs(['Today', 'Tue', 'Wed', 'Thu', 'Fri'], ['Today', 'Tue', 'Wed', 'Thu', 'Fri'][s.gDay], l => this.setState({ gDay: ['Today', 'Tue', 'Wed', 'Thu', 'Fri'].indexOf(l) })),"],
  // Trending cards: hide the placeholder label under real artwork; titles without a rating show no badge.
  ["font-family:ui-monospace,Menlo,monospace;font-size:10px;color:rgba(0,0,0,.35);\">backdrop</div>", "font-family:ui-monospace,Menlo,monospace;font-size:10px;color:rgba(0,0,0,.35);\"><span style=\"opacity:{{ m.slotOp }};\">backdrop</span></div>"],
  ["background:rgba(0,0,0,.55);color:#fff;font-size:11px;font-weight:600;\">{{ m.rating }}</div>", "background:rgba(0,0,0,.55);color:#fff;font-size:11px;font-weight:600;opacity:{{ m.ratingOp }};\">{{ m.rating }}</div>", "all"],
  // Long category grids get the pager at the bottom too.
  ["              </div>\n            </sc-if>\n          </div>\n        </sc-if>\n        <sc-if value=\"{{ isGuideScr }}\">", "              </div>\n            </sc-if>\n" + mobilePager('libraryBrowse', 'Page {{ libraryBrowsePage }}') + "\n          </div>\n        </sc-if>\n        <sc-if value=\"{{ isGuideScr }}\">"],
  // The title page closes with a back chevron at the top left, like every other pushed screen.
  ["<div onClick=\"{{ closeDetail }}\" style=\"position:absolute;top:60px;right:16px;width:36px;height:36px;border-radius:50%;background:rgba(255,255,255,.2);backdrop-filter:blur(20px);border:.5px solid rgba(255,255,255,.35);display:flex;align-items:center;justify-content:center;color:#fff;z-index:3;\">\n            <div style=\"width:18px;height:18px;background:currentColor;-webkit-mask:url(https://unpkg.com/lucide-static@0.469.0/icons/x.svg) center/contain no-repeat;mask:url(https://unpkg.com/lucide-static@0.469.0/icons/x.svg) center/contain no-repeat;\"></div>", "<div role=\"button\" aria-label=\"Back\" onClick=\"{{ closeDetail }}\" style=\"position:absolute;top:max(60px,calc(env(safe-area-inset-top) + 14px));left:16px;width:40px;height:40px;border-radius:50%;background:rgba(255,255,255,.2);backdrop-filter:blur(20px);border:.5px solid rgba(255,255,255,.35);display:flex;align-items:center;justify-content:center;color:#fff;z-index:3;\">\n            <div style=\"width:22px;height:22px;background:currentColor;-webkit-mask:url(https://unpkg.com/lucide-static@0.469.0/icons/chevron-left.svg) center/contain no-repeat;mask:url(https://unpkg.com/lucide-static@0.469.0/icons/chevron-left.svg) center/contain no-repeat;\"></div>"],
  // Full screen fills the real screen (rotated, the app is portrait-locked) instead of a fixed iPhone-sized box.
  ["onClick=\"{{ landTap }}\" style=\"position:absolute;left:50%;top:50%;width:852px;height:380px;margin:-190px 0 0 -426px;transform:rotate(90deg);", "onClick=\"{{ landTap }}\" style=\"position:absolute;left:50%;top:50%;width:100vh;height:100vw;margin:-50vw 0 0 -50vh;transform:rotate(90deg);"],
  // Landscape player: the overlay's gesture layer covers the design's exit button, so the overlay's own
  // Exit Full Screen control (bottom cluster) is the one shown — no dead duplicate at the top.
  ["<div onClick=\"{{ exitLand }}\" style=\"width:40px;height:40px;border-radius:50%;background:rgba(255,255,255,.18);backdrop-filter:blur(20px);border:.5px solid rgba(255,255,255,.3);display:flex;align-items:center;justify-content:center;\">", "<div onClick=\"{{ exitLand }}\" style=\"width:40px;height:40px;border-radius:50%;background:rgba(255,255,255,.18);backdrop-filter:blur(20px);border:.5px solid rgba(255,255,255,.3);display:none;align-items:center;justify-content:center;\">"],
  ["<div>{{ hero.genre }}</div><div>·</div><div>{{ hero.year }}</div><div>·</div><div>★{{ hero.rating }}</div>", "<div>{{ hero.genre }}</div><div style=\"display:{{ hero.yearShow }};\">·</div><div style=\"display:{{ hero.yearShow }};\">{{ hero.year }}</div><div style=\"display:{{ hero.ratingShow }};\">·</div><div style=\"display:{{ hero.ratingShow }};\">★{{ hero.rating }}</div>"],
  // Playlist menu: Send to TV (scan the QR code on a TV, shell/pair-ui.js).
  ["{ isItem: true, label: 'Add Playlist…', icon: I('circle-plus'), iconBg: '#1c1c1e', run: () => this.openAdd() }] };", "{ isItem: true, label: 'Add Playlist…', icon: I('circle-plus'), iconBg: '#1c1c1e', run: () => this.openAdd() }].concat(window.__relayPairUI && window.__relayPairUI.canSend() ? [{ isItem: true, label: 'Send to TV…', icon: I('tv'), iconBg: '#1c1c1e', run: () => { this.setState({ menu: null }); window.__relayPairUI.sendDialog(); } }] : []) };"],
  // Live TV is the guide: the Live tab shows the guide (days, provider categories, every channel with now/next).
  ["isLive: s.tab === 'live',", "isLive: s.tab === 'live' && !__RD,"],
  ["const isLib = ['live', 'series', 'movies'].includes(s.tab) && s.cat === null && !s.q;", "const isLib = ['live', 'series', 'movies'].includes(s.tab) && s.cat === null && !s.q && !(__RD && s.tab === 'live');"],
  ["isGuideScr: s.screen === 'guide' && !s.q,", "isGuideScr: (s.screen === 'guide' || __RD && s.tab === 'live' && s.cat === null && !s.screen) && !s.q,"],
  ["              </sc-for></sc-if>\n          </div>\n        </sc-if>\n        <sc-if value=\"{{ isRecScr }}\">", "              </sc-for></sc-if>\n" + mobilePager('guide', '{{ guideCount }} · Page {{ guidePage }}') + "\n          </div>\n        </sc-if>\n        <sc-if value=\"{{ isRecScr }}\">"],
  // Live TV and the TV Guide are one screen: the TV Guide entry opens the Live TV tab (channels with now/next).
  ["push(screen) { this.setState({ screen, cat: null, q: '', menu: null }, () => this.resetScroll()); }", "push(screen) { if (__RD && screen === 'guide') return this.setTab('live'); this.setState({ screen, cat: null, q: '', menu: null }, () => this.resetScroll()); }"],
];

const IOS_SCRIPTS = ['backup.js', 'pro-looks.js', 'pro-store.js', 'pro-page.js', 'pro-picker.js', 'ios-format.js', 'ios-store.js', 'ios-accounts.js', 'ios-tmdb.js', 'ios-prefs.js', 'ios-options.js', 'ios-scrub.js', 'ios-data.js', 'ios-watch.js', 'ios-source-match.js', 'ios-sources.js', 'ios-motion.js', 'ios-pill.js', 'ios-player.js', 'ios-ad-policy.js', 'ios-ads.js', 'ios-settings.js', 'ios-ui.js'];
const IOS_STYLES = ['ios-ui.css', 'ios-player.css', 'pro-page.css', 'pro-picker.css', 'ios-sources.css'];
const TARGETS = [
  {
    name: 'desktop',
    source: 'Relay TV v2.dc.html',
    viewport: DESIGN_VIEWPORT,
    head: [
      '<title>Relay TV</title>',
      '<script src="./shell/dc-resources.js"></script>',
      '<script src="./shell/dc-bridge.js"></script>',
      '<script src="./shell/error-reports.js"></script>',
      '<script src="./shell/profiles.js"></script>',
      '<link rel="stylesheet" href="./shell/desktop-shell.css">',
      '<script src="./shell/desktop-shell.js"></script>',
      '<link rel="stylesheet" href="./shell/theme.css">',
      '<script src="./shell/theme.js"></script>',
      '<script src="./shell/desktop-features.js"></script>',
      '<link rel="stylesheet" href="./shell/pro-page.css">', '<link rel="stylesheet" href="./shell/pro-picker.css">', '<link rel="stylesheet" href="./shell/mac-pro.css">',
      ...['pro-looks', 'pro-store', 'pro-page', 'pro-picker', 'mac-pro'].map((f) => `<script src="./shell/${f}.js"></script>`),
      '<script src="./shell/design-menus.js"></script>',
      '<script src="./shell/downloads.js"></script>',
      '<script src="./shell/library-state.js"></script>',
      '<script src="./shell/provider-client.js"></script>',
      '<script src="./shell/provider-store.js"></script>',
      '<script src="./shell/media-common.js"></script>',
      '<script src="./shell/media-jellyfin.js"></script>',
      '<script src="./shell/media-plex.js"></script>',
      '<script src="./shell/media-server.js"></script>',
      '<script src="./shell/provider-runtime.js"></script>',
      '<script src="./shell/m3u.js"></script>',
      '<script src="./shell/playlists.js"></script>',
      '<script src="./shell/epg.js"></script>',
      '<script src="./shell/reminders.js"></script>',
      '<script src="./shell/dvr-timers.js"></script>',
      '<script src="./shell/storage.js"></script>',
      '<script src="./shell/account-status.js"></script>',
      '<script src="./shell/playlist-health.js"></script>',
      '<script src="./shell/tmdb.js"></script>',
      '<script src="./shell/hdr.js"></script>',
      '<script src="./shell/title-details.js"></script>',
      '<script src="./shell/progress.js"></script>',
      '<script src="./shell/catalog-ui.js"></script>',
      '<script src="./shell/i18n.js"></script>',
      '<link rel="stylesheet" href="./shell/onboarding.css">',
      '<script src="./shell/onboarding.js"></script>',
      '<link rel="stylesheet" href="./shell/dropdown.css">',
      '<script src="./shell/dropdown.js"></script>',
      '<script src="./shell/setting-rows.js"></script>',
      '<script src="./shell/playlist-types.js"></script>',
      '<script src="./shell/art-url.js"></script>',
      '<script src="./shell/channel-logos.js"></script>',
      '<script src="./shell/live-data.js"></script>',
      '<script src="./shell/channel-number.js"></script>',
      '<script src="./shell/search-filters.js"></script>',
      '<script src="./shell/recommend.js"></script>',
      '<script src="./shell/import-hook.js"></script>',
      '<link rel="stylesheet" href="./shell/player.css">',
      '<link rel="stylesheet" href="./shell/player-ui.css">',
      '<script src="./config.js"></script>',
      '<script src="./shell/player-prefs.js"></script>',
      '<script src="./shell/secrets.js"></script>',
      '<script src="./shell/keys.js"></script>',
      '<script src="./shell/trakt.js"></script>',
      '<script src="./shell/integrations.js"></script>',
      '<script src="./shell/vpn-catalog.js"></script>',
      '<script src="./shell/vpn.js"></script>',
      '<script src="./shell/vpn-setup-ui.js"></script>',
      '<script src="./shell/vpn-lifecycle.js"></script>',
      '<script src="./shell/xmltv.js"></script>',
      '<script src="./shell/xmltv-sources.js"></script>',
      '<link rel="stylesheet" href="./shell/pair.css">',
      '<script src="./vendor/qrcode.js"></script>',
      '<script src="./shell/pair.js"></script>',
      '<script src="./shell/pair-ui.js"></script>',
      '<link rel="stylesheet" href="./shell/profiles.css">',
      '<script src="./shell/profiles-ui.js"></script>',
      '<script src="./shell/subtitles.js"></script>',
      '<script src="./shell/subsource.js"></script>',
      '<script src="./shell/player-cast.js"></script>',
      '<script src="./vendor/mpegts.js"></script>',
      '<script src="./shell/native-cues.js"></script>',
      '<script src="./shell/native-video.js"></script>',
      '<script src="./shell/player.js"></script>',
      '<script src="./shell/frame-rate.js"></script>',
      '<script src="./shell/video-settings.js"></script>',
      '<script src="./shell/sleep-timer.js"></script>',
      '<script src="./shell/player-ui.js"></script>',
      '<script src="./shell/channel-overrides.js"></script>',
      '<script src="./shell/guide-actions.js"></script>',
      '<script src="./shell/home-recs.js"></script>',
      '<script src="./shell/new-episodes.js"></script>',
      '<script src="./shell/backup.js"></script>',
      '<script src="./shell/settings-extras.js"></script>',
      '<script src="./shell/playlist-switch.js"></script>',
      '<script src="./shell/dvr-ui.js"></script>',
    ],
    shell: ['error-reports.js', 'channel-overrides.js', 'guide-actions.js', 'home-recs.js', 'new-episodes.js', 'backup.js', 'settings-extras.js', 'playlist-switch.js', 'dvr-ui.js', 'channel-number.js', 'dc-resources.js', 'dc-bridge.js', 'profiles.js', 'desktop-shell.css', 'desktop-shell.js', 'theme.css', 'theme.js', 'desktop-features.js', 'pro-looks.js', 'pro-store.js', 'pro-page.js', 'pro-page.css', 'pro-picker.js', 'pro-picker.css', 'mac-pro.js', 'mac-pro.css', 'design-menus.js', 'downloads.js', 'library-state.js', 'provider-client.js', 'provider-store.js', 'media-common.js', 'media-jellyfin.js', 'media-plex.js', 'media-server.js', 'provider-runtime.js', 'm3u.js', 'playlists.js', 'epg.js', 'reminders.js', 'dvr-timers.js', 'storage.js', 'account-status.js', 'playlist-health.js', 'tmdb.js', 'hdr.js', 'title-details.js', 'progress.js', 'catalog-ui.js', 'i18n.js', 'onboarding.css', 'onboarding.js', 'dropdown.css', 'dropdown.js', 'setting-rows.js', 'playlist-types.js', 'art-url.js', 'channel-logos.js', 'live-data.js', 'search-filters.js', 'recommend.js', 'import-hook.js', 'player.css', 'player-ui.css', 'player-prefs.js', 'secrets.js', 'keys.js', 'trakt.js', 'integrations.js', 'vpn-catalog.js', 'vpn.js', 'vpn-setup-ui.js', 'vpn-lifecycle.js', 'xmltv.js', 'xmltv-sources.js', 'pair.css', 'pair.js', 'pair-ui.js', 'profiles.css', 'profiles-ui.js', 'subtitles.js', 'subsource.js', 'player-cast.js', 'native-cues.js', 'native-video.js', 'frame-rate.js', 'video-settings.js', 'player.js', 'sleep-timer.js', 'player-ui.js', 'boot.js'],
    bootGate: true,
    dataHooks: DESKTOP_DATA_HOOKS,
    stageTo: path.join(ROOT, 'desktop', 'www'),
  },
  {
    name: 'mobile',
    source: 'Relay TV Mobile.dc.html',
    viewport: MOBILE_VIEWPORT,
    head: [
      '<title>Relay TV</title>',
      '<script src="./shell/dc-resources.js"></script>',
      '<script src="./shell/dc-bridge.js"></script>',
      '<script src="./shell/error-reports.js"></script>',
      '<script src="./shell/profiles.js"></script>',
      '<link rel="stylesheet" href="./shell/mobile-shell.css">',
      '<script src="./vendor/capacitor.js"></script>',
      '<script src="./vendor/jsQR.js"></script>',
      '<script src="./shell/mobile-shell.js"></script>',
      '<script src="./shell/library-state.js"></script>',
      '<script src="./shell/provider-client.js"></script>',
      '<script src="./shell/provider-store.js"></script>',
      '<script src="./shell/media-common.js"></script>',
      '<script src="./shell/media-jellyfin.js"></script>',
      '<script src="./shell/media-plex.js"></script>',
      '<script src="./shell/media-server.js"></script>',
      '<script src="./shell/provider-runtime.js"></script>',
      '<script src="./shell/m3u.js"></script>',
      '<script src="./shell/playlists.js"></script>',
      '<script src="./shell/epg.js"></script>',
      '<script src="./shell/reminders.js"></script>',
      '<script src="./shell/dvr-timers.js"></script>',
      '<script src="./shell/account-status.js"></script>',
      '<script src="./shell/playlist-health.js"></script>',
      '<script src="./shell/tmdb.js"></script>',
      '<script src="./shell/hdr.js"></script>',
      '<script src="./shell/title-details.js"></script>',
      '<script src="./shell/progress.js"></script>',
      '<script src="./shell/catalog-ui.js"></script>',
      '<script src="./shell/network-policy.js"></script>',
      '<script src="./shell/download-quota.js"></script>',
      '<script src="./shell/media-proxy.js"></script>',
      '<script src="./shell/mobile-settings.js"></script>',
      '<script src="./shell/mobile-features.js"></script>',
      '<script src="./shell/mobile-downloads.js"></script>',
      '<script src="./shell/i18n.js"></script>',
      '<link rel="stylesheet" href="./shell/onboarding.css">',
      '<script src="./shell/onboarding.js"></script>',
      '<link rel="stylesheet" href="./shell/dropdown.css">',
      '<script src="./shell/dropdown.js"></script>',
      '<script src="./shell/setting-rows.js"></script>',
      '<script src="./shell/playlist-types.js"></script>',
      '<script src="./shell/art-url.js"></script>',
      '<script src="./shell/channel-logos.js"></script>',
      '<script src="./shell/live-data.js"></script>',
      '<script src="./shell/search-filters.js"></script>',
      '<script src="./shell/recommend.js"></script>',
      '<script src="./shell/import-hook.js"></script>',
      '<link rel="stylesheet" href="./shell/player.css">',
      '<link rel="stylesheet" href="./shell/player-ui.css">',
      '<script src="./config.js"></script>',
      '<script src="./shell/player-prefs.js"></script>',
      '<script src="./shell/secrets.js"></script>',
      '<script src="./shell/keys.js"></script>',
      '<script src="./shell/trakt.js"></script>',
      '<script src="./shell/integrations.js"></script>',
      '<script src="./shell/vpn-catalog.js"></script>',
      '<script src="./shell/vpn.js"></script>',
      '<script src="./shell/vpn-setup-ui.js"></script>',
      '<script src="./shell/vpn-lifecycle.js"></script>',
      '<script src="./shell/xmltv.js"></script>',
      '<script src="./shell/xmltv-sources.js"></script>',
      '<link rel="stylesheet" href="./shell/pair.css">',
      '<script src="./vendor/qrcode.js"></script>',
      '<script src="./shell/pair.js"></script>',
      '<script src="./shell/pair-ui.js"></script>',
      '<link rel="stylesheet" href="./shell/remote.css">',
      '<script src="./shell/remote.js"></script>',
      '<script src="./shell/remote-ui.js"></script>',
      '<link rel="stylesheet" href="./shell/profiles.css">',
      '<script src="./shell/profiles-ui.js"></script>',
      '<script src="./shell/subtitles.js"></script>',
      '<script src="./shell/subsource.js"></script>',
      '<script src="./shell/player-cast.js"></script>',
      '<script src="./vendor/mpegts.js"></script>',
      '<script src="./shell/native-cues.js"></script>',
      '<script src="./shell/native-video.js"></script>',
      '<script src="./shell/player.js"></script>',
      '<script src="./shell/frame-rate.js"></script>',
      '<script src="./shell/video-settings.js"></script>',
      '<script src="./shell/sleep-timer.js"></script>',
      '<script src="./shell/player-ui.js"></script>',
      '<script src="./shell/native-media.js"></script>',
      '<script src="./shell/channel-overrides.js"></script>',
      '<script src="./shell/new-episodes.js"></script>',
    ],
    shell: ['remote.css', 'remote.js', 'remote-ui.js', 'network-policy.js', 'download-quota.js', 'native-media.js', 'error-reports.js', 'channel-overrides.js', 'new-episodes.js', 'dc-resources.js', 'dc-bridge.js', 'profiles.js', 'mobile-shell.css', 'mobile-shell.js', 'library-state.js', 'provider-client.js', 'provider-store.js', 'media-common.js', 'media-jellyfin.js', 'media-plex.js', 'media-server.js', 'provider-runtime.js', 'm3u.js', 'playlists.js', 'epg.js', 'reminders.js', 'dvr-timers.js', 'account-status.js', 'playlist-health.js', 'tmdb.js', 'hdr.js', 'title-details.js', 'progress.js', 'catalog-ui.js', 'media-proxy.js', 'mobile-settings.js', 'mobile-features.js', 'mobile-downloads.js', 'i18n.js', 'onboarding.css', 'onboarding.js', 'dropdown.css', 'dropdown.js', 'setting-rows.js', 'playlist-types.js', 'art-url.js', 'channel-logos.js', 'live-data.js', 'search-filters.js', 'recommend.js', 'import-hook.js', 'player.css', 'player-ui.css', 'player-prefs.js', 'secrets.js', 'keys.js', 'trakt.js', 'integrations.js', 'vpn-catalog.js', 'vpn.js', 'vpn-setup-ui.js', 'vpn-lifecycle.js', 'xmltv.js', 'xmltv-sources.js', 'pair.css', 'pair.js', 'pair-ui.js', 'profiles.css', 'profiles-ui.js', 'subtitles.js', 'subsource.js', 'player-cast.js', 'native-cues.js', 'native-video.js', 'frame-rate.js', 'video-settings.js', 'player.js', 'sleep-timer.js', 'player-ui.js', 'boot.js'],
    bootGate: true,
    capacitor: true,
    dataHooks: MOBILE_DATA_HOOKS,
    stageTo: path.join(ROOT, 'mobile', 'www'),
  },
];
// iPhone: the phone app with its own front end (scripts/ios-templates.mjs, shell/ios-*). Staged into the
// Xcode project by scripts/stage-ios.mjs, so Android phones keep the shared design.
{
  const phone = TARGETS.find((t) => t.name === 'mobile');
  TARGETS.push({
    ...phone,
    name: 'ios',
    head: phone.head.concat(IOS_STYLES.map((f) => `<link rel="stylesheet" href="./shell/${f}">`), IOS_SCRIPTS.map((f) => `<script src="./shell/${f}"></script>`)),
    shell: phone.shell.concat(IOS_SCRIPTS.filter((f) => !phone.shell.includes(f)), IOS_STYLES),
    transform: applyIosTemplates,
    stageTo: null,
  });
}
// Android TV / Google TV: the landscape desktop design inside the Android app (www/tv, opened by
// MainActivity on TV devices), driven by the remote (shell/tv-shell.js). Staged after the mobile target,
// inside its web root.
{
  const desktop = TARGETS[0];
  const head = desktop.head.slice();
  head.splice(head.indexOf('<script src="./shell/profiles.js"></script>') + 1, 0,
    '<link rel="stylesheet" href="./shell/tv-shell.css">', '<script src="./vendor/capacitor.js"></script>', '<script src="./shell/tv-shell.js"></script>');
  head.splice(head.indexOf('<script src="./shell/player-ui.js"></script>') + 1, 0, '<script src="./shell/native-media.js"></script>');
  head.splice(head.indexOf('<script src="./shell/pair-ui.js"></script>') + 1, 0, '<script src="./shell/remote.js"></script>', '<script src="./shell/remote-ui.js"></script>');
  TARGETS.push({
    ...desktop,
    name: 'tv',
    head,
    // Remote-control wording for the design's mouse hints.
    dataHooks: desktop.dataHooks.concat([
      ['Click a program to select it · double-click to watch', 'Press OK to select a program · press OK twice to watch'],
      // Android TV has no file manager for a playlist file; M3U links (plain or get.php) import as on desktop.
      ['window.__relayPlaylistTypes.rows(true)', 'window.__relayPlaylistTypes.rows(false)'],
    ]),
    shell: desktop.shell.concat(['tv-shell.css', 'tv-shell.js', 'native-media.js', 'remote.js', 'remote-ui.js']),
    capacitor: true,
    stageTo: path.join(ROOT, 'mobile', 'www', 'tv'),
  });
}

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

// Build-time configuration the shell reads at runtime (`window.__relayConfig`). API keys for
// OpenSubtitles, SubSource (subtitles) and TMDB (cast photos) come from RELAY_* environment variables or
// the git-ignored docs/api_keys.env (KEY=value lines), and can also be entered in Player Settings.
// Keys baked into a build can be read by anyone who has that build.
function localKeys() {
  const file = path.join(ROOT, 'docs', 'api_keys.env');
  if (!existsSync(file)) return {};
  const keys = {};
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && !line.trim().startsWith('#')) keys[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return keys;
}
// Published from the gh-pages branch; the policy names the issues page as its contact.
const PRIVACY_URL = 'https://ambicuity.github.io/relay-tv/privacy/';
const APP_STORE_ID = '6853765876'; // Relay TV: Playlist Player
const SUPPORT_URL = 'https://github.com/ambicuity/relay-tv/issues';
function buildConfig(target) {
  const local = localKeys();
  const key = (env, name) => String(process.env[env] || local[name] || '').trim();
  const config = {
    openSubtitlesApiKey: key('RELAY_OPENSUBTITLES_API_KEY', 'OPENSUBTITLES_API_KEY'),
    subsourceApiKey: key('RELAY_SUBSOURCE_API_KEY', 'SUBSOURCE_API_KEY'),
    tmdbApiKey: key('RELAY_TMDB_API_KEY', 'TMDB_API_KEY'),
    // Trakt PKCE app: the client id is public by design (no client secret is issued or used).
    traktClientId: key('RELAY_TRAKT_CLIENT_ID', 'TRAKT_CLIENT_ID'),
    // Public pages the app links to (App Store and Play both require a privacy policy).
    privacyUrl: key('RELAY_PRIVACY_URL', 'PRIVACY_URL') || PRIVACY_URL,
    termsUrl: key('RELAY_TERMS_URL', 'TERMS_URL'),
    supportUrl: key('RELAY_SUPPORT_URL', 'SUPPORT_URL') || SUPPORT_URL,
    appStoreId: key('RELAY_APP_STORE_ID', 'APP_STORE_ID') || APP_STORE_ID, // "Rate the app" opens this page
    version: JSON.parse(readFileSync(path.join(ROOT, target.name === 'desktop' ? 'desktop' : 'mobile', 'package.json'), 'utf8')).version,
    builtAt: new Date().toISOString(),
  };
  return `// Generated by scripts/build-www.mjs; do not edit.\nwindow.__relayConfig = Object.freeze(${JSON.stringify(config)});\n`;
}

function replaceOnce(html, needle, replacement, label) {
  const first = html.indexOf(needle);
  if (first === -1) throw new Error(`${label}: expected to find ${JSON.stringify(needle)}`);
  if (html.indexOf(needle, first + needle.length) !== -1) throw new Error(`${label}: ${JSON.stringify(needle)} occurs more than once`);
  return html.slice(0, first) + replacement + html.slice(first + needle.length);
}

function transformDesign(html, target) {
  const iconRefs = html.split(LUCIDE_CDN).length - 1;
  let out = html.split(LUCIDE_CDN).join(LUCIDE_LOCAL);
  out = replaceOnce(out, DESIGN_VIEWPORT, target.viewport, target.name);
  // The boot gate loads support.js itself once the imported catalog (if any) is in memory.
  out = replaceOnce(out, SUPPORT_TAG, target.head.join('\n') + '\n' + (target.bootGate ? '<script src="./shell/boot.js"></script>' : SUPPORT_TAG), target.name);
  const hooks = target.dataHooks || [];
  for (const [from, to, mode] of hooks) {
    const needle = from.split(LUCIDE_CDN).join(LUCIDE_LOCAL), replacement = to.split(LUCIDE_CDN).join(LUCIDE_LOCAL);
    if (mode === 'all') {
      const count = out.split(needle).length - 1;
      if (count < 2) throw new Error(`${target.name} data hook: ${JSON.stringify(needle)} should occur more than once (found ${count})`);
      out = out.split(needle).join(replacement);
    } else out = replaceOnce(out, needle, replacement, `${target.name} data hook`);
  }
  if (target.transform) out = target.transform(out);
  // Placeholder URLs shown inside the design's Add Playlist form fields are the only externals allowed.
  const PLACEHOLDER_URL = /^https?:\/\/(example\.com\/|provider\.example:8080)/;
  const remainingExternal = [...out.matchAll(/https?:\/\/[^"'\s)<>]+/g)].map((m) => m[0]).filter((u) => !PLACEHOLDER_URL.test(u));
  if (remainingExternal.length) throw new Error(`${target.name}: unexpected external URLs remain: ${[...new Set(remainingExternal)].join(', ')}`);
  return {
    html: out,
    transformations: [
      { kind: 'rewrite-url-prefix', from: LUCIDE_CDN, to: LUCIDE_LOCAL, count: iconRefs },
      { kind: 'replace-viewport-meta', from: DESIGN_VIEWPORT, to: target.viewport, count: target.viewport === DESIGN_VIEWPORT ? 0 : 1 },
      { kind: 'inject-head-before-support-js', lines: target.head, count: 1 },
      { kind: 'boot-gate-loads-support-js', count: target.bootGate ? 1 : 0 },
      { kind: 'data-hooks', count: hooks.length, hooks: hooks.map(([from]) => from) },
    ],
  };
}

async function copyLucide(dest) {
  const src = path.join(NODE_MODULES, 'lucide-static', 'icons');
  const names = (await readdir(src)).filter((f) => f.endsWith('.svg'));
  await mkdir(dest, { recursive: true });
  await Promise.all(names.map((f) => copyFile(path.join(src, f), path.join(dest, f))));
  return names.length;
}

async function stage(from, to) {
  const tmp = to + '.tmp';
  await rm(tmp, { recursive: true, force: true });
  await cp(from, tmp, { recursive: true });
  await rm(to, { recursive: true, force: true });
  await rename(tmp, to);
}

// The iPhone front end uses the thinner strokes of iOS's own symbols.
async function lightenIcons(dir) {
  await Promise.all((await readdir(dir)).filter((f) => f.endsWith('.svg')).map(async (f) => {
    const file = path.join(dir, f);
    await writeFile(file, (await readFile(file, 'utf8')).replace('stroke-width="2"', 'stroke-width="1.7"'));
  }));
}

async function buildTarget(target, supportJs, manifest) {
  const sourcePath = path.join(DESIGN_DIR, target.source);
  const html = await readFile(sourcePath, 'utf8');
  const finalDir = path.join(OUT, target.name);
  const outDir = finalDir + '.tmp';
  await rm(outDir, { recursive: true, force: true });
  await mkdir(path.join(outDir, 'shell'), { recursive: true });
  await mkdir(path.join(outDir, 'vendor'), { recursive: true });

  const { html: outHtml, transformations } = transformDesign(html, target);
  await writeFile(path.join(outDir, 'index.html'), outHtml);
  await writeFile(path.join(outDir, 'support.js'), supportJs);
  for (const [pkg, , file, to] of VENDOR_FILES) await copyFile(path.join(NODE_MODULES, pkg, file), path.join(outDir, to));
  if (target.capacitor) await copyFile(path.join(ROOT, 'mobile', 'node_modules', '@capacitor/core/dist/capacitor.js'), path.join(outDir, 'vendor/capacitor.js'));
  const iconCount = await copyLucide(path.join(outDir, 'vendor', 'lucide', 'icons'));
  for (const f of target.shell) await copyFile(path.join(ROOT, 'shell', f), path.join(outDir, 'shell', f));
  // Provider logos for Settings ▸ VPN (shell/vpn-catalog.js), only for apps that ship the VPN screens.
  if (target.shell.includes('vpn-catalog.js')) await cp(path.join(ROOT, 'shell', 'vpn-logos'), path.join(outDir, 'shell', 'vpn-logos'), { recursive: true });
  // The TV setup page (native RelayPair serves it to phones and computers on the local network).
  // The LGPL asks for its text to travel with the library (scripts/fetch-vlckit.mjs).
  if (target.name === 'ios') { await mkdir(path.join(outDir, 'licenses'), { recursive: true }); await copyFile(path.join(ROOT, 'mobile', 'ios', 'VLC', 'COPYING.txt'), path.join(outDir, 'licenses', 'VLCKit-LGPL-2.1.txt')); }
  if (target.name === 'ios') await lightenIcons(path.join(outDir, 'vendor', 'lucide', 'icons'));
  if (target.name === 'ios') await cp(path.join(ROOT, 'shell', 'ios-icons'), path.join(outDir, 'shell', 'ios-icons'), { recursive: true });
  if (target.name === 'mobile') await copyFile(path.join(ROOT, 'shell', 'pair.html'), path.join(outDir, 'pair.html'));
  await writeFile(path.join(outDir, 'config.js'), buildConfig(target));

  // Everything succeeded: swap the finished tree into place, then stage a copy for the shell.
  await rm(finalDir, { recursive: true, force: true });
  await rename(outDir, finalDir);
  if (target.stageTo) await stage(finalDir, target.stageTo);

  manifest.targets[target.name] = {
    source: { file: target.source, sha256: sha256(html), bytes: Buffer.byteLength(html) },
    output: { file: `www/${target.name}/index.html`, sha256: sha256(outHtml), bytes: Buffer.byteLength(outHtml) },
    stagedTo: path.relative(ROOT, target.stageTo || path.join(ROOT, 'www', target.name)),
    transformations,
    vendored: { lucideIcons: iconCount, scripts: VENDOR_FILES.map(([, , , to]) => to) },
  };
}

async function installedVersion(pkg) {
  return JSON.parse(await readFile(path.join(NODE_MODULES, pkg, 'package.json'), 'utf8')).version;
}

// Fail fast if the vendored packages drift from the versions the design runtime pins,
// or if the __resources map no longer matches the URLs support.js requests.
async function verifyVendoring(supportJs) {
  for (const [pkg, version] of [...VENDOR_FILES.map(([p, v]) => [p, v]), ['lucide-static', LUCIDE_VERSION]]) {
    const installed = await installedVersion(pkg);
    if (installed !== version) throw new Error(`${pkg}@${installed} is installed but the design runtime pins ${version}`);
  }
  if (!supportJs.includes('window.__resources')) throw new Error('support.js does not expose the __resources hook this build relies on');
  const resources = await readFile(path.join(ROOT, 'shell', 'dc-resources.js'), 'utf8');
  for (const url of resources.matchAll(/'(https:\/\/unpkg\.com\/[^']+)'/g)) {
    if (!supportJs.includes(url[1])) throw new Error(`shell/dc-resources.js maps ${url[1]} but support.js never requests it`);
  }
  for (const url of supportJs.matchAll(/"(https:\/\/unpkg\.com\/[^"]+\.js)"/g)) {
    if (!resources.includes(url[1])) throw new Error(`support.js requests ${url[1]} but shell/dc-resources.js does not vendor it`);
  }
  if (!supportJs.includes(LUCIDE_CDN) && !(await readFile(path.join(DESIGN_DIR, TARGETS[0].source), 'utf8')).includes(LUCIDE_CDN)) {
    throw new Error(`designs no longer reference ${LUCIDE_CDN}; update LUCIDE_CDN/LUCIDE_VERSION`);
  }
}

async function main() {
  const supportPath = path.join(DESIGN_DIR, 'support.js');
  const supportJs = await readFile(supportPath, 'utf8');
  await verifyVendoring(supportJs);
  const manifest = {
    builtAt: new Date().toISOString(),
    designDir: DESIGN_DIR,
    support: { file: 'support.js', sha256: sha256(supportJs), bytes: Buffer.byteLength(supportJs), copiedUnchanged: true },
    targets: {},
  };
  for (const target of TARGETS) await buildTarget(target, supportJs, manifest);
  await writeFile(path.join(OUT, 'build-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  for (const [name, t] of Object.entries(manifest.targets)) {
    console.log(`[www] ${name}: ${t.source.file} -> ${t.output.file} (${t.transformations.map((x) => `${x.kind}×${x.count}`).join(', ')}; ${t.vendored.lucideIcons} icons) staged to ${t.stagedTo}`);
  }
}

main().catch((err) => { console.error('[www] build failed:', err.message); process.exit(1); });
