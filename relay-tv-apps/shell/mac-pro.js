// Relay Pro in the Mac App Store version: its rows in Settings, and which looks are locked. The purchase is
// shell/pro-store.js with desktop/purchase.cjs behind it. Other versions of the desktop app have no shop: this
// file does nothing there and every theme stays free.
(function () {
  'use strict';
  var shop = window.relayShell && window.relayShell.pro; if (!shop) return;
  var L = window.RelayProLooks, ICON_KEY = 'relay.mac.icon.v1', LEAVE_MS = 180, FREE_THEMES = ['Dark', 'System'], root = null;
  var FREE = { theme: 'Dark', accent: L.THEMES[0].color };

  function warn(what) { return function (e) { console.warn('[relay-pro] ' + what, e && e.message); }; }
  function isLocked(key, value) { return !window.__relayPro.isUnlocked() && (key === 'theme' ? FREE_THEMES.indexOf(value) < 0 : key === 'accent' && value !== FREE.accent); }
  function accent() { return root.state.prefs.accent || FREE.accent; }
  function iconName() { try { return L.icon(localStorage.getItem(ICON_KEY)).id; } catch (e) { return L.ICONS[0].id; } }
  function setIcon(id) { return shop.setIcon(id).then(function () { localStorage.setItem(ICON_KEY, id); }); }
  function isOff() { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; }
  function leave(el, then) {
    if (isOff()) return then();
    el.parentElement.animate([{ opacity: 1 }, { opacity: 0 }], { duration: LEAVE_MS, fill: 'forwards' }); setTimeout(then, LEAVE_MS);
  }
  /** The pages take the colour of the theme in use. */
  function paint() {
    var theme = L.THEMES.filter(function (t) { return t.color === accent(); })[0] || L.THEMES[0], style = document.documentElement.style;
    style.setProperty('--pro-accent', theme.color); style.setProperty('--pro-ink', theme.ink); style.setProperty('--pro-link', document.documentElement.dataset.relayTheme === 'light' ? theme.link : theme.night);
  }
  /** Without Relay Pro only the free look stays: also after a refund. */
  function keepFree() {
    if (!root || window.__relayPro.isUnlocked() || !window.__relayPro.isChecked()) return;
    var prefs = root.state.prefs; if (isLocked('theme', prefs.theme) || isLocked('accent', accent())) root.setState(function (s) { return { prefs: Object.assign({}, s.prefs, FREE) }; });
    if (iconName() !== L.ICONS[0].id) setIcon(L.ICONS[0].id).catch(warn('icon'));
  }
  function groups(tab, list, link) {
    var pro = window.__relayPro, isOwned = pro.isOwned(), looks = link('Themes and icons', 'palette', function () { window.__relayProPicker.open(); }), isKids = window.__relayProfiles && window.__relayProfiles.isKids();
    if (isKids) return list;
    if (tab === 'general') return [{ title: 'Relay Pro', rows: isOwned ? [link('Relay Pro', 'circle-check', pro.openPage, '', 'Active'), looks] : [link('Get Relay Pro', 'sparkles', pro.openPage, 'Every theme and app icon. One payment, shared with your iPhone.', pro.price()), looks, link('Restore purchase', 'rotate-ccw', pro.restoreHere)] }].concat(list);
    if (tab !== 'appearance') return list;
    var lock = function (row) { return !isOwned && row.label === 'Light' ? Object.assign({}, row, { hint: 'Relay Pro' }) : !isOwned && row.isSwatches ? Object.assign({}, row, { hint: 'Colours come with Relay Pro' }) : row; };
    return list.map(function (g) { return Object.assign({}, g, { rows: g.rows.map(lock) }); }).concat([{ title: 'App icon', rows: [link('Themes and icons', 'palette', function () { window.__relayProPicker.open(); }, '', iconName())] }]);
  }
  function install(design) {
    root = design;
    var setPref = root.setPref.bind(root);
    root.setPref = function (key, value) { if (isLocked(key, value)) return window.__relayPro.openPage(); setPref(key, value); setTimeout(paint, 0); };
    window.__relayPro.onChange(function () { keepFree(); paint(); root.setState({}); });
    window.__relayPro.setup({
      shop: { status: shop.status, price: shop.price, buy: shop.buy, restore: shop.restore, addListener: function (_name, fn) { shop.onOwned(fn); } },
      hasAds: false, isMac: true, ui: { icon: function (name) { return './vendor/lucide/icons/' + name + '.svg'; }, leave: leave, isOff: isOff, className: 'pro-mac' },
      tell: function (m) { root.toastMsg(m); }, alert: function (title, message) { root.confirm(title, message, 'OK', function () {}); }, opened: paint, closed: null,
      looks: { theme: function () { return (L.THEMES.filter(function (t) { return t.color === accent(); })[0] || L.THEMES[0]).id; }, setTheme: function (id) { root.setPref('accent', L.theme(id).color); }, icon: iconName, setIcon: setIcon },
    }).then(function () { if (window.__relayPro.isOwned() && iconName() !== L.ICONS[0].id) return setIcon(iconName()); }).catch(warn('start'));
  }
  window.__relayMacPro = Object.freeze({ groups: groups, keepFree: keepFree });
  var timer = setInterval(function () {
    var design = window.__relayDesign && window.__relayDesign.findRoot(function (d) { return typeof d.setPref === 'function'; });
    if (design) { clearInterval(timer); install(design); }
  }, 50);
})();
