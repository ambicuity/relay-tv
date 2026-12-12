// Read-only bridge to the design's logic instance (the class in the design's
// <script type="text/x-dc">). The dc-runtime mounts it on a wrapper React
// component's `.logic`; we find it through the React fiber tree so the shell can
// react to / drive the design's own state without editing the design.
(function () {
  function findDesignRoot(predicate) {
    var host = document.getElementById('dc-root');
    if (!host) return null;
    var key = Object.keys(host).find(function (k) { return k.indexOf('__reactContainer') === 0; });
    if (!key) return null;
    // React double-buffers fibers: the container points at the initial HostRoot fiber, whose
    // `child` can be stale until the second render, so walk its alternate too.
    var root = host[key];
    var stack = [root, root && root.alternate], seen = new Set();
    while (stack.length) {
      var f = stack.pop();
      if (!f || seen.has(f)) continue;
      seen.add(f);
      var logic = f.stateNode && f.stateNode.logic;
      if (logic && typeof logic.setState === 'function' && logic.state && (!predicate || predicate(logic))) return logic;
      if (f.child) stack.push(f.child);
      if (f.sibling) stack.push(f.sibling);
    }
    return null;
  }
  window.__relayDesign = Object.freeze({
    findRoot: findDesignRoot,
    isMobile: function () { return !!document.querySelector('[data-screen-label="iPhone"]'); },
    isDesktop: function () { return !!document.querySelector('[data-screen-label="Main window"]'); },
  });
})();
