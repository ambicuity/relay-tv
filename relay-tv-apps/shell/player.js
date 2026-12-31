// Real playback for the designs' Player screens: mounts a <video> fed by mpegts.js (MPEG-TS over
// HTTP through the app's same-origin stream proxy), native HLS or a direct/remuxed file whenever
// the design's `player` state names a live channel, a movie or an episode, and follows the design's
// pause/close/seek/mute state. Exposes `window.__relayPlayer` (rate, aspect, brightness, volume,
// lock, tracks, subtitles, media info, events) for the shared overlay in shell/player-ui.js.
(function () {
  var TAG = '[relay-player]';
  var POLL_MS = 200;
  var SEEK_EPSILON = 0.00005; // scrubber moves are far larger than one tick of playback on any title
  var PROGRESS_EPSILON = 0.00002;
  var DEFAULT_SKIP_SECONDS = 10;
  var BITRATE_WINDOW_MS = 4000;
  var video = null, engine = null, currentKey = null, root = null, lastPct = 0, isMobileRoot = false;
  // While the user drags the seek bar only the bar moves; the stream seeks once, on release.
  var scrubbing = false, buffering = false;
  function setBuffering(on) { if (buffering === on) return; buffering = on; emit('buffering', on); }
  // Media info (real tracks, duration) per VOD source key; the chosen audio track and the start offset
  // of a remuxed stream (remuxed fragments report no duration, so the real position is offset + played).
  var mediaInfo = Object.create(null), mediaPending = Object.create(null), mediaFailedAt = Object.create(null), audioChoice = Object.create(null), offset = 0, startedAt = 0;
  var PROBE_RETRY_MS = 30 * 1000; // a refused/failed probe is retried only after a pause, never per tick
  var subtitleChoice = Object.create(null); // title key -> subtitle track index, -1 for off, or { external: id }
  var externalSubs = Object.create(null); // title key -> [{ id, label, lang, url }] downloaded this session
  var trackEl = null, trackLabel = '', ownLabels = Object.create(null); // labels of <track>s this player attached
  var transport = null, transportButtons = []; // the design computes transport buttons but never draws them
  var currentEngine = 'direct', currentRemux = false, locked = false, lastControlsOpacity = 1;
  var listeners = Object.create(null);
  var bytesSamples = []; // [time, decoded bytes] for the bitrate estimate
  var LANG_CODES = { eng: 'ENG', en: 'ENG', fra: 'FRA', fre: 'FRA', fr: 'FRA', spa: 'SPA', es: 'SPA', deu: 'DEU', ger: 'DEU', ita: 'ITA', por: 'POR', ara: 'ARA', tur: 'TUR', rus: 'RUS', hin: 'HIN' };
  var warn = function (m) { console.warn(TAG + ' ' + m); };
  // User-facing text goes through shell/i18n.js (English defaults when it is not loaded).
  function fill(text, vars) { return String(text).replace(/\{(\w+)\}/g, function (m, k) { return vars && vars[k] != null ? String(vars[k]) : m; }); }
  function tr(key, fallback, vars) { var I = window.__relayI18n; return I && typeof I.t === 'function' ? I.t(key, vars, fallback) : fill(fallback, vars); }

  // ---- preferences, events ----------------------------------------------------------------------
  var fallbackPrefs = { aspect: 'fit', brightness: 1, volume: 1, speed: 1, subtitleSize: 22, subtitleLang: 'auto', deinterlace: 'auto', osKey: '', ssKey: '', tmdbKey: '', osUser: '', osToken: '', osLang: 'en' };
  function prefs() { var p = window.__relayPlayerPrefs; return p ? p.get() : fallbackPrefs; }
  function setPrefs(patch) { var p = window.__relayPlayerPrefs; if (p) return p.set(patch); fallbackPrefs = Object.assign({}, fallbackPrefs, patch); return fallbackPrefs; }
  function on(event, fn) { (listeners[event] = listeners[event] || []).push(fn); return function () { listeners[event] = (listeners[event] || []).filter(function (x) { return x !== fn; }); }; }
  function emit(event, payload) { (listeners[event] || []).slice().forEach(function (fn) { try { fn(payload); } catch (e) { warn('listener failed: ' + (e && e.message)); } }); }

  function trackCode(track, index) { return track.lang && LANG_CODES[track.lang] ? LANG_CODES[track.lang] : track.lang && track.lang !== 'und' ? track.lang.slice(0, 3).toUpperCase() : index === 0 ? 'ORIG' : 'A' + (index + 1); }
  function infoFor(p) {
    var key = sourceKey(p); if (!key || p.live) return null;
    if (mediaInfo[key]) return mediaInfo[key];
    var shell = window.relayShell;
    var failedAt = mediaFailedAt[key];
    if (failedAt && Date.now() - failedAt < PROBE_RETRY_MS) return null;
    if (!mediaPending[key] && shell && shell.media && typeof shell.media.info === 'function') {
      mediaPending[key] = Promise.resolve(shell.media.info(p.kind === 'episode' ? 'series' : 'movie', p.sid, p.ext)).then(function (info) { mediaInfo[key] = info; delete mediaFailedAt[key]; rerender(); emit('tracks'); }).catch(function (err) { mediaFailedAt[key] = Date.now(); warn('media info unavailable ' + (err && err.message || '')); }).then(function () { delete mediaPending[key]; });
    }
    return null;
  }
  function rerender() { var c = design(); if (c && typeof c.setState === 'function') c.setState({}); }
  function clock(seconds) { var s = Math.max(0, Math.round(seconds)), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), sec = s % 60; return (h ? h + ':' + String(m).padStart(2, '0') : String(m)) + ':' + String(sec).padStart(2, '0'); }
  function wallClock() { var d = new Date(); return d.getHours() + ':' + String(d.getMinutes()).padStart(2, '0'); }
  // How far the stream is loaded: the end of the buffered range that contains the playhead.
  function bufferedFraction(total) {
    if (!video || !total || !video.buffered) return 0;
    var t = video.currentTime || 0, b = video.buffered, end = 0;
    for (var i = 0; i < b.length; i++) if (b.start(i) <= t + 0.5 && b.end(i) >= t) end = Math.max(end, b.end(i));
    return Math.max(0, Math.min(1, (offset + end) / total));
  }
  function qualityTag(v) { if (!v || !v.height) return ''; return v.height >= 2000 || v.width >= 3800 ? '4K' : v.height >= 1000 ? '1080p' : v.height >= 700 ? '720p' : 'SD'; }
  // HDR format of the probed media (desktop engine); the title name is only a hint (Info panel).
  function hdrOf(mi) {
    var H = window.RelayHdr, v = mi && mi.video;
    if (!mi) return '';
    if (H && typeof H.fromProbe === 'function') return H.fromProbe(mi);
    return String(mi.hdr || (v && v.hdr) || '');
  }
  function titleHdr(p) { var H = window.RelayHdr; return p && !p.live && H && typeof H.fromTitle === 'function' ? H.fromTitle(p.title) : ''; }
  function displayHdr() { var H = window.RelayHdr; return !!(H && typeof H.displaySupportsHdr === 'function' && H.displaySupportsHdr()); }
  function qualityTags(mi) { return [qualityTag(mi && mi.video), hdrOf(mi)].filter(Boolean).join(' · '); }
  function audioTag(track) { if (!track) return ''; return track.channels >= 6 ? '5.1' : track.channels === 2 ? 'Stereo' : track.channels === 1 ? 'Mono' : ''; }
  function subtitleUrl(p, index) { var kind = p.kind === 'episode' ? 'series' : 'movie'; return 'app://relay/subs/' + kind + '/' + p.sid + '.' + (p.ext || 'mp4') + '?track=' + index; }

  // ---- subtitles (embedded tracks via the shell, downloaded tracks as blob URLs) ------------------
  function clearTextTracks() {
    if (trackEl) { try { trackEl.remove(); } catch (e) {} trackEl = null; trackLabel = ''; }
    if (video && video.textTracks) for (var i = 0; i < video.textTracks.length; i++) video.textTracks[i].mode = 'disabled';
  }
  function showSubtitle(p, selection) {
    if (!video) return;
    clearTextTracks();
    if (selection === undefined || selection === null || selection === -1) return;
    var src = null, label = 'Subtitles';
    if (typeof selection === 'object' && selection.external) {
      var ext = (externalSubs[sourceKey(p)] || []).find(function (s) { return s.id === selection.external; });
      if (!ext) return;
      src = ext.url; label = ext.label;
    } else if (typeof selection === 'number' && selection >= 0) {
      if (selection < 1000) src = subtitleUrl(p, selection);
      else { // 1000+: a text track the element itself exposes (HLS/MP4 captions on mobile)
        var native = video.textTracks && video.textTracks[selection - 1000];
        if (native) native.mode = 'showing';
        return;
      }
    }
    if (!src) return;
    trackEl = document.createElement('track'); trackLabel = label; ownLabels[label] = true;
    trackEl.setAttribute('kind', 'subtitles'); trackEl.setAttribute('label', label); trackEl.setAttribute('src', src); trackEl.setAttribute('default', '');
    // Remux playback starts a fresh video timeline at the requested seek offset.
    // Embedded and downloaded captions both retain the original title timeline.
    var mountedTrack = trackEl, subtitleOffset = currentRemux ? Math.round(offset) : 0;
    mountedTrack.addEventListener('load', function () {
      if (trackEl !== mountedTrack || !subtitleOffset) return;
      var textTrack = mountedTrack.track, cues = textTrack && textTrack.cues;
      if (!cues) return;
      Array.prototype.slice.call(cues).forEach(function (cue) {
        if (cue.endTime <= subtitleOffset) textTrack.removeCue(cue);
        else { cue.startTime = Math.max(0, cue.startTime - subtitleOffset); cue.endTime -= subtitleOffset; }
      });
    });
    video.appendChild(trackEl);
    var tracks = video.textTracks; if (tracks && tracks.length) tracks[tracks.length - 1].mode = 'showing';
  }
  function nativeTextTracks() {
    var out = [];
    if (!video || !video.textTracks) return out;
    for (var i = 0; i < video.textTracks.length; i++) {
      var t = video.textTracks[i];
      if (t && (t.kind === 'subtitles' || t.kind === 'captions') && !ownLabels[t.label]) out.push({ index: 1000 + i, label: t.label || t.language || tr('pl.subN', 'Subtitles {n}', { n: i + 1 }), lang: t.language || '' });
    }
    return out;
  }
  function selectSubtitle(selection) {
    var c = design(); if (!c || !c.state.player) return;
    var p = c.state.player, key = sourceKey(p); if (!key) return;
    subtitleChoice[key] = selection;
    showSubtitle(p, selection);
    c.setState({ subs: selection !== -1 && selection !== null && selection !== undefined });
    emit('tracks');
  }
  function currentSubtitle() { var c = design(); var p = c && c.state.player; var key = p && sourceKey(p); return key && subtitleChoice[key] !== undefined ? subtitleChoice[key] : -1; }
  function sameSelection(a, b) { return typeof a === 'object' && a && typeof b === 'object' && b ? a.external === b.external : a === b; }
  function addSubtitle(entry) {
    var c = design(); if (!c || !c.state.player) throw new Error(tr('p.info.nothing', 'Nothing is playing.'));
    var key = sourceKey(c.state.player); if (!key) throw new Error(tr('pl.err.liveNoSubs', 'Live channels take no subtitle files.'));
    var id = 'ext-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    var url = URL.createObjectURL(new Blob([entry.vtt], { type: 'text/vtt' }));
    var list = (externalSubs[key] || []).concat([{ id: id, label: entry.label || tr('p.subs.downloaded', 'Downloaded'), lang: entry.lang || '', url: url }]);
    externalSubs[key] = list;
    selectSubtitle({ external: id });
    return id;
  }
  function tracks() {
    var c = design(); var p = c && c.state.player;
    if (!p) return { audio: [], subtitles: [], live: false };
    var key = sourceKey(p), info = key ? mediaInfo[key] : null, chosenSub = currentSubtitle();
    var subtitles = [{ id: 'off', label: tr('p.opt.off', 'Off'), current: chosenSub === -1, select: function () { selectSubtitle(-1); } }];
    ((info && info.subtitles) || []).forEach(function (t) { subtitles.push({ id: 'embedded-' + t.index, label: t.label, lang: t.lang, current: chosenSub === t.index, select: function () { selectSubtitle(t.index); } }); });
    nativeTextTracks().forEach(function (t) { subtitles.push({ id: 'native-' + t.index, label: t.label, lang: t.lang, current: chosenSub === t.index, select: function () { selectSubtitle(t.index); } }); });
    ((key && externalSubs[key]) || []).forEach(function (s) { subtitles.push({ id: s.id, label: s.label, lang: s.lang, external: true, current: sameSelection(chosenSub, { external: s.id }), select: function () { selectSubtitle({ external: s.id }); } }); });
    return { audio: audioTrackList(p, info), subtitles: subtitles, live: !!p.live };
  }
  // Audio: the shell's ffmpeg remux (desktop) or the element's own track list (mobile HLS/MP4).
  function audioTrackList(p, info) {
    var key = sourceKey(p);
    if (info && info.audio && info.audio.length) {
      var chosen = audioChoice[key] || 0;
      return info.audio.map(function (track, index) { return { label: track.label, code: trackCode(track, index), current: index === chosen, select: function () { selectAudio(index); } }; });
    }
    var list = video && video.audioTracks;
    if (!list || list.length < 2) return [];
    var out = [];
    for (var i = 0; i < list.length; i++) (function (t, i) { out.push({ label: t.label || t.language || tr('pl.audioN', 'Audio {n}', { n: i + 1 }), code: trackCode({ lang: t.language }, i), current: !!t.enabled, select: function () { for (var j = 0; j < list.length; j++) list[j].enabled = j === i; emit('tracks'); rerender(); } }); })(list[i], i);
    return out;
  }
  function selectAudio(index) {
    var c = design(); if (!c || !c.state.player) return;
    var key = sourceKey(c.state.player); if (!key) return;
    if (audioChoice[key] === index || (!audioChoice[key] && index === 0)) return;
    var position = video ? offset + (video.currentTime || 0) : 0;
    audioChoice[key] = index; offset = position; currentKey = null; // the next tick restarts on this track from here
    c.setState({ streamErr: false });
    emit('tracks');
  }

  // ---- transport bar (desktop): rendered from the design's own `playerBtnsL` values --------------
  var TRANSPORT_STYLE = 'position:absolute;left:50%;bottom:92px;transform:translateX(-50%);z-index:6;display:flex;align-items:center;gap:14px;transition:opacity .35s;';
  var TRANSPORT_BUTTON = 'width:48px;height:48px;border-radius:50%;background:rgba(40,40,46,.38);backdrop-filter:blur(24px) saturate(190%) brightness(1.08);-webkit-backdrop-filter:blur(24px) saturate(190%) brightness(1.08);border:.5px solid rgba(255,255,255,.22);box-shadow:inset 0 1px 0 rgba(255,255,255,.2),inset 0 -1px 0 rgba(0,0,0,.15),0 6px 20px rgba(0,0,0,.3);display:flex;align-items:center;justify-content:center;color:#f2f2f4;font-weight:600;cursor:pointer;user-select:none;';
  function renderTransport(values) {
    var screen = document.querySelector('[data-screen-label="Player"]');
    var buttons = Array.isArray(values.playerBtnsL) ? values.playerBtnsL : [];
    if (!screen || typeof screen.appendChild !== 'function' || !buttons.length) { removeTransport(); return; }
    if (!transport || !transport.isConnected || transport.parentElement !== screen || transportButtons.length !== buttons.length) {
      removeTransport();
      transport = document.createElement('div');
      transport.setAttribute('data-relay-transport', '');
      transport.setAttribute('style', TRANSPORT_STYLE);
      transportButtons = buttons.map(function (b, i) {
        var el = document.createElement('div');
        el.setAttribute('style', TRANSPORT_BUTTON + 'font-size:' + (b.size || '13px') + ';');
        el.addEventListener('click', function (e) { if (e && e.stopPropagation) e.stopPropagation(); var current = transport && transport.__buttons ? transport.__buttons[i] : b; if (current && typeof current.on === 'function') current.on(e); });
        el.addEventListener('mousedown', function (e) { if (e && e.stopPropagation) e.stopPropagation(); });
        transport.appendChild(el);
        return el;
      });
      screen.appendChild(transport);
    }
    transport.__buttons = buttons;
    buttons.forEach(function (b, i) { var el = transportButtons[i]; if (el.textContent !== b.label) el.textContent = b.label; if (el.attrs ? el.attrs.title !== b.tip : el.getAttribute('title') !== b.tip) el.setAttribute('title', b.tip || ''); });
    var hidden = values.ctrlOp === 0 || locked;
    transport.style.opacity = hidden ? '0' : '1';
    transport.style.pointerEvents = hidden ? 'none' : 'auto';
    if (lastControlsOpacity !== (hidden ? 0 : 1)) { lastControlsOpacity = hidden ? 0 : 1; emit('controls', { visible: !hidden }); }
  }
  function removeTransport() { if (transport) { try { transport.remove(); } catch (e) {} } transport = null; transportButtons = []; }

  // ---- sources ------------------------------------------------------------------------------------
  function sourceKey(p) { return p && !p.live ? 'vod:' + (p.kind || 'movie') + ':' + (p.sid || p.title) : null; }
  function realDuration(p) {
    var info = p && mediaInfo[sourceKey(p)];
    if ((currentRemux || offset) && info && info.duration) return info.duration;
    return video && Number.isFinite(video.duration) && video.duration > 0 ? video.duration : info && info.duration || 0;
  }
  function wantsDeinterlace(p, info) {
    var mode = prefs().deinterlace;
    if (mode === 'on') return true;
    if (mode === 'off' || p.live) return false;
    return !!(info && info.video && info.video.interlaced);
  }
  function sourceFor(p) {
    var L = window.__relayLive; if (!L) return null;
    if (p.live) {
      var u = L.streamUrl(p.ch); if (!u) return null;
      var isApp = /^app:/.test(u), deintLive = wantsDeinterlace(p, null) && isApp, convertLive = isApp && prefs().engine === 'convert';
      return { key: 'live:' + p.ch + (deintLive ? ':deint' : '') + (convertLive ? ':convert' : ''), url: deintLive || convertLive ? u + (u.indexOf('?') >= 0 ? '&' : '?') + (deintLive ? 'deint=1' : 'engine=convert') : u, live: true, file: !deintLive && !convertLive && !!(L.isVideoFile && L.isVideoFile(p.ch)), deinterlace: deintLive };
    }
    var key = sourceKey(p);
    // Phones: a finished download plays from the device (desktop serves it through its own proxy).
    var offlineUrl = window.__relayOfflineUrl && window.__relayOfflineUrl(p);
    if (offlineUrl) return { key: key + ':offline', url: offlineUrl, live: false, remux: false, engine: 'offline', deinterlace: false };
    var v = L.vodUrl(p.kind || p.sid !== undefined ? p : p.title); if (!v) return null;
    var audio = audioChoice[key] || 0, info = mediaInfo[key];
    var deint = wantsDeinterlace(p, info) && /^app:/.test(v);
    // The viewer's engine on computers (shell/video-settings.js): ffmpeg for everything, or never by itself.
    var engine = /^app:/.test(v) ? prefs().engine : 'auto', convert = engine === 'convert';
    var remux = audio > 0 || deint || convert || engine !== 'direct' && !!(info && info.plan && info.plan.mode !== 'direct');
    var params = remux ? 'audio=' + audio + '&t=' + Math.round(offset) + (deint ? '&deint=1' : '') + (convert ? '&engine=convert' : '') : engine === 'direct' ? 'engine=direct' : '';
    var url = params ? v + (v.indexOf('?') >= 0 ? '&' : '?') + params : v;
    var engineName = !remux ? 'direct' : deint || convert || (info && info.plan && info.plan.mode === 'transcode') ? 'transcode' : 'remux';
    return { key: key + ':a' + audio + (remux ? ':t' + Math.round(offset) : '') + (deint ? ':deint' : '') + (convert ? ':convert' : ''), url: url, live: false, remux: remux, engine: engineName, deinterlace: deint };
  }
  function restartKeepingPosition() {
    var c = design(); if (!c || !c.state.player) return;
    offset = video ? offset + (video.currentTime || 0) : offset;
    currentKey = null;
    c.setState({ streamErr: false });
  }

  // ---- design integration -------------------------------------------------------------------------
  function design() {
    if (root) return root;
    root = window.__relayDesign && window.__relayDesign.findRoot(function (l) { return (typeof l.state.full === 'boolean' && !!l.state.win) || (typeof l.state.tab === 'string' && !!l.state.P); });
    if (root) {
      isMobileRoot = !(typeof root.state.full === 'boolean' && !!root.state.win);
      // The overlay wiring (buttons, skip, labels) is useful even before a playlist is connected;
      // the desktop stream-error mapping only makes sense with real streams.
      if (isMobileRoot) hookMobile(root); else if (window.__relayLive) hookDesktop(root);
    }
    return root;
  }
  /** Why the current stream does not play, or '' when nothing is wrong. */
  function streamErrorMessage(root, blocked) {
    var error = root.state.streamErr;
    if (error === 'vpn' || (blocked && !error)) return tr('pl.vpnBlocked', 'This stream is blocked: the VPN is off and the kill switch is on. Connect the VPN, or turn the kill switch off in Settings ▸ Network ▸ VPN.');
    if (error === 'format') return tr('pl.formatUnsupported', 'This title is in a file format that iPhone cannot play.');
    if (!error) { root.__relayAccountChecked = false; root.__relayWhyFor = ''; return ''; }
    // An expired/inactive provider account explains the failure better than a generic error.
    var acct = window.__relayAccount;
    if (acct && !root.__relayAccountChecked) { root.__relayAccountChecked = true; acct.refresh(false).then(function () { root.setState({}); }); }
    // A media server knows more than the player sees (a missing file, Plex away from home).
    var p = root.state.player, provider = window.relayShell && window.relayShell.provider, id = p && !p.live ? p.kind + ':' + p.sid : '';
    if (id && provider && provider.explain && root.__relayWhyFor !== id) {
      root.__relayWhyFor = id; root.__relayWhy = '';
      provider.explain(p.kind === 'episode' ? 'series' : 'movie', p.sid, p.ext).then(function (why) { if (why && root.__relayWhyFor === id) { root.__relayWhy = why; root.setState({}); } }, function (err) { warn('no reason from the server: ' + (err && err.message || '')); });
    }
    return acct && acct.message() || root.__relayWhyFor === id && root.__relayWhy || tr('pl.streamFailed', 'The stream could not be played. Try again or choose another title.');
  }
  function hookDesktop(root) {
    // Back (⌘[, the toolbar arrow, a trackpad swipe) closes an open player first, like Esc does.
    var designBack = typeof root.back === 'function' ? root.back.bind(root) : null;
    root.back = function () {
      if (root.state.player) return root.setState({ player: null, zap: false });
      return designBack ? designBack() : undefined;
    };
    if (window.relayShell && typeof window.relayShell.onBack === 'function') window.relayShell.onBack(function () { root.back(); });
    var designSkip = typeof root.skip === 'function' ? root.skip.bind(root) : null;
    root.skip = function (d) {
      var p = root.state.player, total = p && !p.live ? realDuration(p) : 0;
      if (!total) return designSkip ? designSkip(d) : undefined;
      var sec = Number(root.state.prefs && root.state.prefs.skip) || DEFAULT_SKIP_SECONDS;
      root.setState({ vodPct: Math.max(0, Math.min(1, (root.state.vodPct || 0) + d * sec / total)), lastMove: Date.now() });
    };
    var render = root.renderVals.bind(root);
    root.renderVals = function () {
      var values = render();
      var VpnBlocked = window.__relayVpn, blocked = !!(VpnBlocked && VpnBlocked.shouldBlockStreams && VpnBlocked.shouldBlockStreams());
      values.streamErr = !!root.state.player && (!!root.state.streamErr || !!(root.state.prefs || root.state.P || {}).offline || blocked);
      values.streamErrMsg = streamErrorMessage(root, blocked) || values.streamErrMsg;
      values.streamRetry = retry;
      // The design builds its DOM right after renderVals; attach the bar once the Player screen exists.
      if (root.state.player) { var draw = function () { renderTransport(values); }; if (typeof setTimeout === 'function') setTimeout(draw, 0); else draw(); } else removeTransport();
      var p = root.state.player, info = p && !p.live ? infoFor(p) : null;
      if (p && !p.live && values.player && values.player.vod) {
        // Only real values: the design's demo length (1:52:00), buffer (+12 %) and tags (4K · 5.1) never show.
        var total = realDuration(p), failed = !!root.state.streamErr;
        var elapsed = total > 0 ? Math.max(0, Math.min(1, root.state.vodPct || 0)) * total : position();
        var played = values.player.pct;
        values.player = Object.assign({}, values.player, {
          left: clock(elapsed), right: total > 0 ? '−' + clock(total - elapsed) : '',
          pct: total > 0 ? played : '0%',
          buf: !failed && total > 0 ? (bufferedFraction(total) * 100).toFixed(1) + '%' : '0%',
          tags: (values.player.tags || []).slice(0, 1).concat(info ? [qualityTags(info), audioTag((info.audio || [])[audioChoice[sourceKey(p)] || 0])].filter(Boolean) : [])
        });
      }
      if (p && !p.live) {
        var tkey = sourceKey(p), chosenSub = currentSubtitle(), list = tracks();
        values.showSubs = false; // the design's demo caption line never shows over real video
        values.subtitlesOn = chosenSub !== -1;
        values.subtitleTracks = list.subtitles;
        if (Array.isArray(values.playerBtnsR)) values.playerBtnsR = values.playerBtnsR.map(function (b) {
          if (/^CC/.test(b.label)) return Object.assign({}, b, { label: chosenSub !== -1 ? 'CC On' : 'CC', tip: list.subtitles.length > 1 ? tr('p.subs.title', 'Subtitles') : tr('pl.noSubsTip', 'No subtitles in this title'), on: function () {
            if (list.subtitles.length <= 1) return window.__relayPlayerUI ? window.__relayPlayerUI.open('subtitles') : root.flash ? root.flash(tr('pl.noSubsFlash', 'This title has no subtitle tracks')) : undefined;
            list.subtitles[chosenSub !== -1 ? 0 : 1].select();
          } });
          if (b.label === 'PiP') return Object.assign({}, b, { on: function () { pictureInPicture(); } });
          return b;
        });
        values.toggleSubs = function () { if (list.subtitles.length > 1) list.subtitles[chosenSub !== -1 ? 0 : 1].select(); else if (window.__relayPlayerUI) window.__relayPlayerUI.open('subtitles'); };
        if (list.audio.length) {
          var chosen = list.audio.findIndex(function (t) { return t.current; });
          values.audioTracks = list.audio;
          values.langLabel = list.audio[chosen] ? list.audio[chosen].code : values.langLabel;
        }
        values.langPopup = function (e) {
          if (list.audio.length && typeof root.popup === 'function') { var names = list.audio.map(function (t) { return t.label; }); var cur = list.audio.find(function (t) { return t.current; }); return root.popup(e, names, cur ? cur.label : names[0], function (name) { var t = list.audio[names.indexOf(name)]; if (t) t.select(); }); }
          if (e && e.preventDefault) e.preventDefault();
          if (window.__relayPlayerUI) window.__relayPlayerUI.open('audio');
        };
      } else if (p && p.live) {
        values.langPopup = function (e) { if (e && e.preventDefault) e.preventDefault(); if (window.__relayPlayerUI) window.__relayPlayerUI.open('audio'); };
        values.toggleSubs = function () { if (window.__relayPlayerUI) window.__relayPlayerUI.open('subtitles'); };
      }
      if (p && typeof root.menuAt === 'function') values.moreMenu = moreMenu;
      if (root.state.ssub === 'Subtitle provider' && Array.isArray(values.settingsGroups)) values.settingsGroups = subtitleProviderGroups(values.settingsGroups);
      return values;
    };
    // The design's "Subtitle provider" page (Settings ▸ Network) signs in to OpenSubtitles for real.
    if (prefs().osToken && !root.state.osub) root.setState({ osub: true });
  }
  function subtitleProviderGroups(groups) {
    return groups.map(function (group) {
      return Object.assign({}, group, { rows: (group.rows || []).map(function (r) {
        if (!r || typeof r !== 'object') return r;
        if (r.label === 'Sign In') return Object.assign({}, r, { click: function () {
          var user = root.state.prefs.osUser, pass = root.state.prefs.osPass;
          if (!user || !pass) return root.flash(tr('pl.osNeedCreds', 'Enter your OpenSubtitles username and password'));
          root.flash(tr('pl.osSigningIn', 'Signing in to OpenSubtitles…'));
          loginSubtitles(user, pass).then(function () { root.setState({ osub: true, ssub: null, prefs: Object.assign({}, root.state.prefs, { osPass: '' }) }); root.flash(tr('p.subs.signedInToast', 'Signed in to OpenSubtitles')); })
            .catch(function (err) { root.confirm ? root.confirm(tr('pl.signInFailed', 'Couldn’t sign in'), err.message, tr('pl.ok', 'OK'), function () {}) : root.flash(err.message); });
        } });
        if (r.label === 'Sign Out') return Object.assign({}, r, { click: function () { setPrefs({ osToken: '' }); root.setState({ osub: false }); root.flash(tr('pl.osSignedOut', 'Signed out of OpenSubtitles')); } });
        return r;
      }) });
    });
  }
  function moreMenu(e) {
    if (e && e.preventDefault) e.preventDefault();
    var r = e.currentTarget.getBoundingClientRect(), ui = window.__relayPlayerUI, p = root.state.player;
    var open = function (section) { return function () { if (ui) ui.open(section); }; };
    var items = [
      { label: tr('p.info.pip', 'Picture in Picture'), run: pictureInPicture, disabled: !video || typeof video.requestPictureInPicture !== 'function' },
      { label: (ui && ui.isFullScreen() ? tr('p.btn.fsExit', 'Exit Full Screen') : tr('pl.menu.enterFs', 'Enter Full Screen')), key: '⌃⌘F', run: function () { if (ui) ui.toggleFullScreen(); else if (typeof root.toggleFull === 'function') root.toggleFull(); } },
      { sep: 1 },
      { label: tr('pl.menu.speed', 'Playback Speed ({rate}×)…', { rate: prefs().speed }), run: open('speed'), disabled: !!(p && p.live) },
      { label: tr('pl.menu.aspect', 'Aspect Ratio…'), run: open('aspect') },
      { label: tr('pl.menu.subtitles', 'Subtitles…'), key: '⌘T', run: open('subtitles') },
      { label: tr('pl.menu.audio', 'Audio Track…'), run: open('audio') },
      { label: tr('pl.menu.deint', 'Deinterlace…'), run: open('video'), disabled: !(window.relayShell && window.relayShell.media) },
      { sep: 1 },
      { label: locked ? tr('pl.menu.unlock', 'Unlock Controls') : tr('pl.menu.lock', 'Lock Controls'), key: 'L', run: function () { setLocked(!locked); } },
      { label: tr('pl.menu.cast', 'AirPlay / Cast…'), run: function () { castPrompt(); } },
      { label: tr('pl.menu.info', 'Stream Info'), key: 'I', run: open('info') },
      { label: tr('pl.menu.copy', 'Copy Stream URL'), run: copyStreamUrl },
      { sep: 1 },
      { label: tr('pl.menu.keys', 'Keyboard Shortcuts'), run: function () { root.setState({ sheet: 'keys' }); } },
    ];
    root.menuAt(r.right - 240, r.bottom + 6, items, 240);
  }
  function hookMobile(root) {
    var render = root.renderVals.bind(root);
    root.renderVals = function () {
      var values = render();
      var p = root.state.player, ui = window.__relayPlayerUI;
      if (!p) return values;
      if (!(root.state.P || {}).offline) values.streamErrMsg = streamErrorMessage(root, false) || values.streamErrMsg;
      if (!p.live) infoFor(p);
      var stopIt = function (e) { if (e && e.stopPropagation) e.stopPropagation(); };
      var openUi = function (section) { return function (e) { stopIt(e); if (ui) ui.open(section); }; };
      var list = tracks();
      if (Array.isArray(values.pBtns)) values.pBtns = values.pBtns.map(function (b) {
        if (b.label === 'Subtitles') return Object.assign({}, b, { fg: list.subtitles.some(function (t) { return t.current && t.id !== 'off'; }) ? (typeof root.acc === 'function' ? root.acc() : '#0a84ff') : b.fg, run: openUi('subtitles') });
        if (b.label === 'Audio') return Object.assign({}, b, { run: openUi('audio') });
        return b;
      });
      if (Array.isArray(values.landTop)) values.landTop = values.landTop.map(function (b, i) {
        var run = i === 0 ? openUi('subtitles') : i === 1 ? openUi('audio') : function (e) { stopIt(e); castPrompt(); };
        return Object.assign({}, b, { run: run });
      }).filter(function (b, i) { return i < 2 || castOffered(); });
      values.landBack = function (e) { stopIt(e); skip(-1); };
      values.landFwd = function (e) { stopIt(e); skip(1); };
      if (!video) return values; // nothing playing (no playlist yet): keep the design's own labels
      var total = p.live ? 0 : realDuration(p);
      if (total > 0) { var elapsed = Math.max(0, Math.min(1, root.state.vodPct || 0)) * total; values.landLeft = clock(elapsed); values.landRight = '−' + clock(total - elapsed); }
      else if (p.live) values.landLeft = wallClock();
      else { values.landLeft = clock(position()); values.landRight = ''; }
      return values;
    };
  }

  // ---- element lifecycle ------------------------------------------------------------------------
  function host() {
    var screen = root && root.state.land ? document.querySelector('[data-screen-label="Landscape player"]') : document.querySelector('[data-screen-label="Player"]');
    if (!screen) return null;
    var label = Array.prototype.find.call(screen.querySelectorAll('div'), function (d) { return d.children.length === 0 && d.textContent.trim() === 'video stream'; });
    return label ? (screen.getAttribute && screen.getAttribute('data-screen-label') === 'Landscape player' ? screen : label.parentElement) : null;
  }
  function hostKind() { return !root ? null : isMobileRoot ? (root.state.land ? 'landscape' : 'portrait') : 'desktop'; }
  /** Try Again: from where the title failed, or where it was meant to start if it never opened. */
  function retry(e) {
    if (e && e.stopPropagation) e.stopPropagation();
    var at = video ? position() || startedAt : offset;
    if (window.__relayNativeVideo) window.__relayNativeVideo.forget(currentKey);
    stop();
    offset = at;
    if (root) root.setState({ streamErr: false });
  }
  function stop() {
    if (video) { try { video.pause(); video.removeAttribute('src'); } catch (e) {} }
    if (engine) { try { engine.pause(); engine.unload(); engine.detachMediaElement(); engine.destroy(); } catch (e) {} engine = null; }
    if (video) { video.remove(); video = null; }
    setBuffering(false);
    if (castCtl) castCtl.detach();
    trackEl = null;
    currentKey = null;
    bytesSamples = [];
    document.body.classList.remove('relay-playing');
    emit('source', null);
  }
  function applyPresentation() {
    if (!video) return;
    var p = prefs(), live = isLive();
    try { video.playbackRate = live ? 1 : p.speed; } catch (e) {}
    try { video.volume = p.volume; } catch (e) {}
    if (video.style) video.style.filter = p.brightness < 0.999 ? 'brightness(' + p.brightness + ')' : '';
    applyAspect(p.aspect);
  }
  var resizeObserver = null;
  function applyAspect(id) {
    if (!video || !video.style) return;
    var container = video.parentElement;
    var base = { objectFit: 'contain', transform: '', width: '100%', height: '100%', left: '0', top: '0' };
    if (id === 'fill') base.objectFit = 'cover';
    else if (id === 'stretch') base.objectFit = 'fill';
    else if (id === 'zoom') base.transform = 'scale(1.333)';
    else if ((id === '16:9' || id === '4:3') && container && typeof container.getBoundingClientRect === 'function') {
      var ratio = id === '16:9' ? 16 / 9 : 4 / 3, box = container.getBoundingClientRect();
      var w = box.width, h = w / ratio;
      if (h > box.height) { h = box.height; w = h * ratio; }
      base = { objectFit: 'fill', transform: '', width: Math.round(w) + 'px', height: Math.round(h) + 'px', left: Math.round((box.width - w) / 2) + 'px', top: Math.round((box.height - h) / 2) + 'px' };
    }
    Object.keys(base).forEach(function (k) { video.style[k] = base[k]; });
    if (typeof ResizeObserver === 'function' && container) {
      if (resizeObserver) resizeObserver.disconnect();
      if (id === '16:9' || id === '4:3') { resizeObserver = new ResizeObserver(function () { applyAspect(id); }); resizeObserver.observe(container); }
    }
  }
  var castCtl = null;
  function cast() { if (!castCtl && window.RelayPlayerCast) castCtl = window.RelayPlayerCast.createCast({}); return castCtl; }
  function castOffered() { var c = cast(), now = c && c.available(); return !!now && now.devices; }
  function castPrompt() {
    var c = cast(), ui = window.__relayPlayerUI;
    if (!c) return Promise.resolve();
    return c.prompt().catch(function (err) { if (ui) ui.toast(err.message); else warn(err.message); });
  }
  function pictureInPicture() {
    if (!video || typeof video.requestPictureInPicture !== 'function') { if (window.__relayPlayerUI) window.__relayPlayerUI.toast(tr('pl.pipUnavailable', 'Picture in Picture is not available here')); return; }
    if (document.pictureInPictureElement && typeof document.exitPictureInPicture === 'function') { document.exitPictureInPicture().catch(function () {}); return; }
    video.requestPictureInPicture().catch(function (err) { warn('picture in picture failed ' + (err && err.message || '')); });
  }
  function start(src, container) {
    stop();
    var N = window.__relayNativeVideo, isNative = !!N && N.wants(src.key, !!window.__relayMediaProxy && !src.live && window.__relayMediaProxy.unsupported(src.url)); // the second engine (shell/native-video.js)
    video = isNative ? N.create() : document.createElement('video');
    video.className = 'relay-video';
    video.autoplay = true; video.playsInline = true;
    video.muted = !!root.state.muted;
    video.setAttribute('data-relay-stream', src.url.startsWith('app:') ? src.url : src.key);
    video.setAttribute('playsinline', ''); video.setAttribute('webkit-playsinline', '');
    container.insertBefore(video, container.firstChild);
    document.body.classList.add('relay-playing');
    currentKey = src.key;
    currentRemux = !!src.remux;
    currentEngine = src.live ? 'native' : (src.engine || 'direct');
    var resume = src.live ? 0 : offset; // a restart (track/deinterlace change, seek) keeps the position
    startedAt = resume;
    if (!src.remux) offset = 0;
    var known = realDuration(root.state.player);
    lastPct = known ? Math.max(0, Math.min(1, resume / known)) : 0;
    root.setState({ streamErr: false, vodPct: lastPct });
    var playingVideo = video;
    var relay = window.__relayMediaProxy; // iOS only (shell/media-proxy.js)
    var isFile = !src.live || src.file; // a movie, an episode or a video file listed in an M3U playlist
    var opened = relay && isFile && !isNative ? relay.first(src.url) : src.url;
    var chosenSub = subtitleChoice[sourceKey(root.state.player)];
    if (chosenSub !== undefined && chosenSub !== -1 && !src.live) showSubtitle(root.state.player, chosenSub);
    video.addEventListener('ended', function () {
      if (video !== playingVideo || !isFile) return;
      if (src.live) { root.setState({ paused: true }); return; } // Play starts it again
      lastPct = 1;
      root.setState({ paused: true, vodPct: 1 });
      emit('ended');
    });
    var lastTime = -1;
    if (isFile) video.addEventListener('playing', function () { if (video === playingVideo && relay && opened !== src.url) relay.worked(src.url); });
    if (!src.live) {
      video.addEventListener('playing', function () { if (video === playingVideo) scrobble('start'); });
      video.addEventListener('pause', function () { if (video === playingVideo) { scrobble('pause'); recordProgress(); } });
    }
    video.addEventListener('timeupdate', function () {
      if (video !== playingVideo) return;
      sampleBitrate(); emit('time', position());
      // Native HLS on Android may not fire 'playing' after a stall: moving time means frames flow.
      if (buffering && !video.paused && video.currentTime !== lastTime && lastTime >= 0) setBuffering(false);
      lastTime = video.currentTime;
    });
    // Buffering: a seek, a restart or a stall shows the overlay's spinner until frames flow again.
    setBuffering(true);
    ['waiting', 'seeking', 'loadstart'].forEach(function (type) { video.addEventListener(type, function () { if (video === playingVideo) setBuffering(true); }); });
    ['playing', 'seeked', 'canplay', 'pause', 'error', 'ended'].forEach(function (type) { video.addEventListener(type, function () { if (video === playingVideo && (type !== 'canplay' || !video.seeking)) setBuffering(false); }); });
    video.addEventListener('loadedmetadata', function () { if (video === playingVideo) { if (resume > 0 && !src.remux && isFile && (video.currentTime || 0) < 1) { try { video.currentTime = resume; } catch (e) {} } applyPresentation(); emit('tracks'); } });
    if (resume > 0 && !src.remux && !src.live) { try { video.currentTime = resume; } catch (e) {} }
    applyPresentation();
    if (cast()) castCtl.attach(video);
    emit('source', video);
    if (isNative) { playNative(src, playingVideo); return; }
    var M = window.mpegts, canPlayTs = !!(M && M.isSupported());
    var hls = /\.m3u8(?=[?#]|$)/i.test(src.url);
    // src.file: a video file listed in an M3U playlist; mpegts.js cannot read those, <video> can.
    if (src.live && !hls && !src.file && canPlayTs) { playTs(relay ? relay.live(src.url) : src.url, playingVideo, src); return; }
    if (src.live && hls) currentEngine = 'hls';
    // native HLS for live .m3u8; movies: progressive MP4/MKV through the proxy
    video.src = opened;
    video.addEventListener('error', function () {
      if (video !== playingVideo) return;
      if (src.live && hls && canPlayTs) {
        // Some providers advertise HLS but cannot serve it; the MPEG-TS stream is the reliable fallback.
        hls = false;
        warn('native HLS failed, falling back to MPEG-TS');
        try { video.removeAttribute('src'); } catch (e) {}
        var ts = src.url.replace(/\.m3u8(?=[?#]|$)/i, '.ts');
        playTs(relay ? relay.live(ts) : ts, playingVideo, src);
        return;
      }
      if (src.live && src.file && /^app:/.test(src.url) && canPlayTs && mayConvert()) {
        // A codec Chromium cannot decode: the computer's ffmpeg converts it, as for broadcast channels.
        warn('video file refused, converting it');
        try { video.removeAttribute('src'); } catch (e) {}
        playTs(src.url + (src.url.indexOf('?') >= 0 ? '&' : '?') + 'audio=0', playingVideo, src);
        return;
      }
      var relayed = relay && isFile ? relay.retry(src.url, opened) : null;
      if (relayed) {
        warn('direct stream refused, using the media relay');
        resume = startedAt = video.currentTime || resume; // the metadata handler above returns to this position
        opened = relayed;
        video.src = relayed;
        video.play().catch(function (e) { if (e && e.name !== 'AbortError') warn('autoplay blocked'); });
        return;
      }
      if (switchEngine(src, playingVideo)) return;
      warn('media error'); var c = design(); if (c) c.setState({ streamErr: relay && !src.live && relay.unsupported(src.url) ? 'format' : true });
    });
    video.play().catch(function (e) { if (e && e.name !== 'AbortError') warn('autoplay blocked'); });
  }
  function playNative(src, playingVideo) {
    currentEngine = 'native-app';
    video.isLive = src.live && !src.file;
    video.addEventListener('systempause', function () { if (video === playingVideo) root.setState({ paused: true }); });
    video.addEventListener('silent', function () { if (video === playingVideo) notify(tr('pl.dolby', 'This channel’s Dolby audio can’t be played on this device: playing it without that sound track.')); });
    video.addEventListener('trackschange', function () { if (video === playingVideo) emit('tracks'); });
    video.addEventListener('error', function () {
      if (video !== playingVideo) return;
      window.__relayNativeVideo.forget(src.key);
      warn('media error (native) ' + (video.error && video.error.message || '')); var c = design(); if (c) c.setState({ streamErr: true });
    });
    var relay = window.__relayMediaProxy;
    // A channel's playlist names its parts relative to itself, so it keeps its own address.
    video.src = !relay || /\.m3u8(?=[?#]|$)/i.test(src.url) ? src.url : video.isLive ? relay.live(src.url) : relay.native(src.url);
    video.play();
  }
  /** Automatic: what the system player cannot open goes to the native engine, from the same place. */
  function switchEngine(src, failedVideo) {
    var N = window.__relayNativeVideo;
    if (!src || video !== failedVideo || !N || !N.takeOver(src.key)) return false;
    warn('system player failed, using ' + N.name);
    var at = src.live ? 0 : position() || startedAt, container = failedVideo.parentElement;
    if (!container) return false;
    stop(); offset = at; start(src, container);
    return true;
  }
  // mpegts.js reports an audio codec MSE rejects as e.g. "...type provided ('audio/mp4;codecs=ac-3') is unsupported".
  var LIVE_MIN_BUFFER_S = 4, LIVE_LATENCY_RATIO = 2.5; // may fall this many buffers behind before catching up
  var LIVE_PROXY = /^http:\/\/127\.0\.0\.1:\d+\/p\/[0-9a-f]+\/live\.ts\?/;
  function unsupportedAudio(info) { return /audio\/mp4;\s*codecs=["']?(ac-3|ec-3)/i.test(String(info && info.msg || '')); }
  function notify(text) { var c = design(); if (!c) return; if (typeof c.toastMsg === 'function') c.toastMsg(text); else if (typeof c.flash === 'function') c.flash(text); }
  function mayConvert() { return prefs().engine !== 'direct'; }
  function playTs(url, playingVideo, src, dolbyDropped) {
    var M = window.mpegts;
    currentEngine = /[?&](deint|engine)=/.test(url) ? 'transcode' : /[?&]audio=/.test(url) ? 'remux' : 'mpegts';
    // Latency chasing with mpegts.js's defaults (jump to the live edge when >1.5 s behind, keep 0.5 s)
    // starved playback on Wi-Fi phones: a forward seek every second and constant re-buffering.
    engine = M.createPlayer({ type: 'mpegts', isLive: true, url: url }, { enableStashBuffer: true, stashInitialSize: 384 * 1024, liveBufferLatencyChasing: true, liveBufferLatencyMaxLatency: (prefs().liveBuffer || LIVE_MIN_BUFFER_S) * LIVE_LATENCY_RATIO, liveBufferLatencyMinRemain: prefs().liveBuffer || LIVE_MIN_BUFFER_S, lazyLoad: false });
    engine.attachMediaElement(video);
    engine.on(M.Events.ERROR, function (type, detail, info) {
      if (video !== playingVideo) return;
      warn('stream error ' + type + '/' + detail);
      // First failure of a native TS stream (e.g. an audio codec Chromium cannot decode): retry through the
      // shell's remux (audio to AAC) before giving up.
      if (!/[?&]audio=/.test(url) && /^app:/.test(url) && mayConvert()) {
        if (engine) { try { engine.pause(); engine.unload(); engine.detachMediaElement(); engine.destroy(); } catch (e) {} engine = null; }
        playTs(url + (url.indexOf('?') >= 0 ? '&' : '?') + 'audio=0', playingVideo, src);
        return;
      }
      // Android: no ffmpeg to convert audio the WebView cannot decode (Dolby AC-3/E-AC-3). The app's
      // live proxy removes that audio track instead, so the picture plays (with another audio track if
      // the channel has one) rather than nothing.
      if (!dolbyDropped && unsupportedAudio(info) && LIVE_PROXY.test(url)) {
        if (engine) { try { engine.pause(); engine.unload(); engine.detachMediaElement(); engine.destroy(); } catch (e) {} engine = null; }
        notify(tr('pl.dolby', 'This channel’s Dolby audio can’t be played on this device: playing it without that sound track.'));
        playTs(url + '&dolby=drop', playingVideo, src, true);
        return;
      }
      // A dropped or busy connection is no reason to change engine, unless the channel's playlist failed before.
      if ((type !== 'NetworkError' || /\.m3u8(?=[?#]|$)/i.test(src.url)) && switchEngine(src, playingVideo)) return;
      var c = design(); if (c) c.setState({ streamErr: true });
    });
    engine.load();
    engine.play().catch(function (e) { if (e && e.name !== 'AbortError') warn('autoplay blocked'); });
  }

  // ---- state sync tick ------------------------------------------------------------------------------
  function tick() {
    var c = design(); if (!c) return;
    var p = c.state.player;
    trackTitle(p); // before stop(): the closing title's last position is still readable
    if (!p) { if (currentKey || video) { stop(); offset = 0; releaseConnection(); } if (locked) setLocked(false); removeTransport(); return; }
    if (!p.live) infoFor(p);
    if ((c.state.prefs || c.state.P || {}).offline) { if (currentKey) stop(); return; }
    // Kill switch (shell/vpn.js): with no tunnel up, no stream starts or continues.
    var Vpn = window.__relayVpn;
    if (Vpn && Vpn.shouldBlockStreams && Vpn.shouldBlockStreams()) { if (currentKey) stop(); if (c.state.streamErr !== 'vpn') c.setState({ streamErr: 'vpn' }); return; }
    // The tunnel is back (or the switch is off): a stale 'vpn' error must not
    // linger over the restarting stream. Other errors keep their state.
    if (c.state.streamErr === 'vpn') c.setState({ streamErr: false });
    var src = sourceFor(p);
    if (!src) {
      if (currentKey) stop();
      if (window.__relayLive && !c.state.streamErr) c.setState({ streamErr: true });
      return;
    }
    var container = host();
    if (!container) return;
    if (c.state.streamErr && currentKey === src.key) { setBuffering(false); return; } // the error replaces the spinner
    if (video && src.key === currentKey && !video.isConnected) {
      // The design swapped its player screen (portrait ⇄ full screen): move the same element, so
      // position and buffer survive instead of restarting the stream from the beginning.
      container.insertBefore(video, container.firstChild);
      applyPresentation(); emit('source', video);
    } else if (src.key !== currentKey || !video || !video.isConnected) {
      try { start(src, container); }
      catch (err) { stop(); currentKey = src.key; c.setState({ streamErr: true }); warn('player could not start ' + (err && err.message || '')); return; }
    }
    if (video) {
      if (!src.live) autoSubtitles(p, sourceKey(p));
      if (!src.live) {
        var tkey = sourceKey(p), chosen = subtitleChoice[tkey] === undefined ? -1 : subtitleChoice[tkey], subsInfo = mediaInfo[tkey];
        if (c.state.subs && chosen === -1 && subsInfo && subsInfo.subtitles && subsInfo.subtitles.length) { subtitleChoice[tkey] = preferredSubtitle(subsInfo.subtitles); showSubtitle(p, subtitleChoice[tkey]); emit('tracks'); }
        else if (!c.state.subs && chosen !== -1) { subtitleChoice[tkey] = -1; showSubtitle(p, -1); emit('tracks'); }
      }
      if (video.parentElement && video.parentElement !== container) { container.insertBefore(video, container.firstChild); applyPresentation(); emit('source', video); }
      video.muted = !!c.state.muted;
      var total = src.live ? 0 : realDuration(p);
      if (!src.live && total > 0) {
        // `lastPct` is the last value this player wrote to (or accepted from) the design's scrubber.
        // A different state value means the user scrubbed or skipped; otherwise publish real progress.
        if (scrubbing) { /* the bar follows the pointer; the seek happens on release */ }
        else if (Math.abs(c.state.vodPct - lastPct) > SEEK_EPSILON) {
          lastPct = Math.max(0, Math.min(1, c.state.vodPct));
          if (src.remux || !Number.isFinite(video.duration)) { // restart the remux at the new offset right away
            offset = lastPct * total;
            try { start(sourceFor(p), container); } catch (err) { stop(); c.setState({ streamErr: true }); warn('player could not restart'); }
            return;
          }
          video.currentTime = lastPct * total;
        } else {
          var pct = (offset + video.currentTime) / total;
          if (Math.abs(pct - lastPct) > PROGRESS_EPSILON) { lastPct = pct; c.setState({ vodPct: pct }); }
        }
      }
      if (c.state.paused && !video.paused) video.pause();
      else if (!c.state.paused && video.paused && video.readyState >= 2) video.play().catch(function () {});
    }
  }
  // ---- Continue Watching and Trakt ------------------------------------------------------------------
  // titleItem is the movie/episode on screen (not a restart of it); its position is saved every
  // RECORD_EVERY_S of playback and when it closes, and the next open of it resumes there.
  var RECORD_EVERY_S = 10;
  var titleKey = null, titleItem = null, titleDuration = 0, lastRecorded = -1, artCache = null;
  function artFor(p) {
    var L = window.__relayLive;
    if (!L) return '';
    if (!artCache || artCache.lib !== L) {
      artCache = { lib: L, movies: Object.create(null), series: Object.create(null) };
      (L.movies || []).forEach(function (m) { if (m.icon) artCache.movies[m.sid] = m.icon; });
      (L.series || []).forEach(function (x) { if (x.icon) artCache.series[x.sid] = x.icon; });
    }
    return p.kind === 'episode' ? artCache.series[p.seriesId] || '' : artCache.movies[p.sid] || '';
  }
  function recordProgress() {
    var P = window.__relayProgress;
    if (!P || !titleItem || !video) return;
    var pos = position(), dur = titleDuration || duration();
    if (!(dur > 0)) return;
    if (pos < startedAt && (video.readyState < 1 || root && root.state.streamErr)) return; // not (re)opened: keep the saved place
    titleDuration = dur; lastRecorded = pos;
    P.record(Object.assign({ art: artFor(titleItem) }, titleItem, { kind: titleItem.kind === 'episode' ? 'episode' : 'movie' }), pos, dur);
  }
  function traktItem(p) {
    var year = (/\((\d{4})\)/.exec(p.title || '') || [])[1];
    var title = String(p.title || '').replace(/\s*\(\d{4}\)\s*$/, '').trim();
    var TD = window.__relayTitleDetails, tmdbId = TD && TD.tmdbIdOf ? TD.tmdbIdOf(p.kind === 'episode' ? 'series' : 'movie', p.kind === 'episode' ? p.seriesId : p.sid) : 0;
    if (p.kind !== 'episode') return { kind: 'movie', title: title, year: year ? Number(year) : undefined, tmdbId: tmdbId || undefined };
    var m = /S(\d+),\s*E(\d+)/i.exec(p.sub || '');
    return m ? { kind: 'episode', title: title, year: year ? Number(year) : undefined, tmdbId: tmdbId || undefined, season: Number(m[1]), episode: Number(m[2]) } : null;
  }
  function scrobble(action) {
    var I = window.__relayIntegrations, t = I && I.trakt.client(), item = titleItem && traktItem(titleItem);
    if (!t || !item || window.__relayIosPrefs && !window.__relayIosPrefs.get('traktSync')) return;
    var dur = titleDuration || duration(), pct = dur > 0 ? position() / dur * 100 : 0;
    t.scrobble(action, item, pct).catch(function (err) { warn('Trakt scrobble failed: ' + (err && err.message)); });
  }
  // Called every tick: a new title closes the previous one and picks its resume point.
  function trackTitle(p) {
    var key = p && !p.live ? sourceKey(p) : null;
    if (key === titleKey) {
      if (key && video && !video.paused && Math.abs(position() - lastRecorded) >= RECORD_EVERY_S) recordProgress();
      return;
    }
    if (titleKey) { recordProgress(); scrobble('stop'); }
    titleKey = key; titleItem = key ? Object.assign({}, p) : null; titleDuration = 0; lastRecorded = -1;
    var P = window.__relayProgress;
    offset = key && P ? P.resumeAt(p.kind === 'episode' ? 'episode' : 'movie', p.sid) : 0;
  }

  // ---- automatic online subtitles ----------------------------------------------------------------
  // Once per title, shortly after it starts: search in the preferred language (the device language for
  // "Auto") and show the best full subtitle — unless the file already has one in that language, the user
  // already loaded one, or the feature is off. The results stay available to the Subtitles panel.
  var AUTO_SUBS_DELAY_MS = 4000, PARTIAL_CUES = 60;
  var autoSubs = Object.create(null); // title key -> { state, results, sources, failures, query, error }
  function preferredLanguage() {
    var want = String(prefs().subtitleLang || 'auto').toLowerCase();
    return want !== 'auto' ? want : String(navigator.language || 'en').slice(0, 2).toLowerCase();
  }
  function hasTrackIn(key, lang) {
    var S = window.RelaySubtitles, name = S ? S.languageName(lang) : lang, info = mediaInfo[key];
    var same = function (t) { var l = String(t.lang || '').toLowerCase(); return l.indexOf(lang) === 0 || (S && S.languageName(l) === name); };
    return !!(info && (info.subtitles || []).some(same)) || nativeTextTracks().some(same);
  }
  function autoSubtitles(p, key) {
    if (autoSubs[key] || prefs().autoSubtitles === false || (!subSourceKey() && !openSubtitlesKey())) return;
    autoSubs[key] = { state: 'searching', results: null };
    var lang = preferredLanguage();
    setTimeout(function () {
      var stillPlaying = function () { return root && sourceKey(root.state.player) === key; };
      if (!stillPlaying()) { delete autoSubs[key]; return; }
      searchSubtitles({ languages: [lang] }).then(function (r) {
        autoSubs[key] = { state: 'done', results: r.results, sources: r.sources, failures: r.failures, query: r.query };
        emit('autosubs', autoSubs[key]);
        var userChose = subtitleChoice[key] !== undefined || (externalSubs[key] || []).length;
        if (!stillPlaying() || userChose || hasTrackIn(key, lang)) return null;
        return applyBest(r.results.filter(function (x) { return !x.forced; }), 0, stillPlaying);
      }).catch(function (err) { autoSubs[key] = { state: 'done', results: [], error: err && err.message || tr('pl.err.searchFailed', 'Subtitle search failed.') }; emit('autosubs', autoSubs[key]); });
    }, AUTO_SUBS_DELAY_MS);
  }
  // The best result, or the next one when it turns out to be a partial (forced) track.
  function applyBest(list, i, stillPlaying) {
    if (i >= Math.min(list.length, 2) || !stillPlaying()) return null;
    return applySubtitle(list[i]).then(function (added) {
      if (added.cueCount < PARTIAL_CUES && list[i + 1]) return applyBest(list, i + 1, stillPlaying);
      notify(i === 0 ? tr('pl.subsLoadedLang', 'Subtitles loaded: {lang}', { lang: list[i].languageName || list[i].language }) : tr('p.subs.loaded', 'Subtitles loaded'));
      return added;
    }, function () { return applyBest(list, i + 1, stillPlaying); });
  }

  function preferredSubtitle(list) {
    var want = String(prefs().subtitleLang || 'auto').toLowerCase();
    if (!list.length) return -1;
    if (want === 'auto') return list[0].index;
    var i = list.findIndex(function (t) { return String(t.lang || '').toLowerCase().indexOf(want.slice(0, 2)) === 0; });
    return list[i >= 0 ? i : 0].index;
  }

  // Desktop: the VOD cache stops downloading once the player closes (the account's only connection).
  function releaseConnection() { var m = window.relayShell && window.relayShell.media; if (m && typeof m.release === 'function') m.release().catch(function () {}); }
  // ---- public controls ----------------------------------------------------------------------------
  function isLive() { var c = root; return !!(c && c.state.player && c.state.player.live); }
  function position() { return video ? offset + (video.currentTime || 0) : 0; }
  function duration() { var c = root; return c && c.state.player && !c.state.player.live ? realDuration(c.state.player) : 0; }
  function seekTo(seconds) {
    var c = design(); if (!c || !c.state.player || c.state.player.live) return;
    var total = realDuration(c.state.player); if (!total) return;
    var patch = { vodPct: Math.max(0, Math.min(1, seconds / total)) };
    if (!isMobileRoot) patch.lastMove = Date.now();
    c.setState(patch);
  }
  function scrubPreview(fraction) {
    var c = design(); if (!c || !c.state.player || c.state.player.live) return;
    scrubbing = true;
    c.setState({ vodPct: Math.max(0, Math.min(1, fraction)), lastMove: Date.now() });
  }
  function scrubCommit(fraction) {
    scrubbing = false;
    var total = duration(); if (!total) return;
    lastPct = -1; // forces exactly one seek to the released position
    seekTo(Math.max(0, Math.min(1, fraction)) * total);
  }
  function isBuffering() { return buffering; }
  function skipSeconds() { var s = root && root.state.prefs && Number(root.state.prefs.skip); return s || DEFAULT_SKIP_SECONDS; }
  function skip(d) {
    var c = design(); if (!c || !c.state.player) return;
    if (c.state.player.live) { if (typeof c.stepCh === 'function') c.stepCh(d); return; }
    if (!isMobileRoot && typeof c.skip === 'function') return c.skip(d);
    seekTo(position() + d * skipSeconds());
  }
  function togglePlay() { var c = design(); if (!c || !c.state.player) return; var patch = { paused: !c.state.paused }; if (!isMobileRoot) patch.lastMove = Date.now(); c.setState(patch); }
  function setRate(r) { var p = setPrefs({ speed: r }); applyPresentation(); emit('change', { speed: p.speed }); return p.speed; }
  function setAspect(id) { var p = setPrefs({ aspect: id }); applyPresentation(); emit('change', { aspect: p.aspect }); return p.aspect; }
  function cycleAspect() { var ids = (window.RelayPlayerPrefs ? window.RelayPlayerPrefs.ASPECTS : [{ id: 'fit' }, { id: 'fill' }, { id: 'stretch' }, { id: '16:9' }, { id: '4:3' }, { id: 'zoom' }]).map(function (a) { return a.id; }); var i = ids.indexOf(prefs().aspect); return setAspect(ids[(i + 1) % ids.length]); }
  function setBrightness(v) { var p = setPrefs({ brightness: v }); applyPresentation(); emit('change', { brightness: p.brightness }); return p.brightness; }
  function setVolume(v) { var p = setPrefs({ volume: v }); applyPresentation(); var c = design(); if (c && c.state.player && p.volume > 0 && c.state.muted) c.setState({ muted: false }); emit('change', { volume: p.volume }); return p.volume; }
  function toggleMute() { var c = design(); if (!c) return; var muted = !c.state.muted; c.setState({ muted: muted }); emit('change', { muted: muted }); }
  function setDeinterlace(mode) { var before = prefs().deinterlace; var p = setPrefs({ deinterlace: mode }); if (p.deinterlace !== before && video) restartKeepingPosition(); emit('change', { deinterlace: p.deinterlace }); return p.deinterlace; }
  function setLocked(on) { locked = !!on; if (!locked) { var c = root; if (c && !isMobileRoot) c.setState({ lastMove: Date.now(), now: Date.now() }); } emit('lock', locked); rerender(); }
  function sampleBitrate() {
    if (!video) return;
    var bytes = (video.webkitVideoDecodedByteCount || 0) + (video.webkitAudioDecodedByteCount || 0);
    if (!bytes) return;
    var now = Date.now();
    bytesSamples.push([now, bytes]);
    while (bytesSamples.length > 2 && now - bytesSamples[0][0] > BITRATE_WINDOW_MS) bytesSamples.shift();
  }
  function bitrateMbps() {
    if (bytesSamples.length < 2) return 0;
    var a = bytesSamples[0], b = bytesSamples[bytesSamples.length - 1], dt = (b[0] - a[0]) / 1000;
    return dt > 0.5 ? Math.round((b[1] - a[1]) * 8 / dt / 1e6 * 10) / 10 : 0;
  }
  function info() {
    var c = root, p = c && c.state.player; if (!p) return null;
    var key = sourceKey(p), mi = key ? mediaInfo[key] : null;
    var quality = video && typeof video.getVideoPlaybackQuality === 'function' ? video.getVideoPlaybackQuality() : null;
    var buffered = 0;
    try { if (video && video.buffered && video.buffered.length) buffered = Math.max(0, video.buffered.end(video.buffered.length - 1) - video.currentTime); } catch (e) {}
    var ch = p.live && window.__relayLive ? null : null;
    var live = p.live ? liveDetails(p) : null;
    var audioList = tracks().audio, subList = tracks().subtitles;
    var currentAudio = audioList.find(function (t) { return t.current; }), currentSub = subList.find(function (t) { return t.current; });
    var pr = prefs();
    return {
      title: live ? live.title : p.title || '', source: live ? live.sub : p.sub || '', kind: p.live ? 'live' : p.kind || 'movie', live: !!p.live,
      engine: currentEngine, container: mi ? mi.container : '',
      width: video ? video.videoWidth || 0 : 0, height: video ? video.videoHeight || 0 : 0,
      videoCodec: mi && mi.video ? mi.video.codec + (mi.video.profile ? ' ' + mi.video.profile : '') : '', fps: mi && mi.video ? mi.video.fps || 0 : 0, interlaced: !!(mi && mi.video && mi.video.interlaced),
      audio: currentAudio ? currentAudio.label : audioList.length ? audioList[0].label : (mi && mi.audio && mi.audio[0] ? mi.audio[0].label : ''), audioCodec: mi && mi.audio && mi.audio[audioChoice[key] || 0] ? mi.audio[audioChoice[key] || 0].codec.toUpperCase() + (audioTag(mi.audio[audioChoice[key] || 0]) ? ' ' + audioTag(mi.audio[audioChoice[key] || 0]) : '') : '',
      subtitle: currentSub && currentSub.id !== 'off' ? currentSub.label : tr('p.opt.off', 'Off'), subtitleCount: Math.max(0, subList.length - 1),
      position: position(), duration: duration(), bufferedAhead: Math.round(buffered * 10) / 10, bitrateMbps: bitrateMbps(), nominalBitrateMbps: mi && mi.bitrate ? Math.round(mi.bitrate / 1e5) / 10 : 0,
      hdr: hdrOf(mi), hdrHint: mi ? '' : titleHdr(p), probed: !!mi, displayHdr: displayHdr(),
      colorTransfer: mi && mi.video ? mi.video.colorTransfer || '' : '', colorPrimaries: mi && mi.video ? mi.video.colorPrimaries || '' : '', bitDepth: mi && mi.video ? mi.video.bitDepth || 0 : 0,
      droppedFrames: quality ? quality.droppedVideoFrames : 0, totalFrames: quality ? quality.totalVideoFrames : 0,
      speed: p.live ? 1 : pr.speed, aspect: pr.aspect, brightness: pr.brightness, volume: pr.volume, muted: !!c.state.muted, deinterlace: pr.deinterlace, locked: locked,
      readyState: video ? video.readyState : 0, paused: !!c.state.paused, stream: video ? video.getAttribute('data-relay-stream') || '' : '',
    };
  }
  function liveDetails(p) {
    var L = window.__relayLive, c = root;
    var vals = c && c._pv ? null : null;
    var ch = null;
    try { ch = L && L.channels && L.channels.find(function (x) { return x.i === p.ch; }); } catch (e) {}
    return { title: p.title || (ch ? ch.now : tr('p.info.live', 'Live')), sub: p.sub || (ch ? ch.num + ' · ' + ch.name : '') };
  }
  function streamUrl() {
    var c = root, p = c && c.state.player; if (!p) return Promise.reject(new Error(tr('p.info.nothing', 'Nothing is playing.')));
    var shell = window.relayShell;
    if (shell && shell.media && typeof shell.media.streamUrl === 'function') {
      if (p.live) { var sid = window.__relayLive && window.__relayLive.registry ? window.__relayLive.registry[p.ch] : null; if (!sid) return Promise.reject(new Error(tr('pl.err.unknownChannel', 'Unknown channel.'))); return shell.media.streamUrl('live', sid); }
      return shell.media.streamUrl(p.kind === 'episode' ? 'series' : 'movie', p.sid, p.ext);
    }
    if (video) return Promise.resolve(video.getAttribute('data-relay-stream') || video.currentSrc || '');
    return Promise.reject(new Error(tr('pl.err.noUrl', 'No stream URL available.')));
  }
  function copyStreamUrl() {
    var ui = window.__relayPlayerUI, shell = window.relayShell;
    return streamUrl().then(function (url) {
      var write = shell && shell.clipboard && typeof shell.clipboard.writeText === 'function' ? shell.clipboard.writeText(url) : navigator.clipboard && navigator.clipboard.writeText ? navigator.clipboard.writeText(url) : Promise.reject(new Error(tr('pl.err.clipboard', 'Clipboard unavailable')));
      return Promise.resolve(write).then(function () { if (ui) ui.toast(tr('pl.copied', 'Stream URL copied (it contains your playlist credentials)')); });
    }).catch(function (err) { if (ui) ui.toast(tr('pl.copyFailed', 'Could not copy: {error}', { error: err.message })); });
  }

  // ---- online subtitles (SubSource, OpenSubtitles) ------------------------------------------------
  function base64ToBytes(b64) { var bin = atob(b64), out = new Uint8Array(bin.length); for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i); return out; }
  function shellRequest(req) {
    var shell = window.relayShell, cap = window.Capacitor;
    if (shell && shell.net && typeof shell.net.request === 'function') return shell.net.request(req);
    if (cap && typeof cap.isNativePlatform === 'function' && cap.isNativePlatform()) {
      var http = (cap.Plugins && cap.Plugins.CapacitorHttp) || (cap.registerPlugin && cap.registerPlugin('CapacitorHttp'));
      return http.request({ url: req.url, method: req.method || 'GET', headers: req.headers || {}, data: req.body, responseType: req.responseType === 'arraybuffer' ? 'arraybuffer' : 'text' }).then(function (r) {
        var headers = {}; Object.keys(r.headers || {}).forEach(function (k) { headers[k.toLowerCase()] = r.headers[k]; });
        var data = r.data;
        if (req.responseType === 'arraybuffer' && typeof data === 'string') data = base64ToBytes(data);
        if (req.responseType === 'json' && typeof data === 'string') { try { data = JSON.parse(data); } catch (e) {} }
        return { status: r.status, headers: headers, data: data };
      });
    }
    return fetch(req.url, { method: req.method || 'GET', headers: req.headers || {}, body: req.body }).then(function (r) {
      var headers = {}; r.headers.forEach(function (v, k) { headers[k.toLowerCase()] = v; });
      var body = req.responseType === 'arraybuffer' ? r.arrayBuffer().then(function (b) { return new Uint8Array(b); }) : req.responseType === 'json' ? r.text().then(function (t) { try { return JSON.parse(t); } catch (e) { return t; } }) : r.text();
      return body.then(function (data) { return { status: r.status, headers: headers, data: data }; });
    });
  }
  function config(name) { return window.__relayConfig && window.__relayConfig[name] || ''; }
  // Settings (shell/keys.js) first; player preferences and the build config as fallbacks.
  function apiKey(name, pref, configName) { var K = window.__relayKeys; return (K && K.get(name)) || prefs()[pref] || config(configName); }
  function openSubtitlesKey() { return apiKey('opensubtitles', 'osKey', 'openSubtitlesApiKey'); }
  function subSourceKey() { return apiKey('subsource', 'ssKey', 'subsourceApiKey'); }
  function openSubtitles() {
    var S = window.RelaySubtitles; if (!S) throw new Error('Subtitle module missing.');
    return S.createOpenSubtitles({ request: shellRequest, apiKey: openSubtitlesKey(), token: prefs().osToken });
  }
  function subSource() {
    var S = window.RelaySubtitles, SS = window.RelaySubSource; if (!S || !SS) throw new Error('Subtitle module missing.');
    return SS.createSubSource({ request: shellRequest, apiKey: subSourceKey(), srtToVtt: S.srtToVtt, languageName: S.languageName });
  }
  // IMDb id of what is playing (SubSource matches titles by it), via TMDB; '' when unknown.
  function imdbIdFor(p, q) {
    var T = window.__relayTmdb;
    if (!T || !T.available()) return Promise.resolve('');
    return T.details(p.kind === 'episode' ? 'series' : 'movie', 0, q.query, q.year).then(function (d) { return d && d.imdbId || ''; });
  }
  function titleQuery(p) {
    var m = /S(\d+),\s*E(\d+)/i.exec(p.sub || '');
    var title = String(p.title || '').replace(/\s*\(\d{4}\)\s*$/, '').trim();
    var year = (/\((\d{4})\)/.exec(p.title || '') || [])[1];
    if (p.kind === 'episode' && m) return { query: title, season: Number(m[1]), episode: Number(m[2]), type: 'episode', year: year };
    return { query: title, type: 'movie', year: year };
  }
  function fileHash(p) {
    var shell = window.relayShell, kind = p.kind === 'episode' ? 'series' : 'movie';
    if (shell && shell.media && typeof shell.media.hash === 'function') return Promise.resolve(shell.media.hash(kind, p.sid, p.ext));
    var S = window.RelaySubtitles;
    if (shell && typeof shell.streamUrl === 'function' && S) return S.computeHash({ request: shellRequest, url: shell.streamUrl(kind, p.sid, p.ext) });
    return Promise.resolve(null);
  }
  function searchSubtitles(options) {
    options = options || {};
    var c = root, p = c && c.state.player;
    if (!p) return Promise.reject(new Error(tr('p.info.nothing', 'Nothing is playing.')));
    if (p.live) return Promise.reject(new Error(tr('pl.err.onlineVod', 'Online subtitles are for movies and series.')));
    var hasSubSource = !!subSourceKey(), hasOpenSubtitles = !!openSubtitlesKey();
    if (!hasSubSource && !hasOpenSubtitles) return Promise.reject(new Error(tr('pl.err.needKey', 'Add a SubSource or OpenSubtitles API key in Player Settings ▸ Subtitles first.')));
    var q = titleQuery(p), languages = options.languages || String(prefs().osLang || 'en').split(/[,\s]+/).filter(Boolean);
    var sources = [], failures = [];
    // Each service on its own: one failing (quota, key) still leaves the other's results.
    function attempt(name, run) {
      return run().then(function (list) { sources.push(name); return list; }, function (err) { failures.push(name + ': ' + (err && err.message)); return []; });
    }
    var subsource = hasSubSource ? attempt('SubSource', function () {
      return imdbIdFor(p, q).then(function (imdbId) { return subSource().search(Object.assign({}, q, { imdbId: imdbId, languages: languages })); });
    }) : Promise.resolve([]);
    var hashed = null;
    var opensubs = hasOpenSubtitles ? attempt('OpenSubtitles', function () {
      return fileHash(p).catch(function () { return null; }).then(function (h) {
        hashed = h;
        var params = Object.assign({}, q, { languages: languages });
        if (h && h.hash) params.hash = h.hash;
        return openSubtitles().search(params).then(function (list) { return list.map(function (r) { return Object.assign({ provider: 'opensubtitles' }, r); }); });
      });
    }) : Promise.resolve([]);
    return Promise.all([subsource, opensubs]).then(function (lists) {
      if (!sources.length) throw new Error(failures.join(' · ') || tr('pl.err.searchFailed', 'Subtitle search failed.'));
      return { results: lists[0].concat(lists[1]), hashed: !!(hashed && hashed.hash), query: q, sources: sources, failures: failures };
    });
  }
  function applySubtitle(result) {
    var p = root && root.state.player, q = p ? titleQuery(p) : {}, client;
    try { client = result.provider === 'subsource' ? subSource() : openSubtitles(); } catch (err) { return Promise.reject(err); }
    var download = result.provider === 'subsource' ? client.download(result.id, { season: q.season, episode: q.episode }) : client.download(result.fileId);
    return download.then(function (vtt) {
      var id = addSubtitle({ label: result.release ? result.release + ' · ' + (result.languageName || result.language) : result.languageName, lang: result.language, vtt: vtt });
      return { id: id, cueCount: (String(vtt).match(/-->/g) || []).length };
    });
  }
  function loginSubtitles(user, pass) {
    var client;
    try { client = openSubtitles(); } catch (err) { return Promise.reject(err); }
    return client.login(user, pass).then(function (token) { setPrefs({ osToken: token, osUser: user }); return token; });
  }

  window.__relayPlayer = Object.freeze({
    video: function () { return video; }, current: function () { return currentKey; }, position: position, stop: stop, retry: retry,
    design: design, isLive: isLive, duration: duration, seekTo: seekTo, scrubPreview: scrubPreview, scrubCommit: scrubCommit, isBuffering: isBuffering, skip: skip, togglePlay: togglePlay, skipSeconds: skipSeconds,
    rate: function () { return isLive() ? 1 : prefs().speed; }, setRate: setRate,
    aspect: function () { return prefs().aspect; }, setAspect: setAspect, cycleAspect: cycleAspect,
    brightness: function () { return prefs().brightness; }, setBrightness: setBrightness,
    volume: function () { return prefs().volume; }, setVolume: setVolume, toggleMute: toggleMute,
    deinterlace: function () { return prefs().deinterlace; }, setDeinterlace: setDeinterlace,
    locked: function () { return locked; }, setLocked: setLocked,
    info: info, tracks: tracks, selectAudio: selectAudio, selectSubtitle: selectSubtitle, addSubtitle: addSubtitle,
    searchSubtitles: searchSubtitles, applySubtitle: applySubtitle, loginSubtitles: loginSubtitles,
    autoSubtitles: function () { var p = root && root.state.player; return p && !p.live ? autoSubs[sourceKey(p)] || null : null; },
    cast: cast, castPrompt: castPrompt, pictureInPicture: pictureInPicture, streamUrl: streamUrl, copyStreamUrl: copyStreamUrl,
    host: host, hostKind: hostKind, prefs: prefs, setPrefs: setPrefs, on: on, isMobile: function () { return isMobileRoot; },
  });
  if (window.relayShell) setInterval(tick, POLL_MS);
})();
