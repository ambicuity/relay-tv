// Opt-in crash and playback-error reports. Off by default. When the user turns it on (Settings ▸
// General ▸ Diagnostics) the shell keeps the last errors it sees — uncaught script errors,
// unhandled promise rejections and media errors from the player — in a small local log. Every
// entry is scrubbed before it is stored: stream paths (which carry the provider username and
// password), query strings, e-mail addresses and long tokens are removed. The user can read the
// log in the app, export it as a text file, or — only when a report endpoint is configured in
// window.__relayConfig.errorReportUrl — send it. Nothing is ever sent automatically.
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else { root.RelayErrorReports = api; api.install(); }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var PREF = 'relay.error-reports.enabled';
  var STORE = 'relay.error-reports.v1';
  var MAX_ENTRIES = 100, MAX_TEXT = 500;
  var MEDIA_ERRORS = { 1: 'Playback aborted', 2: 'Network error while streaming', 3: 'The stream could not be decoded', 4: 'The stream format is not supported' };

  /** Removes credentials and personal data from a message. */
  function scrub(text) {
    return String(text === undefined || text === null ? '' : text)
      // Xtream stream paths: /live|movie|series/<user>/<pass>/<id>.<ext>
      .replace(/\/(live|movie|series|timeshift)\/[^/\s]+\/[^/\s]+\//gi, '/$1/[redacted]/[redacted]/')
      .replace(/([?&](username|password|user|pass|token|key|api_?key|x-plex-token)=)[^&\s#]*/gi, '$1[redacted]')
      .replace(/(https?:\/\/)[^/\s:@]+:[^/\s@]+@/gi, '$1[redacted]@')
      .replace(/\?[^\s#"')]*/g, '?[query]')
      .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email]')
      .replace(/\b[A-Za-z0-9_-]{32,}\b/g, '[token]')
      .slice(0, MAX_TEXT);
  }
  function entry(kind, message, detail, nowMs) {
    return { at: nowMs, kind: String(kind || 'error').slice(0, 24), message: scrub(message), detail: scrub(detail || '') };
  }

  /** The log over a { load(), save(list) } backend; `enabled()` gates every write. */
  function createReports(options) {
    var backend = options.store, isEnabled = options.enabled, now = options.now || Date.now;
    function list() { var v = backend.load(); return Array.isArray(v) ? v.slice() : []; }
    function record(kind, message, detail) {
      if (!isEnabled()) return null;
      var e = entry(kind, message, detail, now());
      var prev = list(), last = prev[prev.length - 1];
      // The same error repeating (a retry loop) counts up instead of flooding the log.
      if (last && last.kind === e.kind && last.message === e.message && e.at - last.at < 60000) {
        backend.save(prev.slice(0, -1).concat([Object.assign({}, last, { at: e.at, count: (last.count || 1) + 1 })]));
        return last;
      }
      backend.save(prev.concat([e]).slice(-MAX_ENTRIES));
      return e;
    }
    function clear() { backend.save([]); }
    function report(meta) {
      var lines = ['Relay TV diagnostic report', 'Created: ' + new Date(now()).toISOString()];
      Object.keys(meta || {}).forEach(function (k) { lines.push(k + ': ' + scrub(meta[k])); });
      lines.push('');
      list().forEach(function (e) { lines.push(new Date(e.at).toISOString() + ' [' + e.kind + '] ' + e.message + (e.count > 1 ? ' (×' + e.count + ')' : '') + (e.detail ? '\n    ' + e.detail.replace(/\n/g, '\n    ') : '')); });
      if (!list().length) lines.push('No errors recorded.');
      return lines.join('\n');
    }
    function send(url, meta, fetchImpl) {
      if (!isEnabled()) return Promise.reject(new Error('Turn on error reports first.'));
      if (!/^https:\/\//i.test(String(url || ''))) return Promise.reject(new Error('No report address is configured in this build. Export the report and send it to support instead.'));
      return fetchImpl(url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: report(meta) }).then(function (r) {
        if (!r || !r.ok) throw new Error('The report server answered ' + (r && r.status) + '.');
        return true;
      });
    }
    return Object.freeze({ list: list, record: record, clear: clear, report: report, send: send });
  }

  // ---- app wiring ------------------------------------------------------------------------------
  function readList() { try { var v = JSON.parse(localStorage.getItem(STORE) || '[]'); return Array.isArray(v) ? v : []; } catch (e) { return []; } }
  function enabled() { try { return localStorage.getItem(PREF) === '1'; } catch (e) { return false; } }
  function meta() {
    var shell = window.relayShell, L = window.__relayLive;
    return { App: 'Relay TV ' + ((window.__relayConfig && window.__relayConfig.version) || ''), Platform: (shell && shell.kind) || (window.Capacitor ? 'capacitor' : 'browser'), 'User agent': navigator.userAgent, Library: L && L.countsLine || 'not connected' };
  }
  function exportFile(text) {
    if (window.__relayShareFile) return window.__relayShareFile('relay-tv-diagnostics.txt', text, 'text/plain'); // iPhone (shell/ios-ui.js)
    var blob = new Blob([text], { type: 'text/plain' }), a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = 'relay-tv-diagnostics-' + new Date().toISOString().slice(0, 10) + '.txt';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000);
  }

  function install() {
    if (typeof window === 'undefined' || typeof localStorage === 'undefined' || window.__relayErrorReports) return;
    var listeners = [];
    var reports = createReports({
      enabled: enabled,
      store: { load: readList, save: function (list) { try { localStorage.setItem(STORE, JSON.stringify(list)); } catch (e) { /* full: drop */ } listeners.forEach(function (fn) { try { fn(); } catch (e) {} }); } },
    });
    window.addEventListener('error', function (e) {
      if (e && e.target && e.target !== window && (e.target.tagName === 'IMG' || e.target.tagName === 'SCRIPT')) return; // resource loads: artwork misses are expected
      reports.record('crash', e && e.message || 'Script error', e && e.filename ? e.filename.replace(/^.*\//, '') + ':' + e.lineno + ':' + e.colno + (e.error && e.error.stack ? '\n' + e.error.stack : '') : '');
    }, true);
    window.addEventListener('unhandledrejection', function (e) { var r = e && e.reason; reports.record('crash', 'Unhandled: ' + (r && r.message || String(r)), r && r.stack || ''); });
    // Player: media errors from whichever <video> the engine mounts.
    var watched = typeof WeakSet === 'function' ? new WeakSet() : null;
    var hook = setInterval(function () {
      var P = window.__relayPlayer;
      if (!P || typeof P.on !== 'function') return;
      clearInterval(hook);
      P.on('source', function (video) {
        if (!video || (watched && watched.has(video))) return;
        if (watched) watched.add(video);
        video.addEventListener('error', function () {
          var err = video.error, cur = typeof P.current === 'function' ? P.current() : '';
          reports.record('playback', MEDIA_ERRORS[err && err.code] || 'Playback failed', (err && err.message ? err.message + ' · ' : '') + (cur ? 'item ' + cur : ''));
        });
      });
    }, 500);
    window.__relayErrorReports = Object.freeze({
      enabled: enabled,
      setEnabled: function (on) { try { localStorage.setItem(PREF, on ? '1' : '0'); if (!on) localStorage.removeItem(STORE); } catch (e) {} listeners.forEach(function (fn) { try { fn(); } catch (e) {} }); },
      list: reports.list, record: reports.record, clear: function () { reports.clear(); },
      report: function () { return reports.report(meta()); },
      exportFile: function () { return exportFile(reports.report(meta())); },
      canSend: function () { return /^https:\/\//i.test(String(window.__relayConfig && window.__relayConfig.errorReportUrl || '')); },
      send: function () { return reports.send(window.__relayConfig && window.__relayConfig.errorReportUrl, meta(), fetch.bind(window)); },
      onChange: function (fn) { listeners.push(fn); },
    });
  }

  return { install: install, createReports: createReports, scrub: scrub, MAX_ENTRIES: MAX_ENTRIES };
});
