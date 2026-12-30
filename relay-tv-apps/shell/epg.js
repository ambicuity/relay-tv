// Guide data for the real catalog: fetches each channel's short EPG once (through the shell's
// provider), maps it onto the design's minutes-of-day clock and updates the channel objects the
// design renders. Pure mapping helpers are exposed for tests.
(function () {
  var TAG = '[relay-epg]';
  var DAY_MIN = 24 * 60;
  var BATCH = 8; // small batches so rows fill in progressively
  var REFRESH_MS = 60 * 1000;
  var NO_DATA = 'No guide data';
  function fmt(m) { var hh = Math.floor(m / 60), mm = m % 60; return (hh === 0 ? 12 : hh) + ':' + String(mm).padStart(2, '0'); }
  function localMidnight(sec) { var d = new Date(sec * 1000); d.setHours(0, 0, 0, 0); return d.getTime() / 1000; }
  function nowMinutes(ms) { var d = new Date(ms === undefined ? Date.now() : ms); return d.getHours() * 60 + d.getMinutes(); }
  // Programmes become {title, st, en} in minutes since local midnight, clipped to today.
  function slotsFor(listings, nowSec) {
    var day = localMidnight(nowSec);
    var ps = [];
    (listings || []).forEach(function (p) {
      var st = Math.round((p.start - day) / 60), en = Math.round((p.end - day) / 60);
      if (en <= 0 || st >= DAY_MIN) return;
      ps.push({ title: p.title, desc: p.desc || '', st: Math.max(0, st), en: Math.min(DAY_MIN, en) });
    });
    var nowMin = Math.round((nowSec - day) / 60);
    if (!ps.length) return { ps: [{ title: NO_DATA, st: 0, en: DAY_MIN }], now: 'Live', next: NO_DATA, nextTime: '', pct: '0%', hasGuide: false };
    ps = withFillers(ps);
    var ci = -1;
    for (var i = 0; i < ps.length; i++) if (!ps[i].filler && ps[i].st <= nowMin && ps[i].en > nowMin) { ci = i; break; }
    var real = ps.filter(function (p) { return !p.filler; });
    var cur = ps[ci] || null, nx = cur ? real[real.indexOf(cur) + 1] : real.find(function (p) { return p.st > nowMin; });
    var pct = cur ? Math.round((nowMin - cur.st) / (cur.en - cur.st) * 100) : 0;
    return { ps: ps, now: cur ? cur.title : 'Live', next: nx ? nx.title : NO_DATA, nextTime: nx ? fmt(nx.st) : '', pct: Math.max(0, Math.min(100, pct)) + '%', hasGuide: true };
  }
  var RETRY_MS = 20 * 1000; // a failed lookup (provider throttling) is retried after this pause
  // Short EPG covers a few programmes; the design draws a row from its blocks, so gaps get placeholder blocks.
  function withFillers(ps) {
    var out = [], cursor = 0;
    ps.sort(function (a, b) { return a.st - b.st; }).forEach(function (p) {
      if (p.st > cursor) out.push({ title: NO_DATA, st: cursor, en: p.st, filler: true });
      out.push(p); cursor = Math.max(cursor, p.en);
    });
    if (cursor < DAY_MIN) out.push({ title: NO_DATA, st: cursor, en: DAY_MIN, filler: true });
    return out;
  }
  var listings = Object.create(null); // stream id -> listings ([] = no guide, final)
  var requested = Object.create(null); // stream id -> true while pending, or the time a failed lookup may be retried
  var tracked = Object.create(null); // stream id -> channel objects to keep updated
  // A channel without its own guide id may borrow a sibling's (live-data.js `epgSid`).
  function guideId(channel) { return channel.epgSid || channel.sid; }
  // Custom XMLTV sources (shell/xmltv-sources.js): provider stream id -> listings. They fill channels the
  // provider has no guide for; the provider's own guide wins where it has one.
  var external = Object.create(null);
  function apply(channel) {
    var data = listings[guideId(channel)];
    if ((!data || !data.length) && external[channel.sid]) data = external[channel.sid];
    if (!data) return;
    var slots = slotsFor(data, Date.now() / 1000);
    channel.ps = slots.ps; channel.now = slots.now; channel.next = slots.next; channel.nextTime = slots.nextTime; channel.pct = slots.pct; channel.hasGuide = slots.hasGuide;
  }
  function rerender() {
    var root = window.__relayDesign && window.__relayDesign.findRoot(function (l) { return !!(l.state && (l.state.win || typeof l.state.tab === 'string')); });
    if (!root) return;
    if (typeof root.setState === 'function') root.setState({}); // the design's components re-render through setState
    else if (typeof root.forceUpdate === 'function') root.forceUpdate();
  }
  function ensure(channels) {
    var shell = window.relayShell;
    if (!shell || !shell.epg || !Array.isArray(channels)) return Promise.resolve();
    var ids = [];
    channels.forEach(function (c) {
      var id = c && guideId(c);
      if (!id) return;
      var list = tracked[id] = tracked[id] || [];
      if (list.indexOf(c) < 0) list.push(c); // lists call ensure on every render
      if (listings[id] || external[c.sid]) apply(c);
      // Only channels with a guide id (own or borrowed) are asked for: the provider has nothing for the rest.
      if (!listings[id] && (c.epg || c.epgSid) && (!requested[id] || (requested[id] !== true && requested[id] <= Date.now()))) { requested[id] = true; ids.push(id); }
    });
    if (!ids.length) return Promise.resolve();
    var batches = [];
    for (var i = 0; i < ids.length; i += BATCH) batches.push(ids.slice(i, i + BATCH));
    function request(batch) {
      return Promise.resolve(shell.epg.get(batch)).then(function (result) {
        batch.forEach(function (id) {
          var data = result ? result[id] : null;
          if (!Array.isArray(data)) { requested[id] = Date.now() + RETRY_MS; return; } // unknown: retry later
          listings[id] = data; (tracked[id] || []).forEach(apply);
        });
        rerender();
      }).catch(function (err) { batch.forEach(function (id) { requested[id] = Date.now() + RETRY_MS; }); console.warn(TAG + ' guide data unavailable', err && err.message); });
    }
    return batches.reduce(function (chain, batch) { return chain.then(function () { return request(batch); }); }, Promise.resolve());
  }
  function refresh() {
    var changed = false;
    Object.keys(tracked).forEach(function (id) { if (listings[id]) { tracked[id].forEach(apply); changed = true; } });
    if (changed) rerender();
  }
  /**
   * Programmes whose titles match free text, across provider and XMLTV listings:
   * [{ sid, title, desc, start, end }], soonest first, capped. Powers guide rows
   * in search (shell/live-data.js). Fillers never match: only real listings.
   */
  function find(text, limit) {
    var q = String(text || '').trim().toLowerCase();
    if (!q) return [];
    var max = Math.max(1, Math.min(50, Number(limit) || 10));
    var out = [], seen = Object.create(null);
    function scan(byId) {
      Object.keys(byId || {}).forEach(function (sid) {
        (Array.isArray(byId[sid]) ? byId[sid] : []).forEach(function (p) {
          if (!p || String(p.title || '').toLowerCase().indexOf(q) < 0) return;
          var key = sid + '@' + p.start;
          if (seen[key]) return;
          seen[key] = true;
          out.push({ sid: /^\d+$/.test(sid) ? Number(sid) : sid, title: p.title, desc: p.desc || '', start: p.start, end: p.end });
        });
      });
    }
    scan(listings); scan(external);
    out.sort(function (a, b) { return a.start - b.start; });
    return out.slice(0, max);
  }
  /** Adds listings from a custom XMLTV source ({ providerStreamId: [{ title, desc, start, end }] }). */
  function addExternal(bySid) {
    Object.keys(bySid || {}).forEach(function (sid) { if (Array.isArray(bySid[sid]) && bySid[sid].length) external[sid] = bySid[sid]; });
    Object.keys(tracked).forEach(function (id) { tracked[id].forEach(apply); });
    rerender();
  }
  /** Drops the provider listings kept in memory; what is on screen is asked for again. */
  function forget() { listings = Object.create(null); requested = Object.create(null); rerender(); }
  function clearExternal() { external = Object.create(null); }
  window.__relayEpg = Object.freeze({ ensure: ensure, addExternal: addExternal, clearExternal: clearExternal, slotsFor: slotsFor, nowMinutes: nowMinutes, fmt: fmt, refresh: refresh, forget: forget, find: find });
  if (typeof setInterval === 'function' && window.relayShell) setInterval(refresh, REFRESH_MS);
})();
