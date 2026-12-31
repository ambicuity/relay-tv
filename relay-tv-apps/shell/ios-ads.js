// Ads on the iPhone, and the rating question. The rules are in shell/ios-ad-policy.js; RelayAdsPlugin.swift
// shows Google's ads. Relay Pro, which removes them, is shell/pro-store.js. The banner is a native view under the page: the page gives up its height (`--ix-ad`), so an ad
// never covers a button, a sheet or the picture. In a browser there is no plugin and none of this shows.
(function () {
  'use strict';
  var A = window.RelayAdPolicy, STATE_KEY = 'relay.ads.v1';
  var SETTLE_MS = 500, CHECK_MS = 600, OPEN_WAIT_MS = 5000, RETRY_MS = 60000, SESSION_KEY = 'relay.ads.session';
  var COVERS = '.rpf-root, #relay-onboarding, .relay-remote, .relay-pair, .relay-scan, .ixp-full, .ixb-root, .ixk-root';
  var C = window.Capacitor, hasPlugin = function (n) { return !!C && !!C.isNativePlatform && C.isNativePlatform() && C.isPluginAvailable(n); };
  var ads = hasPlugin('RelayAds') ? C.registerPlugin('RelayAds') : null, shop = hasPlugin('RelayPurchase') ? C.registerPlugin('RelayPurchase') : null;
  var c = null, state = A.parse(read(STATE_KEY)), canRequest = false, hasChoices = false, isStarting = false, isBusy = false, isWaiting = false, retryAt = 0;
  var isBannerOn = false, video = null, hadDetail = false, titles = 0, leftAt = 0, isUntouched = true;

  function read(key) { try { return localStorage.getItem(key); } catch (e) { return null; } }
  function write(key, value) { try { localStorage.setItem(key, value); } catch (e) { warn('could not save')(e); } }
  function warn(what) { return function (e) { console.warn('[relay-ads] ' + what, e && e.message); }; }
  function save(patch) { state = Object.freeze(Object.assign({}, state, patch)); write(STATE_KEY, JSON.stringify(state)); }
  function pro() { return window.__relayPro; }
  function redraw() { if (c) c.setState({}); }
  function version() { return String((window.__relayConfig || {}).version || ''); }
  function isKids() { var P = window.__relayProfiles; return !!P && P.isKids(); }
  function isServed() { return !!ads && A.isServed({ owned: pro().isOwned(), isKids: isKids(), state: state, now: Date.now() }); }
  function isCovered() { return !!document.querySelector(COVERS); }
  function isTyping() { var el = document.activeElement; return !!el && /^(INPUT|TEXTAREA)$/.test(el.tagName); }

  // ---- the banner ----------------------------------------------------------------------------------
  function makeRoom(height) {
    var root = document.documentElement;
    root.style.setProperty('--ix-ad', Math.max(0, Number(height) || 0) + 'px'); root.classList.toggle('ix-ads', height > 0);
  }
  function sync() {
    if (!ads) return;
    if (isServed() && !canRequest) start();
    var want = canRequest && isServed() && !isCovered() && !isTyping() && !document.hidden;
    if (want === isBannerOn) return;
    isBannerOn = want;
    if (want) ads.showBanner({ isDark: window.__relayIosOptions.isDark() }).catch(warn('no banner'));
    else { makeRoom(0); ads.hideBanner().catch(warn('banner')); }
  }
  /** Asks for consent where the law requires it, then starts Google's SDK. Waits for the first screen. */
  function start() { // not before the App Store has said whether this person paid
    if (isStarting || Date.now() < retryAt || !pro().isChecked() || !window.__relayLive || isCovered()) return;
    isStarting = true;
    ads.start().then(function (r) {
      canRequest = !!(r && r.canRequest); hasChoices = !!(r && r.hasChoices);
      if (!canRequest) again(); // offline, or refused
      sync(); redraw();
      if (canRequest && isUntouched && A.onOpen(state, Infinity, Date.now())) full('open', OPEN_WAIT_MS);
    }, function (e) { warn('ads did not start')(e); again(); });
  }
  function again() { isStarting = false; retryAt = Date.now() + RETRY_MS; }

  // ---- full-screen ads -----------------------------------------------------------------------------
  /** Shows one if it is ready within `wait`; a late one is kept for the next pause. */
  function full(kind, wait) {
    if (isBusy || pro().isBuying() || !canRequest || !isServed() || isCovered() || c.state.player) return Promise.resolve(false);
    isBusy = true; isWaiting = !!wait;
    return ads.showFull({ kind: kind, wait: wait || 0 }).then(function (r) { return !!(r && r.shown); }, function (e) { warn(kind)(e); return false; })
      .then(function (shown) { isBusy = false; isWaiting = false; return shown; });
  }
  /** Whoever starts doing something no longer waits for an opening ad. */
  function moveOn() { isUntouched = false; if (isWaiting) { isWaiting = false; ads.cancelFull().catch(warn('open')); } }
  function videoClosed(watched) {
    if (A.isGoodVideo(watched)) save({ goodVideos: state.goodVideos + 1 });
    if (c.state.player) return;
    if (shop && A.isGoodVideo(watched) && !isKids() && A.canAskRating(state, version(), Date.now())) { save({ ratedAt: Date.now(), ratedVersion: version(), goodVideos: 0 }); shop.askRating().catch(warn('rating')); return; }
    if (A.afterVideo(state, watched, Date.now())) full('break');
  }
  function titleClosed() {
    if (c.state.player || c.state.detail) return;
    titles += 1;
    if (A.afterTitles(state, titles, Date.now())) full('break').then(function (shown) { if (shown) titles = 0; });
  }
  /** Called on every redraw: notices when a video or a title page was left. */
  function watch(design) {
    c = design;
    var isPlaying = !!c.state.player, hasDetail = !!c.state.detail;
    if (isPlaying && !video) { video = { at: Date.now() }; moveOn(); }
    if (!isPlaying && video) { var watched = Date.now() - video.at; video = null; setTimeout(function () { videoClosed(watched); }, SETTLE_MS); }
    else if (hadDetail && !hasDetail && !isPlaying) setTimeout(titleClosed, SETTLE_MS);
    hadDetail = hasDetail;
    Promise.resolve().then(sync);
  }

  // ---- settings ------------------------------------------------------------------------------------
  function earn() {
    if (isBusy) return; isBusy = true;
    ads.showRewarded().then(function (r) { if (r && r.earned) { save({ freeUntil: Date.now() + A.FREE_FOR }); sync(); redraw(); c.toastMsg('No ads for one hour'); } },
      function () { c.toastMsg('No video is available right now'); }).then(function () { isBusy = false; });
  }

  /** The group at the top of Settings; none without the App Store or in a children's profile. */
  function group(link) {
    var looks = link('Themes and icons', 'palette', function () { window.__relayProPicker.open(); });
    if (!shop) return [{ title: 'Look', rows: [looks] }];
    if (isKids()) return [];
    if (pro().isOwned()) return [{ title: 'Relay Pro', rows: [link('Relay Pro', 'circle-check', pro().openPage, { value: 'Active' }), looks] }];
    var rows = [link('Get Relay Pro', 'sparkles', pro().openPage, { value: pro().price(), hint: 'No ads, every theme and icon. One payment.' }), looks];
    if (canRequest && isServed()) rows.push(link('One hour without ads', 'timer', earn, { hint: 'Watch a short video' }));
    rows.push(link('Restore purchase', 'rotate-ccw', pro().restoreHere));
    if (hasChoices) rows.push(link('Ad privacy choices', 'shield-check', function () { ads.showChoices().then(function () { if (!canRequest) { retryAt = 0; sync(); } }, function () { c.toastMsg('Not available right now'); }); }));
    var free = A.isFree(state, Date.now()) ? Math.ceil((state.freeUntil - Date.now()) / 60000) : 0;
    return [{ title: 'Relay Pro', footer: free ? 'No ads for another ' + free + (free === 1 ? ' minute.' : ' minutes.') : '', rows: rows }];
  }

  // Before anything is drawn: whether there is a shop decides what is locked.
  pro().onChange(function () { if (c) { sync(); redraw(); } });
  function setupPro() {
    pro().setup({
      shop: shop, hasAds: true, isMac: false, ui: { icon: window.__relayIosUI.icon, leave: window.__relayIosMotion.leave, isOff: window.__relayIosMotion.isOff },
      tell: function (m) { c.toastMsg(m); }, alert: function (title, message) { c.confirm(title, message, 'OK', function () {}); }, opened: sync, closed: sync, looks: window.__relayIosOptions.looks(shop),
    });
  }

  function install(design) {
    c = design;
    // Switching profiles reloads the page: that is not a new start, and brings no opening ad.
    if (sessionStorage.getItem(SESSION_KEY)) isUntouched = false;
    else { sessionStorage.setItem(SESSION_KEY, '1'); save({ launches: state.launches + 1, firstAt: state.firstAt || Date.now() }); }
    setupPro();
    if (!ads) return;
    ads.hideBanner().catch(warn('banner')); // one left from before a reload
    ads.addListener('banner', function (e) { makeRoom(isBannerOn && e ? e.height : 0); });
    // Noted as it appears: whoever leaves the app during an ad must not meet another one at once.
    ads.addListener('shown', function () { save({ fullAt: Date.now() }); });
    document.addEventListener('pointerdown', moveOn, true);
    setInterval(sync, CHECK_MS); // screens outside the page's own state: profiles, first run, the keyboard
    if (C.isPluginAvailable('App')) C.registerPlugin('App').addListener('appStateChange', function (s) {
      if (!s) return;
      if (!s.isActive) { if (!isBusy && !pro().isBuying()) leftAt = Date.now(); return; } // an ad of ours or Apple's payment sheet also covers the app
      var away = leftAt ? Date.now() - leftAt : 0; leftAt = 0; pro().check();
      if (A.onOpen(state, away, Date.now())) full('open');
    });
  }
  window.__relayIosAds = Object.freeze({ install: install, watch: watch, group: group });
})();
