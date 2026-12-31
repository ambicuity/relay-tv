// Ads on the iPhone, the one-time purchase that removes them, and the rating question. The rules are in
// shell/ios-ad-policy.js; RelayAdsPlugin.swift shows Google's ads and RelayPurchasePlugin.swift talks to the
// App Store. The banner is a native view under the page: the page gives up its height (`--ix-ad`), so an ad
// never covers a button, a sheet or the picture. In a browser there is no plugin and none of this shows.
(function () {
  'use strict';
  var A = window.RelayAdPolicy, STATE_KEY = 'relay.ads.v1', OWNED_KEY = 'relay.adfree.v1';
  var SETTLE_MS = 500, CHECK_MS = 600, OPEN_WAIT_MS = 5000, RETRY_MS = 60000, PRICE_WAIT_MS = 12000, SESSION_KEY = 'relay.ads.session';
  var COVERS = '.rpf-root, #relay-onboarding, .relay-remote, .relay-pair, .relay-scan, .ixp-full, .ixb-root';
  var C = window.Capacitor, hasPlugin = function (n) { return !!C && !!C.isNativePlatform && C.isNativePlatform() && C.isPluginAvailable(n); };
  var ads = hasPlugin('RelayAds') ? C.registerPlugin('RelayAds') : null, shop = hasPlugin('RelayPurchase') ? C.registerPlugin('RelayPurchase') : null;
  var c = null, state = A.parse(read(STATE_KEY)), owned = read(OWNED_KEY) === '1', price = '', canRequest = false, hasChoices = false, isChecked = !shop, isStarting = false, isBusy = false, isBuying = false, isPricing = false, isWaiting = false, retryAt = 0, purchases = 0;
  var isBannerOn = false, video = null, hadDetail = false, titles = 0, leftAt = 0, isUntouched = true;

  function read(key) { try { return localStorage.getItem(key); } catch (e) { return null; } }
  function write(key, value) { try { localStorage.setItem(key, value); } catch (e) { warn('could not save')(e); } }
  function warn(what) { return function (e) { console.warn('[relay-ads] ' + what, e && e.message); }; }
  function save(patch) { state = Object.freeze(Object.assign({}, state, patch)); write(STATE_KEY, JSON.stringify(state)); }
  function redraw() { if (c) c.setState({}); window.__relayIosPaywall.update(); }
  function version() { return String((window.__relayConfig || {}).version || ''); }
  function isKids() { var P = window.__relayProfiles; return !!P && P.isKids(); }
  function isServed() { return !!ads && A.isServed({ owned: owned, isKids: isKids(), state: state, now: Date.now() }); }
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
    if (isStarting || Date.now() < retryAt || !isChecked || !window.__relayLive || isCovered()) return;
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
    if (isBusy || isBuying || !canRequest || !isServed() || isCovered() || c.state.player) return Promise.resolve(false);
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

  // ---- the purchase --------------------------------------------------------------------------------
  function own(isOwned) { if (owned === isOwned) return; owned = isOwned; write(OWNED_KEY, owned ? '1' : '0'); sync(); if (owned || price) redraw(); else loadPrice(); }
  function took(r) { if (r && typeof r.owned === 'boolean') own(r.owned); if (r && r.price) price = String(r.price); return r || {}; }
  function check() {
    if (!shop) return Promise.resolve();
    var before = purchases; // an answer from before a purchase must not take it back
    return shop.status().then(function (r) { if (before === purchases) took(r); }).catch(warn('App Store')).then(function () { isChecked = true; redraw(); if (!owned && !price) return loadPrice(); });
  }
  /** Asks for the price; the page may offer to try again once this gives up. */
  function loadPrice() {
    if (isPricing) return Promise.resolve();
    isPricing = true; redraw();
    var late = new Promise(function (resolve) { setTimeout(resolve, PRICE_WAIT_MS); });
    return Promise.race([shop.price().then(took).then(redraw), late]).catch(warn('price')).then(function () { isPricing = false; redraw(); });
  }
  function buy() {
    if (isBuying) return Promise.resolve({});
    isBuying = true;
    var over = function () { isBuying = false; };
    var answer = shop.buy().then(function (r) { if (r && r.owned) purchases += 1; return took(r); }); answer.then(over, over);
    return answer;
  }
  function restore() { return shop.restore().then(function (r) { if (r && r.owned) purchases += 1; return took(r); }); }
  function restoreHere() { restore().then(function (r) { if (!r.isCancelled) c.toastMsg(r.owned ? 'Purchase restored' : 'No earlier purchase found'); }, function (e) { c.confirm('Couldn’t restore', (e && e.message) || 'Try again later.', 'OK', function () {}); }); }
  /** The page about the purchase (shell/ios-paywall.js): sells it, or shows that it is active. */
  function openPage() {
    window.__relayIosPaywall.open({ price: function () { return price; }, isPricing: function () { return isPricing; }, loadPrice: loadPrice, isOwned: function () { return owned; }, buy: buy, restore: restore, tell: function (m) { c.toastMsg(m); }, closed: sync });
    sync();
  }
  function earn() {
    if (isBusy) return; isBusy = true;
    ads.showRewarded().then(function (r) { if (r && r.earned) { save({ freeUntil: Date.now() + A.FREE_FOR }); sync(); redraw(); c.toastMsg('No ads for one hour'); } },
      function () { c.toastMsg('No video is available right now'); }).then(function () { isBusy = false; });
  }

  /** The group at the top of Settings; none without the App Store or in a children's profile. */
  function group(link) {
    if (!shop || isKids()) return [];
    if (owned) return [{ title: 'Relay TV without ads', rows: [link('Ads removed', 'circle-check', openPage, { value: 'Active' })] }];
    var rows = [link('Remove ads', 'sparkles', openPage, { value: price, hint: 'One payment, no subscription' })];
    if (canRequest && isServed()) rows.push(link('One hour without ads', 'timer', earn, { hint: 'Watch a short video' }));
    rows.push(link('Restore purchase', 'rotate-ccw', restoreHere));
    if (hasChoices) rows.push(link('Ad privacy choices', 'shield-check', function () { ads.showChoices().then(function () { if (!canRequest) { retryAt = 0; sync(); } }, function () { c.toastMsg('Not available right now'); }); }));
    var free = A.isFree(state, Date.now()) ? Math.ceil((state.freeUntil - Date.now()) / 60000) : 0;
    return [{ title: 'Relay TV without ads', footer: free ? 'No ads for another ' + free + (free === 1 ? ' minute.' : ' minutes.') : '', rows: rows }];
  }

  function install(design) {
    c = design;
    // Switching profiles reloads the page: that is not a new start, and brings no opening ad.
    if (sessionStorage.getItem(SESSION_KEY)) isUntouched = false;
    else { sessionStorage.setItem(SESSION_KEY, '1'); save({ launches: state.launches + 1, firstAt: state.firstAt || Date.now() }); }
    if (shop) { shop.addListener('owned', function (r) { purchases += 1; took(r); }); check(); }
    if (!ads) return;
    ads.hideBanner().catch(warn('banner')); // one left from before a reload
    ads.addListener('banner', function (e) { makeRoom(isBannerOn && e ? e.height : 0); });
    // Noted as it appears: whoever leaves the app during an ad must not meet another one at once.
    ads.addListener('shown', function () { save({ fullAt: Date.now() }); });
    document.addEventListener('pointerdown', moveOn, true);
    setInterval(sync, CHECK_MS); // screens outside the page's own state: profiles, first run, the keyboard
    if (C.isPluginAvailable('App')) C.registerPlugin('App').addListener('appStateChange', function (s) {
      if (!s) return;
      if (!s.isActive) { if (!isBusy && !isBuying) leftAt = Date.now(); return; } // an ad of ours or Apple's payment sheet also covers the app
      var away = leftAt ? Date.now() - leftAt : 0; leftAt = 0; check();
      if (A.onOpen(state, away, Date.now())) full('open');
    });
  }
  window.__relayIosAds = Object.freeze({ install: install, watch: watch, group: group });
})();
