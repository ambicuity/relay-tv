'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.join(__dirname, '../..');

function design(platform, catalog, saved) {
  const window = { innerWidth: 1440, innerHeight: 900 };
  const storage = new Map(saved ? [['relay.library.v1', JSON.stringify(saved)]] : []);
  const context = vm.createContext({ window, console, clearTimeout, clearInterval, setTimeout, setInterval,
    document: { readyState: 'loading', addEventListener() {} },
    localStorage: { getItem: (key) => storage.get(key) || null, setItem: (key, value) => storage.set(key, value), removeItem: (key) => storage.delete(key) },
    DCLogic: class {
      constructor(props) { this.props = props; }
      setState(update, callback) { Object.assign(this.state, typeof update === 'function' ? update(this.state, this.props) : update); callback?.(); }
      forceUpdate() {}
    },
  });
  vm.runInContext(fs.readFileSync(path.join(root, 'shell/library-state.js'), 'utf8'), context);
  if (catalog) {
    vm.runInContext(fs.readFileSync(path.join(root, 'shell/epg.js'), 'utf8'), context);
    vm.runInContext(fs.readFileSync(path.join(root, 'shell/live-data.js'), 'utf8'), context);
    window.__relayLive = window.__relayLiveData.build(catalog);
  }
  vm.runInContext(fs.readFileSync(path.join(root, 'shell/playlist-types.js'), 'utf8'), context);
  vm.runInContext(fs.readFileSync(path.join(root, 'shell/title-details.js'), 'utf8'), context);
  vm.runInContext(fs.readFileSync(path.join(root, 'shell/catalog-ui.js'), 'utf8'), context);
  const html = fs.readFileSync(path.join(root, `www/${platform}/index.html`), 'utf8');
  const script = html.match(/<script\b[^>]*type="text\/x-dc"[^>]*>([\s\S]*?)<\/script>/)[1];
  vm.runInContext(script + '\nwindow.Component = Component;', context);
  return { component: new window.Component({}), live: window.__relayLive, library: window.__relayLibrary, context, window };
}
const empty = () => ({ playlist: { name: 'Test' }, account: {}, counts: { live: 0, movies: 0, series: 0 }, liveCategories: [], liveStreams: [], vodCategories: [], movies: [], series: [] });

for (const platform of ['desktop', 'mobile']) {
  test(`${platform} generated design logic renders navigation and settings`, () => {
    const { component: c } = design(platform);
    assert.ok(c.renderVals());
    if (platform === 'desktop') {
      for (const v of ['home', 'live', 'guide', 'series', 'movies', 'rec', 'downloads']) { c.nav(v); assert.ok(c.renderVals()); }
      for (const tab of ['general', 'appearance', 'playback', 'playlists', 'backup', 'guide', 'network', 'support']) { c.setState({ settings: true, tab }); assert.ok(c.renderVals()); }
    } else {
      for (const tab of ['home', 'live', 'series', 'movies']) { c.setTab(tab); assert.ok(c.renderVals()); }
      c.setState({ settings: true }); assert.ok(c.renderVals());
    }
  });
}

test('empty imported catalog renders Home and Live TV without demo data', () => {
  const { component: c, live } = design('desktop', empty());
  assert.equal(live.channels.length, 0);
  assert.ok(c.renderVals());
  c.nav('live'); assert.ok(c.renderVals());
  assert.equal(live.catChannels(0, [] ).length, 0);
  c.nav('home');
  c.renderVals().playHero();
  assert.equal(c.state.player, null);
  assert.ok(c.state.alert);
});

test('mobile imported playlist survives restart in header and picker', () => {
  const first = design('mobile'); first.window.__relayCanFinishImport = () => true;
  first.component.setState({ add: { step: 3, type: 'xtream', f: { name: 'My Provider' }, prog: 100 } });
  first.component.renderVals().addNext();
  const saved = first.library.adoptFromDesign(first.component, 'My Provider');
  assert.equal(first.component.renderVals().pl.name, 'My Provider');
  const next = design('mobile', null, saved);
  assert.equal(next.library.applySaved(next.component), true);
  const values = next.component.renderVals();
  assert.equal(values.pl.name, 'My Provider');
  assert.equal(next.component.state.pl, 0);
  next.window.__relayCanFinishImport = () => true;
  next.component.setState({ add: { step: 3, type: 'xtream', f: { name: 'Replacement Provider' }, prog: 100 } });
  next.component.renderVals().addNext();
  const replaced = design('mobile', null, next.library.load());
  replaced.library.applySaved(replaced.component);
  assert.equal(replaced.component.renderVals().pl.name, 'Replacement Provider');
});

test('damaged saved library is ignored before it can break a design render', () => {
  for (const saved of [{ playlists: { length: 1 } }, { playlists: [{ name: null }] }, { playlists: [null] }]) {
    for (const platform of ['desktop', 'mobile']) {
      const { library, component } = design(platform, null, saved);
      assert.equal(library.applySaved(component), false);
      assert.ok(component.renderVals());
    }
  }
});

test('desktop library metadata follows the active provider over stale localStorage', () => {
  const { component, library } = design('desktop', empty(), { playlists: [{ name: 'Previous Provider', h: 75 }] });
  assert.equal(library.applySaved(component), true);
  assert.equal(component.renderVals().current.name, 'Test');
  assert.equal(library.load().playlists[0].name, 'Test');
  assert.equal(library.load().playlists[0].meta, '0 channels');
});

test('provider category and movie names cannot collide with object prototypes', () => {
  const catalog = empty();
  catalog.liveCategories = [{ id: '__proto__', name: 'News' }];
  catalog.liveStreams = [{ id: 1, name: 'Channel', cat: '__proto__' }];
  catalog.movies = [{ id: 2, name: '__proto__', cat: '1', ext: 'mp4' }];
  const { live } = design('desktop', catalog);
  assert.equal(live.channels.length, 1);
  assert.equal(live.vodUrl('constructor'), null);
  assert.equal(live.vodUrl('__proto__'), 'app://relay/stream/movie/2.mp4');
});


test('Done cannot complete an unresolved native import between polls', async () => {
  const {component:c,context,window}=design('desktop'); let tick,finish;
  context.setInterval=fn=>{tick=fn;return 1;}; context.clearInterval=()=>{};
  window.__relayDesign={findRoot:()=>c};
  window.relayShell={provider:{connect:()=>new Promise(resolve=>{finish=resolve;})}};
  vm.runInContext(fs.readFileSync(path.join(root,'shell/import-hook.js'),'utf8'),context);
  const count=c.state.playlists.length;
  c.setState({add:{step:3,prog:0,type:'xtream',f:{name:'Actual'}}}); tick();
  c.setState({add:{...c.state.add,prog:100}});c.renderVals().addNext();
  assert.equal(c.state.playlists.length,count);assert.ok(c.state.add);
  finish({line:'1 channel'});await new Promise(resolve => setImmediate(resolve));tick();
  c.renderVals().addNext();assert.equal(c.state.playlists.length,count+1);
});

test('full catalog browse and search use bounded pages and exact movie IDs', () => {
  const catalog=empty();
  catalog.movies=Array.from({length:135},(_,n)=>({id:n+1,name:'Film ['+n+']',cat:'1',ext:'mp4'}));
  catalog.series=[{id:900,name:'Film',cat:'2',genre:'Drama'}];
  catalog.liveCategories=[{id:'1',name:'News'}];
  catalog.liveStreams=Array.from({length:150},(_,n)=>({id:n+1,name:'Channel '+n,cat:'1'}));
  const {component:c,live}=design('desktop',catalog);c.nav('movies');let v=c.renderVals();
  assert.equal(v.browseCount,'135 titles');assert.equal(v.browseItems.length,60);
  v.libraryBrowseNext();v=c.renderVals();assert.equal(v.browseItems[0].sid,61);
  v.browseItems[0].open();c.renderVals().playDetail();assert.equal(live.vodUrl(c.state.player),'app://relay/stream/movie/61.mp4');
  assert.equal(live.vodUrl('Film'),null);c.nav('series');assert.equal(c.renderVals().browseItems.length,1);
  c.setState({q:'Channel 149',scope:'All'});v=c.renderVals();assert.equal(v.resultCount,'1 results');
  v.searchGroups[0].rows[0].open();assert.equal(live.streamUrl(c.state.player.ch),'app://relay/stream/live/150');
  c.setState({q:'Film',scope:'Movies'});v=c.renderVals();assert.equal(v.resultCount,'135 results');assert.equal(v.searchGroups[0].rows.length,20);
  v.librarySearchNext();c.renderVals().searchGroups[0].rows[0].open();c.renderVals().playDetail();assert.equal(live.vodUrl(c.state.player),'app://relay/stream/movie/21.mp4');
});


test('complete cached catalogs retain the established adult-category display filter', () => {
  const catalog=empty();
  catalog.vodCategories=[{id:'adult',name:'18+ Movies'},{id:'safe',name:'Family'}];
  catalog.seriesCategories=[{id:'adult',name:'XXX Series'}];
  catalog.movies=[{id:1,name:'Hidden',cat:'adult'},{id:2,name:'Visible',cat:'safe'}];
  catalog.series=[{id:3,name:'Hidden Series',cat:'adult'}];
  const {component:c,live}=design('desktop',catalog);
  assert.equal(live.movies.length,1);assert.equal(live.series.length,0);
  c.setState({q:'Hidden',scope:'All'});assert.equal(c.renderVals().resultCount,'0 results');
});

test('mobile real catalogs replace demo categories, search and detail with exact movie IDs', () => {
  const catalog=empty();
  catalog.movies=Array.from({length:135},(_,n)=>({id:n+1,name:'Film ['+n+']',cat:'1',ext:'mp4'}));
  catalog.vodCategories=[{id:'1',name:'Actual Movies'}];
  catalog.liveCategories=[{id:'1',name:'Actual Live'}];
  catalog.liveStreams=Array.from({length:80},(_,n)=>({id:n+1,name:'Actual Channel '+n,cat:'1'}));
  const {component:c,live}=design('mobile',catalog);
  c.setTab('movies');let v=c.renderVals();
  assert.equal(v.cats[0].label,'All');assert.equal(v.cats[1].label,'Actual Movies');
  v.cats[1].open();v=c.renderVals();assert.equal(v.catCount,'135 titles');assert.equal(v.catRows.length,60);
  v.libraryBrowseNext();v=c.renderVals();v.catRows[0].open();c.renderVals().playDetail();
  assert.equal(live.vodUrl(c.state.player),'app://relay/stream/movie/61.mp4');
  c.setState({q:'Actual Channel 79',scope:'Channels'});v=c.renderVals();assert.equal(v.results.length,1);
  v.results[0].rows[0].open();assert.equal(live.streamUrl(c.state.player.ch),'app://relay/stream/live/80');
  assert.equal(v.cont.length,0);assert.equal(v.libCont.length,0);
});

for (const platform of ['desktop','mobile']) {
  test(`${platform} loads real series seasons and plays episode IDs, with retry and stale response isolation`, async () => {
    const catalog=empty();catalog.series=[{id:77,name:'Real Series',cat:'1',genre:'Drama'},{id:88,name:'Next Series',cat:'1',genre:'Drama'}];
    const {component:c,window}=design(platform,catalog);
    const pending=[];window.relayShell={series:{get:id=>new Promise((resolve,reject)=>pending.push({id,resolve,reject}))}};
    const open=(id)=>platform==='mobile'?c.openTitle(id===77?'Real Series':'Next Series','SERIES',0,window.__relayLive.series.find(s=>s.sid===id)):c.openTitle(id===77?'Real Series':'Next Series','series',window.__relayLive.series.find(s=>s.sid===id));
    open(77);await new Promise(resolve=>setImmediate(resolve));assert.equal(c.renderVals().episodes.length,0);assert.match(c.renderVals().seriesStatus,/Loading/);
    const data={id:77,info:{},seasons:[{number:3,name:'Season 3',episodes:[{id:901,season:3,number:7,title:'Real Episode',ext:'mp4',duration:'44:00',plot:'Actual plot'}]}]};
    pending[0].resolve(data);await new Promise(resolve=>setImmediate(resolve));
    let v=c.renderVals();assert.equal(v.episodes[0].title,'Real Episode');v.episodes[0].open();
    assert.equal(window.__relayLive.vodUrl(c.state.player),'app://relay/stream/series/901.mp4');
    open(88);await new Promise(resolve=>setImmediate(resolve));pending[1].reject(new Error('Unavailable'));await new Promise(resolve=>setImmediate(resolve));
    v=c.renderVals();assert.match(v.seriesStatus,/Unavailable/);assert.equal(v.episodes.length,0);v.seriesRetry();await new Promise(resolve=>setImmediate(resolve));
    open(77);pending[2].resolve({id:88,info:{},seasons:[]});await new Promise(resolve=>setImmediate(resolve));
    assert.equal(c.renderVals().episodes[0].title,'Real Episode');
  });
}

for (const platform of ['desktop','mobile']) {
  test(`${platform} import failure never adds a playlist and success requires its real response`, async () => {
    const {component:c,context,window}=design(platform);let tick,finish,fail;
    context.setInterval=fn=>{tick=fn;return 1;};context.clearInterval=()=>{};
    window.__relayDesign={findRoot:()=>c};
    window.relayShell={provider:{connect:()=>new Promise((resolve,reject)=>{finish=resolve;fail=reject;})}};
    vm.runInContext(fs.readFileSync(path.join(root,'shell/import-hook.js'),'utf8'),context);
    c.setState({add:{step:3,prog:100,type:'xtream',f:{name:'Rejected'}}});
    c.renderVals().addNext();assert.ok(c.state.add);tick();
    fail(new Error('Invalid username or password.'));await new Promise(resolve=>setImmediate(resolve));tick();
    assert.equal(c.state.add,null);assert.match(c.state.alert.msg,/Invalid username/);
    c.setState({alert:null,add:{step:3,prog:0,type:'xtream',f:{name:'Verified'}}});tick();
    c.setState({add:{...c.state.add,prog:100}});c.renderVals().addNext();assert.ok(c.state.add);
    finish({line:'4 channels',playlist:{name:'Verified'},counts:{live:4}});await new Promise(resolve=>setImmediate(resolve));tick();
    c.renderVals().addNext();assert.equal(c.state.add,null);
    if(platform==='mobile')assert.equal(c.renderVals().pl.name,'Verified');else assert.equal(c.renderVals().current.name,'Verified');
  });
}

for (const platform of ['desktop', 'mobile']) {
  test(`${platform} Settings ▸ Playlists ▸ Refresh now re-imports the connected playlist and reloads`, async () => {
    const catalog = { ...empty(), importedAt: new Date(Date.now() - 3 * 3600e3).toISOString() };
    const { component: c, context, window } = design(platform, catalog);
    const calls = []; let reloads = 0;
    window.relayShell = { provider: { refresh: async () => { calls.push('refresh'); return { line: '1 channel' }; } } };
    context.location = { reload: () => { reloads++; } };
    if (platform === 'desktop') c.setState({ settings: true, tab: 'playlists' }); else c.setState({ settings: true, sub: 'Playlist', plEdit: 0 });
    const rows = JSON.stringify(c.renderVals(), (k, v) => typeof v === 'function' ? '[fn]' : v);
    assert.match(rows, /Refresh now/);
    assert.doesNotMatch(rows, /2 hours ago/, 'the hint must reflect the real import time');
    assert.match(rows, /3 hours ago/);
    const find = (o) => { if (!o || typeof o !== 'object') return null; if (o.label === 'Refresh now') return o; for (const v of Object.values(o)) { const r = find(v); if (r) return r; } return null; };
    const row = find(c.renderVals());
    assert.ok(row && typeof row.click === 'function', 'Refresh now must be clickable');
    await row.click();
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(calls, ['refresh']);
    assert.equal(reloads, 1);
  });
}

test('desktop cards carry real artwork and the guide follows the wall clock when a playlist is connected', () => {
  const catalog = { ...empty(), counts: { live: 1, movies: 1, series: 1 }, liveCategories: [{ id: '1', name: 'News' }], liveStreams: [{ id: 5, name: 'News One', cat: '1', icon: '', epg: 'news.one' }], vodCategories: [{ id: '2', name: 'Films' }], movies: [{ id: 7, name: 'Film', cat: '2', icon: 'https://img.example/p(1).jpg', ext: 'mkv' }], seriesCategories: [{ id: '3', name: 'Shows' }], series: [{ id: 8, name: 'Show', cat: '3', icon: 'https://img.example/s.jpg', genre: 'Drama', plot: '' }] };
  const { component: c, live } = design('desktop', catalog);
  // A bare url(): the desktop template hook adds cover sizing next to background-image.
  assert.match(live.series[0].art, /^url\("https:\/\/img\.example\/s\.jpg"\)$/);
  assert.match(live.movies[0].art, /p%281%29\.jpg/, 'parentheses are escaped so the CSS url() stays intact');
  assert.equal(live.series[0].slotOp, 0);
  const vals = c.renderVals();
  c.nav('movies');
  const browse = c.renderVals();
  assert.ok(browse.browseItems.some((m) => /img\.example/.test(m.art)), 'browse posters expose their artwork');
  const start = Math.floor((new Date().getHours() * 60 + new Date().getMinutes() - 30) / 30) * 30;
  const fmt = (m) => (Math.floor(m / 60) === 0 ? 12 : Math.floor(m / 60)) + ':' + String(m % 60).padStart(2, '0');
  assert.equal(vals.guideTimes[0], fmt(Math.max(0, start)), 'guide axis starts near the current time');
  assert.notDeepEqual(vals.guideTimes, ['3:00', '3:30', '4:00', '4:30', '5:00', '5:30']);
});

test('mobile posters use real artwork when a title has a cover', () => {
  const catalog = { ...empty(), counts: { live: 0, movies: 1, series: 0 }, vodCategories: [{ id: '2', name: 'Films' }], movies: [{ id: 7, name: 'Film', cat: '2', icon: 'https://img.example/p.jpg', ext: 'mkv' }] };
  const { component: c } = design('mobile', catalog);
  const vals = c.renderVals();
  c.setState({ tab: 'movies' });
  assert.match(c.renderVals().libRows[0].items[0].bg, /^url\("https:\/\/img\.example\/p\.jpg"\) center\/cover no-repeat, repeating-linear-gradient/);
  // Trending rows are wide cards: the artwork fills them and the placeholder label is hidden.
  const row = vals.ranked.find((r) => /movies/i.test(r.label));
  assert.match(row.items[0].bg, /^url\("https:\/\/img\.example\/p\.jpg"\) [^,]*\/(cover|contain) no-repeat/);
  assert.equal(row.items[0].slotOp, 0);
});

test('desktop Movies and Series open as a category grid like Live TV, with real counts, then a category lists its titles', () => {
  const catalog = { ...empty(), counts: { live: 3, movies: 3, series: 1 }, liveCategories: [{ id: '1', name: 'News' }, { id: '2', name: 'Sport' }], liveStreams: [{ id: 5, name: 'A', cat: '1' }, { id: 6, name: 'B', cat: '1' }, { id: 7, name: 'C', cat: '2' }], vodCategories: [{ id: '10', name: '[EN] ACTION' }, { id: '11', name: '[EN] DRAMA' }, { id: '12', name: 'XXX ADULT' }], movies: [{ id: 1, name: 'Boom', cat: '10' }, { id: 2, name: 'Tears', cat: '11' }, { id: 3, name: 'Nope', cat: '12' }], seriesCategories: [{ id: '20', name: 'Shows' }], series: [{ id: 8, name: 'Show', cat: '20', genre: 'Drama' }] };
  const { component: c, live } = design('desktop', catalog);
  assert.equal(live.catCount(0), '2 channels'); assert.equal(live.catCount(1), '1 channel');
  c.nav('live');
  const liveVals = c.renderVals();
  assert.equal(JSON.stringify(liveVals.liveCats.map((x) => x.count)), JSON.stringify(['2 channels', '1 channel']), 'Live TV cards show real channel counts');
  c.nav('movies');
  let vals = c.renderVals();
  assert.equal(vals.isLiveCats, true, 'Movies opens as a category grid');
  assert.equal(vals.isBrowse, false);
  assert.equal(JSON.stringify(vals.liveCats.map((x) => [x.label, x.count])), JSON.stringify([['All movies', '2 titles'], ['[EN] ACTION', '1 title'], ['[EN] DRAMA', '1 title']]), 'adult categories stay hidden');
  assert.match(vals.liveCatCount, /^2 categories$/);
  vals.liveCats[1].open();
  vals = c.renderVals();
  assert.equal(vals.isBrowse, true); assert.equal(vals.isLiveCats, false);
  assert.equal(JSON.stringify(vals.browseItems.map((m) => m.title)), '["Boom"]');
  assert.equal(JSON.stringify(vals.browseCats.map((o) => o.label)), JSON.stringify(['Categories', '[EN] ACTION']));
  vals.browseCats[0].select();
  vals = c.renderVals();
  assert.equal(vals.isLiveCats, true, 'the first chip returns to the grid');
  c.nav('series');
  vals = c.renderVals();
  assert.equal(vals.isLiveCats, true, 'switching sections starts at the grid again');
  assert.equal(JSON.stringify(vals.liveCats.map((x) => x.label)), JSON.stringify(['All series', 'Shows']));
});

test('desktop Settings ▸ General shows real storage sizes and clears through the shell', async () => {
  const { component: c, window, context } = design('desktop', empty());
  const calls = [];
  window.__relayStorage = { sizes: { cache: '12 MB', guide: '3 KB', metadata: '58 MB' }, clear: (comp, kind) => { calls.push(kind); } };
  c.setState({ settings: true, tab: 'general' });
  const rows = JSON.stringify(c.renderVals(), (k, v) => typeof v === 'function' ? '[fn]' : v);
  assert.match(rows, /Temporary files/); assert.match(rows, /12 MB/); assert.match(rows, /3 KB/); assert.match(rows, /58 MB/);
  assert.doesNotMatch(rows, /182 MB|1\.2 GB/);
  const find = (o, label) => { if (!o || typeof o !== 'object') return null; if (o.label === label) return o; for (const v of Object.values(o)) { const r = find(v, label); if (r) return r; } return null; };
  find(c.renderVals(), 'Temporary files').click(); find(c.renderVals(), 'TV Guide data').click(); find(c.renderVals(), 'Metadata (TMDB)').click();
  assert.equal(JSON.stringify(calls), JSON.stringify(['cache', 'guide', 'metadata']));
});
