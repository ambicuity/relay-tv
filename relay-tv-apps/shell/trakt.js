// Trakt (trakt.tv) sync: sign in with the Device Code flow (the app is PKCE-only, so there is no client
// secret anywhere), scrobble playback (start / pause / stop), read resume points and mark titles watched.
// Requests go through the caller's `request` ({ url, method, headers, body } -> { status, data }) so every
// shell can use its own HTTP stack; tokens live in the caller's `store`. Access tokens last 7 days and are
// refreshed a day early; refresh tokens are single-use, so both are replaced (and saved) on every refresh.
// Tokens never appear in logs or error messages.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RelayTrakt = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  var API = 'https://api.trakt.tv';
  var DAY = 24 * 60 * 60 * 1000;
  var REFRESH_MARGIN = DAY; // refresh when the access token expires within this window
  var DEFAULT_TOKEN_LIFE = 7 * DAY;
  var PAUSE_THROTTLE = 30 * 1000; // identical pauses for the same item within this window are dropped
  var SLOW_DOWN = 5; // seconds added to the poll interval on 429
  var DEFAULT_INTERVAL = 5;
  var MAX_POLL_FAILURES = 3; // consecutive network/5xx failures tolerated while polling
  var ACTIONS = { start: true, pause: true, stop: true };

  function defaultSleep(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }
  function list(v) { return Array.isArray(v) ? v : []; }
  function parse(data) {
    if (typeof data !== 'string') return data;
    try { return JSON.parse(data); } catch (e) { return data; }
  }
  function ok(status) { return status >= 200 && status < 300; }
  function signedOutError() {
    var e = new Error('Your Trakt sign-in has expired. Sign in again in Settings.');
    e.code = 'signed-out';
    return e;
  }
  // Never echo response bodies: they can carry tokens.
  function httpError(status) {
    if (status === 401 || status === 403) return new Error('Trakt refused the request (' + status + '). Try signing in again.');
    if (status === 404) return new Error('Trakt could not find that title.');
    if (status === 420) return new Error('Your Trakt account limit was reached (upgrade to Trakt VIP or remove items).');
    if (status === 429) return new Error('Too many Trakt requests. Try again shortly.');
    if (status >= 500) return new Error('Trakt is having trouble right now (' + status + '). Try again later.');
    return new Error('Trakt answered ' + status + '.');
  }
  function num(v) { var n = Number(v); return isFinite(n) && v !== null && v !== '' ? n : undefined; }

  // ---- request bodies --------------------------------------------------------------------------------
  // Ids when any are known (every known one), else title + year so Trakt can match by name.
  function media(item) {
    var ids = {}, tmdb = num(item.tmdbId), imdb = item.imdbId ? String(item.imdbId) : '';
    if (tmdb !== undefined) ids.tmdb = tmdb;
    if (imdb) ids.imdb = imdb;
    if (Object.keys(ids).length) return { ids: ids };
    if (!item.title) throw new Error('Trakt needs a title or an id for this item.');
    var out = { title: String(item.title) }, year = num(item.year);
    if (year !== undefined) out.year = year;
    return out;
  }
  function episodeNumbers(item) {
    var season = num(item.season), number = num(item.episode);
    if (season === undefined || number === undefined) throw new Error('Trakt needs the season and episode number.');
    return { season: season, number: number };
  }
  function checkKind(item) {
    if (!item || (item.kind !== 'movie' && item.kind !== 'episode')) throw new Error('Trakt items must be a movie or an episode.');
  }
  /** item: { kind: 'movie'|'episode', tmdbId?, imdbId?, title, year?, season?, episode? } (show fields for episodes). */
  function scrobbleBody(item, progress) {
    checkKind(item);
    var p = Number(progress);
    p = isFinite(p) ? Math.min(100, Math.max(0, p)) : 0;
    if (item.kind === 'movie') return { movie: media(item), progress: p };
    return { show: media(item), episode: episodeNumbers(item), progress: p };
  }
  function historyBody(item, watchedAt) {
    checkKind(item);
    if (item.kind === 'movie') return { movies: [Object.assign(media(item), { watched_at: watchedAt })] };
    var ep = episodeNumbers(item);
    return { shows: [Object.assign(media(item), { seasons: [{ number: ep.season, episodes: [{ number: ep.number, watched_at: watchedAt }] }] })] };
  }
  function itemKey(item) {
    return [item.kind, item.tmdbId || '', item.imdbId || '', item.title || '', item.year || '', item.season || '', item.episode || ''].join('|');
  }

  // ---- responses -------------------------------------------------------------------------------------
  function ids(v) {
    v = v || {};
    return { tmdb: v.tmdb != null ? v.tmdb : null, imdb: v.imdb != null ? v.imdb : null, trakt: v.trakt != null ? v.trakt : null };
  }
  function playbackRow(r) {
    if (!r || typeof r !== 'object') return null;
    var base = { progress: Number(r.progress) || 0, pausedAt: Date.parse(r.paused_at) || 0 };
    if (r.type === 'movie' && r.movie) {
      return Object.assign({ kind: 'movie' }, base, { title: r.movie.title || '', year: r.movie.year != null ? r.movie.year : null, ids: ids(r.movie.ids) });
    }
    if (r.type === 'episode' && r.episode && r.show) {
      return Object.assign({ kind: 'episode' }, base, { title: r.show.title || '', year: r.show.year != null ? r.show.year : null,
        season: r.episode.season, episode: r.episode.number, episodeTitle: r.episode.title || '', ids: ids(r.show.ids) });
    }
    return null;
  }

  function createTrakt(options) {
    options = options || {};
    var request = options.request, clientId = String(options.clientId || '').trim(), store = options.store || {};
    var now = options.now || function () { return Date.now(); };
    var sleep = options.sleep || defaultSleep;
    var tokens = null, loading = null, refreshing = null, profiling = null;
    var device = null; // { code, interval, expiresAt, cancelled, cancel, cancelled promise }
    var lastPause = null; // { key, at }

    function headers(accessToken) {
      var h = { 'Content-Type': 'application/json', 'trakt-api-version': '2', 'trakt-api-key': clientId };
      if (accessToken) h.Authorization = 'Bearer ' + accessToken;
      return h;
    }
    function send(method, path, body, accessToken) {
      var req = { url: API + path, method: method, headers: headers(accessToken) };
      if (body !== undefined) req.body = JSON.stringify(body);
      return Promise.resolve().then(function () { return request(req); }).then(function (res) {
        return { status: Number(res && res.status) || 0, data: parse(res && res.data) };
      });
    }

    // ---- tokens --------------------------------------------------------------------------------------
    function valid(t) { return !!(t && typeof t === 'object' && t.access_token && t.refresh_token); }
    function loadTokens() {
      if (!loading) {
        loading = Promise.resolve().then(function () { return store.load ? store.load() : null; })
          .then(function (t) { if (tokens === null) tokens = valid(t) ? t : null; })
          .catch(function (e) { console.warn('Trakt: could not read the saved sign-in.', e && e.message); });
      }
      return loading;
    }
    function persist(t) {
      return Promise.resolve().then(function () { return store.save ? store.save(t) : undefined; })
        .catch(function (e) { console.warn('Trakt: could not save the sign-in.', e && e.message); }); // memory copy still works
    }
    function adopt(data, username) {
      tokens = { access_token: String(data.access_token), refresh_token: String(data.refresh_token),
        expires_at: now() + (Number(data.expires_in) > 0 ? Number(data.expires_in) * 1000 : DEFAULT_TOKEN_LIFE),
        scope: data.scope || 'public', username: username || '' };
      return persist(tokens);
    }
    function forget() {
      tokens = null; profiling = null; lastPause = null;
      return persist(null);
    }
    // One refresh at a time: concurrent callers share the in-flight promise.
    function refresh() {
      if (refreshing) return refreshing;
      var current = tokens;
      if (!current) return Promise.reject(signedOutError());
      refreshing = send('POST', '/oauth/token', { refresh_token: current.refresh_token, client_id: clientId, grant_type: 'refresh_token' })
        .then(function (res) {
          if (ok(res.status) && res.data && res.data.access_token && res.data.refresh_token) return adopt(res.data, current.username);
          var grant = res.data && typeof res.data === 'object' && res.data.error === 'invalid_grant';
          if ((res.status === 400 || res.status === 401) && grant) return forget().then(function () { throw signedOutError(); });
          throw httpError(res.status);
        })
        .then(function () { refreshing = null; }, function (e) { refreshing = null; throw e; });
      return refreshing;
    }
    // Authenticated call: refresh a day before expiry; on 401 refresh once (unless someone else already did) and retry once.
    function authed(method, path, body) {
      return loadTokens().then(function () {
        if (!tokens) throw signedOutError();
        return tokens.expires_at - now() < REFRESH_MARGIN ? refresh() : null;
      }).then(function () {
        var used = tokens.access_token;
        return send(method, path, body, used).then(function (res) {
          if (res.status !== 401) return res;
          var renewed = tokens && tokens.access_token !== used ? Promise.resolve() : refresh();
          return renewed.then(function () {
            if (!tokens) throw signedOutError();
            return send(method, path, body, tokens.access_token);
          });
        });
      });
    }

    // ---- profile & status ----------------------------------------------------------------------------
    function fetchUsername() {
      if (tokens && tokens.username) return Promise.resolve(tokens.username);
      if (!profiling) {
        profiling = authed('GET', '/users/settings').then(function (res) {
          if (!ok(res.status)) throw httpError(res.status);
          var user = (res.data && res.data.user) || {};
          var name = String(user.username || user.name || '');
          if (tokens && name) { tokens = Object.assign({}, tokens, { username: name }); return persist(tokens).then(function () { return name; }); }
          return name;
        }).then(function (name) { return name; }, function (e) { profiling = null; throw e; }); // retry next time on failure
      }
      return profiling;
    }
    function snapshot(username) {
      return tokens ? { signedIn: true, username: username || tokens.username || '', expiresAt: tokens.expires_at } : { signedIn: false, username: '', expiresAt: 0 };
    }
    /** { signedIn, username, expiresAt }; never throws. */
    function status() {
      return loadTokens().then(function () {
        if (!tokens) return snapshot();
        return fetchUsername().then(snapshot, function () { return snapshot(''); });
      }).catch(function () { return snapshot(''); });
    }

    // ---- device code sign-in -------------------------------------------------------------------------
    function cancelSignIn() {
      if (device && !device.cancelled) { device.cancelled = true; device.cancel(); }
    }
    /** -> { userCode, verificationUrl, expiresAt, interval }; then call waitForSignIn(). */
    function beginSignIn() {
      if (!clientId) return Promise.reject(new Error('Trakt is not configured in this build.'));
      cancelSignIn();
      return send('POST', '/oauth/device/code', { client_id: clientId }).then(function (res) {
        var d = res.data;
        if (!ok(res.status) || !d || !d.device_code || !d.user_code) throw httpError(res.status);
        var session = { code: String(d.device_code), interval: Number(d.interval) > 0 ? Number(d.interval) : DEFAULT_INTERVAL,
          expiresAt: now() + (Number(d.expires_in) > 0 ? Number(d.expires_in) : 600) * 1000, cancelled: false };
        session.stopped = new Promise(function (resolve) { session.cancel = resolve; });
        device = session;
        return { userCode: String(d.user_code), verificationUrl: String(d.verification_url || 'https://auth.trakt.tv/activate'),
          expiresAt: session.expiresAt, interval: session.interval };
      });
    }
    var REASONS = {
      expired: 'The Trakt code expired. Start again to get a new one.',
      denied: 'Sign-in was declined on Trakt.',
      invalid: 'Trakt did not recognise this code. Start again.',
      cancelled: 'Sign-in was cancelled.',
      network: 'Could not reach Trakt. Check the connection and try again.',
    };
    function failure(reason, message) { return { ok: false, reason: reason, message: message || REASONS[reason] }; }
    /** Polls until authorised -> { ok: true, username } or { ok: false, reason, message }. */
    function waitForSignIn(opts) {
      var onTick = opts && opts.onTick, session = device, failures = 0;
      if (!session) return Promise.resolve(failure('invalid', 'Start Trakt sign-in first.'));
      function finish(result) { if (device === session) device = null; return result; }
      function step() {
        if (session.cancelled) return finish(failure('cancelled'));
        if (now() >= session.expiresAt) return finish(failure('expired'));
        return Promise.race([sleep(session.interval * 1000), session.stopped]).then(function () {
          if (session.cancelled) return finish(failure('cancelled'));
          return send('POST', '/oauth/device/token', { code: session.code, client_id: clientId })
            .then(handle, function () { return retry(); });
        });
      }
      function retry() {
        failures += 1;
        return failures >= MAX_POLL_FAILURES ? finish(failure('network')) : step();
      }
      function handle(res) {
        if (session.cancelled) return finish(failure('cancelled'));
        if (onTick) {
          try { onTick({ secondsLeft: Math.max(0, Math.round((session.expiresAt - now()) / 1000)), interval: session.interval }); }
          catch (e) { console.warn('Trakt: sign-in tick handler failed.', e && e.message); }
        }
        var s = res.status;
        if (ok(s) && res.data && res.data.access_token && res.data.refresh_token) {
          profiling = null; lastPause = null;
          return adopt(res.data, '').then(function () {
            device = device === session ? null : device;
            return fetchUsername().catch(function () { return ''; });
          }).then(function (username) { return { ok: true, username: username }; });
        }
        if (s === 400) { failures = 0; return step(); } // still waiting for the user
        if (s === 429) { failures = 0; session.interval += SLOW_DOWN; return step(); }
        if (s === 404) return finish(failure('invalid'));
        if (s === 409) return finish(failure('invalid', 'This Trakt code was already used. Start again.'));
        if (s === 410) return finish(failure('expired'));
        if (s === 418) return finish(failure('denied'));
        if (s >= 500 || s === 0) return retry();
        return finish(failure('invalid', httpError(s).message));
      }
      return step();
    }
    /** Clears the sign-in; revoking the token on Trakt is best-effort. */
    function signOut() {
      cancelSignIn();
      return loadTokens().then(function () {
        var t = tokens;
        return forget().then(function () {
          if (!t) return null;
          return send('POST', '/oauth/revoke', { token: t.access_token, client_id: clientId }).catch(function () { return null; });
        });
      }).then(function () { return { signedIn: false }; });
    }

    // ---- sync ----------------------------------------------------------------------------------------
    function skipWhenSignedOut(e) {
      if (e && e.code === 'signed-out') return { skipped: 'signed-out' };
      throw e;
    }
    /** action: 'start'|'pause'|'stop'; progress 0–100. */
    function scrobble(action, item, progress) {
      if (!ACTIONS[action]) return Promise.reject(new Error('Unknown Trakt scrobble action: ' + action));
      var body;
      try { body = scrobbleBody(item, progress); } catch (e) { return Promise.reject(e); }
      return loadTokens().then(function () {
        if (!tokens) return { skipped: 'signed-out' };
        var key = itemKey(item), at = now();
        if (action === 'pause') {
          if (lastPause && lastPause.key === key && at - lastPause.at < PAUSE_THROTTLE) return { skipped: 'throttled' };
          lastPause = { key: key, at: at };
        } else {
          lastPause = null;
        }
        return authed('POST', '/scrobble/' + action, body).then(function (res) {
          if (ok(res.status)) return { ok: true, action: action };
          if (res.status === 409 && action === 'stop') return { ok: true, action: action, alreadyScrobbled: true };
          throw httpError(res.status);
        });
      }).catch(skipWhenSignedOut);
    }
    /** Resume points for movies and episodes, newest first. */
    function playbackProgress() {
      return loadTokens().then(function () {
        if (!tokens) return [];
        return Promise.all([authed('GET', '/sync/playback/movies'), authed('GET', '/sync/playback/episodes')]).then(function (all) {
          return all.reduce(function (rows, res) {
            if (!ok(res.status)) throw httpError(res.status);
            return rows.concat(list(res.data).map(playbackRow).filter(Boolean));
          }, []).sort(function (a, b) { return b.pausedAt - a.pausedAt; });
        });
      }).catch(function (e) { if (e && e.code === 'signed-out') return []; throw e; });
    }
    /** watchedAt: ms, Date or ISO string (default now). */
    function markWatched(item, watchedAt) {
      var when = watchedAt == null ? now() : watchedAt, body;
      try {
        var date = new Date(typeof when === 'string' ? Date.parse(when) : Number(when));
        if (isNaN(date.getTime())) throw new Error('Trakt needs a valid watched date.');
        body = historyBody(item, date.toISOString());
      } catch (e) { return Promise.reject(e); }
      return loadTokens().then(function () {
        if (!tokens) return { skipped: 'signed-out' };
        return authed('POST', '/sync/history', body).then(function (res) {
          if (!ok(res.status)) throw httpError(res.status);
          return { ok: true, added: (res.data && res.data.added) || null };
        });
      }).catch(skipWhenSignedOut);
    }

    return Object.freeze({
      configured: function () { return !!clientId; },
      status: status, beginSignIn: beginSignIn, waitForSignIn: waitForSignIn, cancelSignIn: cancelSignIn, signOut: signOut,
      scrobble: scrobble, playbackProgress: playbackProgress, markWatched: markWatched,
    });
  }
  return Object.freeze({ createTrakt: createTrakt, scrobbleBody: scrobbleBody, historyBody: historyBody, API: API });
});
