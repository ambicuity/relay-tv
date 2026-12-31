// "Themes and icons": every colour theme and app icon of Relay Pro, on the iPhone and in the Mac App Store app.
// Locked ones show a lock and open the page that sells Relay Pro. The app passes in `looks` through
// shell/pro-store.js: theme, setTheme, icon, setIcon.
(function () {
  'use strict';
  var L = window.RelayProLooks, root = null, giveBack = null;
  function pro() { return window.__relayPro; }
  function host() { return pro().host(); }
  function find(selector) { return root.querySelector(selector); }
  function mask(name) { var i = document.createElement('div'), url = 'url("' + host().ui.icon(name) + '")'; i.className = 'ix-i'; i.style.webkitMaskImage = url; i.style.maskImage = url; return i; }
  function shows(theme) { return '<div class="ixk-mini" style="--mini:' + theme.color + '"><i></i><i></i><i></i><b></b></div>'; }

  function tile(list, item, picture, current, pick) {
    var isLocked = !pro().isUnlocked() && !L.isFree(list, item.id), isOn = item.id === current, b = document.createElement('button');
    b.type = 'button'; b.setAttribute('data-look', (list === L.ICONS ? 'icon ' : 'theme ') + item.id); b.className = 'ixk-tile' + (isOn ? ' ixk-on' : ''); b.setAttribute('role', 'radio'); b.setAttribute('aria-checked', String(isOn)); b.setAttribute('aria-label', item.id + (isLocked ? ', needs Relay Pro' : ''));
    b.innerHTML = '<span class="ixk-pic">' + picture + '</span><span class="ixk-name"></span>'; b.querySelector('.ixk-name').textContent = item.id;
    if (isLocked || isOn) { var badge = document.createElement('span'); badge.className = 'ixk-badge'; badge.appendChild(mask(isLocked ? 'lock' : 'check')); b.querySelector('.ixk-pic').appendChild(badge); }
    b.addEventListener('click', function () { if (isLocked) pro().openPage(); else pick(item.id); });
    return b;
  }
  function draw() {
    if (!root) return;
    var looks = host().looks, focus = document.activeElement && document.activeElement.getAttribute('data-look'), themes = find('.ixk-themes'), icons = find('.ixk-icons');
    themes.replaceChildren.apply(themes, L.THEMES.map(function (t) { return tile(L.THEMES, t, shows(t), looks.theme(), function (id) { looks.setTheme(id); draw(); }); }));
    icons.replaceChildren.apply(icons, L.ICONS.map(function (i) { return tile(L.ICONS, i, L.iconSvg(i, host().isMac), looks.icon(), function (id) {
      Promise.resolve(looks.setIcon(id)).then(draw, function (e) { host().alert('Couldn’t change the icon', (e && e.message) || 'Try again later.'); });
    }); }));
    find('.ixk-offer').hidden = pro().isUnlocked();
    var again = focus && Array.prototype.filter.call(root.querySelectorAll('.ixk-tile'), function (b) { return b.getAttribute('data-look') === focus; })[0]; if (again) again.focus({ preventScroll: true });
  }
  function close() {
    var page = root; if (!page) return;
    root = null; host().ui.leave(page.querySelector('.ixk'), function () { page.remove(); giveBack(); if (host().closed) host().closed(); });
  }
  function open() {
    if (root) { draw(); find('.ixk').focus({ preventScroll: true }); return; }
    root = document.createElement('div'); root.className = ('ixk-root ' + (host().ui.className || '')).trim();
    root.innerHTML = '<div class="ix-dim"></div><div class="ix-full ixk" data-ios-sheet="1" role="dialog" aria-modal="true" aria-label="Themes and icons" tabindex="-1"><button type="button" class="ix-back ixk-close" aria-label="Close"></button><h1>Themes and icons</h1>' +
      '<div class="ixk-body" data-ios-scroll="1"><h2 id="ixk-t">Theme</h2><div class="ixk-grid ixk-themes" role="radiogroup" aria-labelledby="ixk-t"></div><h2 id="ixk-i">App icon</h2><div class="ixk-grid ixk-icons" role="radiogroup" aria-labelledby="ixk-i"></div><p class="ixk-note"></p></div>' +
      '<div class="ixk-offer"><button type="button">Unlock all with Relay Pro</button></div></div>';
    find('.ixk-note').textContent = host().isMac ? 'The icon shows in the Dock while Relay TV is open.' : '';
    find('.ixk-close').appendChild(mask('x')); find('.ixk-close').addEventListener('click', close); find('.ix-dim').addEventListener('click', close); find('.ixk-offer button').addEventListener('click', function () { pro().openPage(); });
    giveBack = pro().holdFocus(root, close); document.body.appendChild(root); draw(); find('.ixk').focus({ preventScroll: true }); if (host().opened) host().opened();
  }
  pro().onChange(draw);
  window.__relayProPicker = Object.freeze({ open: open });
})();
