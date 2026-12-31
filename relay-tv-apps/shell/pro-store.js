// Relay Pro: the one-time purchase, for the iPhone (RelayPurchasePlugin.swift) and the Mac App Store app
// (desktop/purchase.cjs). Knows whether it is owned, asks for the price, buys and restores, and opens the page
// that sells it. Where the app has no shop (a browser, the Mac app from GitHub, Windows, Android) nothing is locked.
(function () {
  'use strict';
  var OWNED_KEY = 'relay.adfree.v1', PRICE_WAIT_MS = 12000;
  var shop = null, host = null, listeners = [], price = '', isReady = false, isChecked = false, isBuying = false, isPricing = false, purchases = 0;
  var owned = read() === '1';

  function read() { try { return localStorage.getItem(OWNED_KEY); } catch (e) { return null; } }
  function warn(what) { return function (e) { console.warn('[relay-pro] ' + what, e && e.message); }; }
  function changed() { listeners.slice().forEach(function (fn) { fn(); }); window.__relayProPage.update(); }
  function isKids() { var P = window.__relayProfiles; return !!P && P.isKids(); }

  function own(isOwned) {
    if (owned === isOwned) return;
    owned = isOwned; try { localStorage.setItem(OWNED_KEY, owned ? '1' : '0'); } catch (e) { warn('could not save')(e); }
    changed(); if (!owned && !price) loadPrice();
  }
  function took(r) { if (r && r.price) price = String(r.price); if (r && typeof r.owned === 'boolean') own(r.owned); return r || {}; }
  function check() {
    if (!shop) return Promise.resolve();
    var before = purchases; // an answer from before a purchase must not take it back
    return shop.status().then(function (r) { if (before === purchases) took(r); }).catch(warn('App Store')).then(function () { isChecked = true; changed(); if (!owned && !price) return loadPrice(); });
  }
  /** Asks for the price; the page may offer to try again once this gives up. */
  function loadPrice() {
    if (isPricing || !shop) return Promise.resolve();
    isPricing = true; changed();
    var late = new Promise(function (resolve) { setTimeout(resolve, PRICE_WAIT_MS); });
    return Promise.race([shop.price().then(took).then(changed), late]).catch(warn('price')).then(function () { isPricing = false; changed(); });
  }
  function counted(r) { if (r && r.owned) purchases += 1; return took(r); }
  function buy() {
    if (isBuying) return Promise.resolve({});
    isBuying = true;
    var over = function () { isBuying = false; }, answer = shop.buy().then(counted); answer.then(over, over);
    return answer;
  }
  function restore() { return shop.restore().then(counted); }
  function restoreHere() {
    restore().then(function (r) { if (!r.isCancelled) host.tell(r.owned ? 'Relay Pro restored' : 'No earlier purchase found'); }, function (e) { host.alert('Couldn’t restore', (e && e.message) || 'Try again later.'); });
  }
  /** Sells Relay Pro, or shows that it is active. */
  function openPage() {
    if (!shop || !host) return;
    if (isKids()) { host.tell('Relay Pro can be bought in a grown-up’s profile'); return; }
    window.__relayProPage.open({
      ui: host.ui, hasAds: host.hasAds, price: function () { return price; }, isPricing: function () { return isPricing; }, loadPrice: loadPrice, isOwned: function () { return owned; },
      buy: buy, restore: restore, tell: host.tell, closed: function () { if (host.closed) host.closed(); }, choose: function () { window.__relayProPicker.open(); },
    });
    if (host.opened) host.opened();
  }
  /** ui: icon, leave, isOff, className. tell(message), alert(title, message), closed, opened, hasAds. */
  function setup(options) { host = options; shop = options.shop || null; isReady = true; isChecked = !shop; if (shop) shop.addListener('owned', counted); changed(); return check(); }

  /** Escape closes a page and Tab stays on it. Returns what gives the focus back to where it was before. */
  function holdFocus(page, close) {
    var before = document.activeElement;
    page.addEventListener('keydown', function (e) {
      e.stopPropagation();
      if (e.key === 'Escape') { e.preventDefault(); return close(); }
      if (e.key !== 'Tab') return;
      var stops = Array.prototype.filter.call(page.querySelectorAll('button'), function (b) { return !b.disabled && b.offsetParent; }), at = stops.indexOf(document.activeElement), next = at < 0 ? (e.shiftKey ? -1 : 0) : at + (e.shiftKey ? -1 : 1);
      e.preventDefault(); if (stops.length) stops[(next + stops.length) % stops.length].focus();
    });
    return function () { if (before && before.isConnected && before.focus) before.focus({ preventScroll: true }); };
  }

  window.__relayPro = Object.freeze({ holdFocus: holdFocus,
    setup: setup, check: check, openPage: openPage, restoreHere: restoreHere, onChange: function (fn) { listeners.push(fn); }, host: function () { return host; },
    hasShop: function () { return !!shop; }, isOwned: function () { return owned; }, isChecked: function () { return isChecked; }, isBuying: function () { return isBuying; }, price: function () { return price; },
    /** Themes and icons may be used: bought, or there is no shop here that could sell them. */
    isUnlocked: function () { return owned || (isReady && !shop); },
  });
})();
