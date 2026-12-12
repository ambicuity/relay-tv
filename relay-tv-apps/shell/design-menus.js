// Desktop design menus. The design's pop-up buttons (TV Guide categories, Live TV categories, seasons,
// sort orders…) open on mouse-down with the current item under the cursor and select on mouse-up, so
// a plain click re-selected the current item and closed the list at once; long lists ran off-screen.
// popup() now opens shell/dropdown.js below its button. Context and menu-bar menus keep the design's
// look but are kept inside the window and scroll when they are taller than it.
(function () {
  'use strict';
  var MARGIN = 8;
  var ROW = 22, SEPARATOR = 11, PADDING = 10, MIN_WIDTH = 200;

  function heightOf(items) {
    return (items || []).reduce(function (h, it) { return h + (it && it.sep ? SEPARATOR : ROW); }, PADDING);
  }
  // Moves a menu so it stays inside the window; maxH lets a taller-than-window menu scroll.
  function clamp(x, y, items, minW) {
    var vw = window.innerWidth, vh = window.innerHeight;
    var width = Math.max(minW || 0, MIN_WIDTH), height = heightOf(items);
    var left = Math.max(MARGIN, Math.min(x, vw - width - MARGIN));
    var top = y + height > vh - MARGIN ? Math.max(MARGIN, vh - MARGIN - height) : Math.max(MARGIN, y);
    return { x: left, y: top, maxH: vh - top - MARGIN };
  }

  function install(root) {
    if (!root || root.__relayDesignMenus) return !!root;
    root.__relayDesignMenus = true;
    // Same state as the design's menuAt ({ menu: { x, y, items, minW } }), clamped, in one update.
    root.menuAt = function (x, y, items, minW) {
      var pos = clamp(x, y, items, minW);
      root.setState({ menu: { x: pos.x, y: pos.y, items: items, minW: minW || MIN_WIDTH, maxH: pos.maxH } });
    };
    root.popup = function (e, opts, cur, onPick) {
      e.preventDefault(); e.stopPropagation();
      var dd = window.__relayDropdown;
      if (!dd) return;
      dd.open({ anchor: e.currentTarget, options: opts, current: cur, onPick: onPick, style: 'menu', noun: 'options' });
    };
    return true;
  }

  window.__relayDesignMenus = Object.freeze({ install: install, clamp: clamp });
  function start() {
    var tries = 0;
    var timer = setInterval(function () {
      var root = window.__relayDesign && window.__relayDesign.findRoot(function (c) { return typeof c.popup === 'function' && typeof c.menuAt === 'function'; });
      if (install(root) || ++tries > 200) clearInterval(timer);
    }, 50);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
