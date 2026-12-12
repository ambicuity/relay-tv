// Provider account state shown across the app (sidebar alert, Settings, player errors). Asks the
// provider at launch, every 15 minutes and after a stream fails; when the provider cannot be reached
// the expiry date saved with the catalog still tells an expired trial apart.
(function () {
  'use strict';
  var CHECK_EVERY_MS = 15 * 60 * 1000;
  var MIN_GAP_MS = 20 * 1000;
  var state = { status: '', expires: null, trial: false, checkedAt: 0, error: '' };
  var listeners = [], pending = null;

  function saved() { var live = window.__relayLive; return live && live.account || {}; }
  function expiresAt() { return state.expires || saved().expires || null; }
  // Expired when the provider says so, or when the known expiry date has passed.
  function isExpired(now) {
    if (/^expired$/i.test(state.status)) return true;
    var at = expiresAt();
    return !!at && at <= (now || Date.now());
  }
  function problem() {
    if (isExpired()) return 'expired';
    if (state.status && !/^active$/i.test(state.status)) return 'inactive';
    return '';
  }
  function when(ms) { return new Date(ms).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); }
  // One sentence for tooltips, badges and error messages; '' while the account is fine.
  function message() {
    var kind = problem(), at = expiresAt(), label = state.trial || saved().trial ? 'trial' : 'account';
    if (kind === 'expired') return 'Your provider ' + label + ' expired' + (at ? ' on ' + when(at) : '') + '. Renew it with your provider, then refresh the playlist.';
    if (kind === 'inactive') return 'Your provider account is ' + state.status.toLowerCase() + '. Contact your provider, then refresh the playlist.';
    return '';
  }
  function emit() { listeners.slice().forEach(function (fn) { try { fn(snapshot()); } catch (e) { /* a listener must not break the others */ } }); }
  function snapshot() { return { status: state.status || (isExpired() ? 'Expired' : ''), expires: expiresAt(), trial: state.trial, expired: isExpired(), problem: problem(), message: message(), checkedAt: state.checkedAt, error: state.error }; }

  function refresh(force) {
    var shell = window.relayShell;
    if (!shell || !shell.provider || typeof shell.provider.account !== 'function' || !window.__relayLive) return Promise.resolve(snapshot());
    if (pending) return pending;
    if (!force && Date.now() - state.checkedAt < MIN_GAP_MS) return Promise.resolve(snapshot());
    pending = Promise.resolve().then(function () { return shell.provider.account(); }).then(function (a) {
      state = { status: String(a && a.status || ''), expires: a && a.expires || null, trial: !!(a && a.trial), checkedAt: Date.now(), error: '' };
    }).catch(function (err) {
      state = Object.assign({}, state, { checkedAt: Date.now(), error: err && err.message || 'The provider could not be reached.' });
    }).then(function () { pending = null; emit(); return snapshot(); });
    return pending;
  }
  function subscribe(fn) { listeners.push(fn); return function () { listeners = listeners.filter(function (x) { return x !== fn; }); }; }

  window.__relayAccount = Object.freeze({ get: snapshot, refresh: refresh, subscribe: subscribe, isExpired: isExpired, message: message });
  // The catalog loads during boot: check once it exists, then on a schedule.
  function start() {
    var tries = 0;
    var wait = setInterval(function () {
      if (!window.__relayLive && ++tries < 240) return;
      clearInterval(wait);
      if (window.__relayLive) { emit(); refresh(true); }
    }, 250);
    setInterval(function () { refresh(true); }, CHECK_EVERY_MS);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
