// The page that sells "Remove ads" on the iPhone. A little phone hangs from its top edge with an ad at the
// bottom; once paid, the ad drops off, the screen settles into its place and a tick is drawn. This file only
// shows things: shell/ios-ads.js owns the purchase and passes it in as `host`. Looks: shell/ios-paywall.css.
(function () {
  'use strict';
  var TEXT_MS = 340, TEXT_WAIT_MS = 380, LEAVE_MS = 220, EASE = 'cubic-bezier(.32,.72,0,1)';
  var GAINS = [['panel-bottom-close', 'No banner at the bottom of the screen'], ['tv-minimal-play', 'No full-screen ads anywhere in the app'],
    ['receipt', 'No subscription, so nothing renews'], ['smartphone', 'Free to restore on your other iPhones']];
  var OFFER = { title: 'Watch without ads', text: 'Pay once and the ads go away. Everything else in Relay TV stays the same.' };
  var DONE = { title: 'The ads are gone', text: 'Thank you for supporting Relay TV. Your purchase is saved with your Apple Account, so you can restore it on your other iPhones.' };
  var NO_PRICE = 'The App Store isn’t answering. Check your connection and try again.';
  var RAYS = Array.from({ length: 12 }, function (_, i) { return '<line x1="50" y1="14" x2="50" y2="4" transform="rotate(' + i * 30 + ' 50 50)"/>'; }).join('');
  var SHELF = '<div class="ixb-shelf"><i></i><i></i><i></i></div>';
  var PAGE = '<div class="ix-dim"></div>' +
    '<div class="ix-full ixb" data-ios-sheet="1" role="dialog" aria-modal="true" aria-label="Remove ads" tabindex="-1">' +
      '<div class="ixb-body" data-ios-scroll="1">' +
        '<div class="ixb-stage" aria-hidden="true"><div class="ixb-phone"><div class="ixb-screen"><div class="ixb-app">' + SHELF + SHELF + SHELF + SHELF + '<div class="ixb-tabs"><b></b><b></b><b></b><b></b></div></div><div class="ixb-ad"><em>Ad</em><span></span><u></u></div></div></div>' +
          '<svg class="ixb-seal" viewBox="0 0 100 100"><g class="ixb-rays">' + RAYS + '</g><circle cx="50" cy="50" r="30"/><path class="ixb-tick" pathLength="1" d="M37 51 L46.5 60 L64 41"/></svg></div>' +
        '<div class="ixb-words"><h1 tabindex="-1"></h1><p></p><ul></ul></div>' +
      '</div>' +
      '<div class="ixb-foot"><div class="ixb-note" role="status"></div><button type="button" class="ixb-buy"><i class="ixb-wait"></i><span></span></button><button type="button" class="ixb-restore">Restore purchase</button></div>' +
      '<button type="button" class="ix-back ixb-close" aria-label="Close"></button>' +
    '</div>';
  var root = null, host = null, phase = '', note = '', pending = ''; // pending: the request under way, which outlives a closed page

  function find(selector) { return root.querySelector(selector); }
  function iconOf(name) { var i = document.createElement('div'), url = 'url("' + window.__relayIosUI.icon(name) + '")'; i.className = 'ix-i'; i.style.webkitMaskImage = url; i.style.maskImage = url; return i; }

  /** What the main button says and does now. */
  function action() {
    if (phase === 'done') return { label: 'Done', run: close };
    if (phase === 'buying') return { label: 'Waiting for the App Store', isWaiting: true };
    if (phase === 'restoring') return { label: 'Looking for your purchase', isWaiting: true };
    if (host.price()) return { label: 'Remove ads for ' + host.price(), run: buy };
    return host.isPricing() ? { label: 'Getting the price', isWaiting: true } : { label: 'Try again', run: host.loadPrice };
  }
  function draw() {
    var now = action(), words = phase === 'done' ? DONE : OFFER, button = find('.ixb-buy'), lacksPrice = phase === 'offer' && !host.price() && !host.isPricing();
    find('.ixb').setAttribute('data-phase', phase);
    find('h1').textContent = words.title; find('p').textContent = words.text; find('ul').hidden = phase === 'done';
    find('.ixb-note').textContent = note || (lacksPrice ? NO_PRICE : '');
    button.disabled = !!now.isWaiting; button.classList.toggle('ixb-busy', !!now.isWaiting); find('.ixb-buy span').textContent = now.label;
    find('.ixb-restore').hidden = phase === 'done'; find('.ixb-restore').disabled = phase === 'buying' || phase === 'restoring';
  }
  /** The offer fades while the ad drops; the thanks arrive once the picture has settled. */
  function thank() {
    if (window.__relayIosMotion.isOff()) return go('done');
    var words = find('.ixb-words'), old = words.cloneNode(true); old.classList.add('ixb-old'); old.setAttribute('aria-hidden', 'true');
    go('done'); words.parentElement.appendChild(old);
    old.animate([{ opacity: 1 }, { opacity: 0 }], { duration: LEAVE_MS, easing: 'ease-out', fill: 'forwards' }).onfinish = function () { old.remove(); };
    [words, find('.ixb-buy span')].forEach(function (el, i) {
      el.animate([{ opacity: 0, transform: 'translate3d(0,14px,0)' }, { opacity: 1, transform: 'none' }], { duration: TEXT_MS, delay: i ? 0 : TEXT_WAIT_MS, easing: EASE, fill: 'backwards' });
    });
  }
  function go(next, message) {
    phase = next; note = message || '';
    if (!root) return;
    draw();
  }
  function finish(isStill) {
    find('.ixb').classList.toggle('ixb-live', !isStill);
    if (isStill) return go('done');
    find('.ixb-body').scrollTop = 0; thank(); find('h1').focus({ preventScroll: true }); // VoiceOver reads it
  }
  /** The purchase or the price changed, perhaps on another device. */
  function update() {
    if (!root) return;
    if (host.isOwned()) { if (phase !== 'done') finish(false); return; }
    if (phase === 'done') return go('offer');
    draw();
  }

  /** Runs one request to the App Store. Whoever closed the page meanwhile still hears how it ended. */
  function ask(waiting, request, answer) {
    pending = waiting; go(waiting);
    request().then(answer, function (e) { return (e && e.message) || 'The App Store could not finish this. Try again later.'; }).then(function (message) {
      pending = '';
      if (!root) { if (message || host.isOwned()) host.tell(message || 'Ads removed. Thank you!'); return; }
      if (host.isOwned()) return update();
      go('offer', message);
    });
  }
  function buy() { ask('buying', host.buy, function (r) { return r.isPending ? 'Waiting for approval. The ads go away as soon as the purchase is approved.' : ''; }); }
  function restore() { ask('restoring', host.restore, function (r) { return r.owned || r.isCancelled ? '' : 'No earlier purchase found for this Apple Account.'; }); }

  function close() {
    var page = root; if (!page) return;
    root = null;
    window.__relayIosMotion.leave(page.querySelector('.ixb'), function () { page.remove(); host.closed(); });
  }
  /** host: price, isPricing, loadPrice, isOwned, buy, restore, tell(message), closed. */
  function open(from) {
    if (root) return;
    host = from; root = document.createElement('div'); root.className = 'ixb-root'; root.innerHTML = PAGE;
    GAINS.forEach(function (g) { var li = document.createElement('li'), text = document.createElement('span'); text.textContent = g[1]; li.append(iconOf(g[0]), text); find('ul').appendChild(li); });
    find('.ixb-close').appendChild(iconOf('x'));
    find('.ix-dim').addEventListener('click', close); find('.ixb-close').addEventListener('click', close);
    find('.ixb-buy').addEventListener('click', function () { var run = action().run; if (run) run(); }); find('.ixb-restore').addEventListener('click', restore);
    document.body.appendChild(root);
    if (host.isOwned()) finish(true); else { go(pending || 'offer'); if (!host.price() && !host.isPricing()) host.loadPrice(); }
    find('.ixb').focus({ preventScroll: true });
  }
  window.__relayIosPaywall = Object.freeze({ open: open, update: update });
})();
