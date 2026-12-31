// The page that sells Relay Pro, on the iPhone and in the Mac App Store app. A little screen hangs from its top
// edge. Once paid, the ad drops off it (iPhone), the screen runs through every theme colour, a tick is drawn and
// confetti in those colours flies out. This file only shows things: shell/pro-store.js owns the purchase and
// passes it in as `host`. Looks: shell/pro-page.css.
(function () {
  'use strict';
  var TEXT_MS = 340, TEXT_WAIT_MS = 380, LEAVE_MS = 220, EASE = 'cubic-bezier(.32,.72,0,1)';
  var SWEEP_MS = 95, SWEEP_WAIT_MS = 420, CONFETTI_WAIT_MS = 900, CONFETTI_MS = 1500, CONFETTI = 44, SILENCE_MS = 30000;
  var GAINS = [['tv-minimal-play', 'No ads in the iPhone app'], ['palette', 'Every theme: eight colours, light or dark'], ['layout-grid', 'Every app icon'], ['receipt', 'One payment, no subscription'], ['smartphone', 'Works on your iPhone and Mac']];
  var OFFER = { title: 'Relay Pro', text: 'Pay once for every theme and app icon, and no ads.' };
  var DONE = { title: 'Congratulations, you’re Pro', text: 'Every theme and app icon is yours, and the iPhone app shows no ads. Restore it for free on your iPhone and Mac with the same Apple Account.' };
  var NO_PRICE = 'The App Store isn’t answering. Check your connection and try again.';
  var STOPPED = 'The purchase didn’t finish. If you didn’t cancel it, check that you’re signed in to the App Store, then try again.';
  var SILENT = 'Still waiting for the App Store. If you’re paying now, carry on. If no App Store window is showing, close Relay TV completely, open it again and try once more.';
  var RAYS = Array.from({ length: 12 }, function (_, i) { return '<line x1="50" y1="14" x2="50" y2="4" transform="rotate(' + i * 30 + ' 50 50)"/>'; }).join('');
  var SHELF = '<div class="ixb-shelf"><i></i><i></i><i></i></div>';
  var PAGE = '<div class="ix-dim"></div>' +
    '<div class="ix-full ixb" data-ios-sheet="1" role="dialog" aria-modal="true" aria-label="Relay Pro" tabindex="-1">' +
      '<div class="ixb-body" data-ios-scroll="1">' +
        '<div class="ixb-stage" aria-hidden="true"><div class="ixb-phone"><div class="ixb-screen"><div class="ixb-app">' + SHELF + SHELF + SHELF + SHELF + '<div class="ixb-tabs"><b></b><b></b><b></b><b></b></div></div><div class="ixb-ad"><em>Ad</em><span></span><u></u></div></div></div>' +
          '<svg class="ixb-seal" viewBox="0 0 100 100"><g class="ixb-rays">' + RAYS + '</g><circle cx="50" cy="50" r="30"/><path class="ixb-tick" pathLength="1" d="M37 51 L46.5 60 L64 41"/></svg></div>' +
        '<div class="ixb-words"><h1 tabindex="-1"></h1><p></p><ul></ul></div>' +
      '</div>' +
      '<div class="ixb-foot"><div class="ixb-note" role="status"></div><button type="button" class="ixb-buy"><i class="ixb-wait"></i><span></span></button><button type="button" class="ixb-restore">Restore purchase</button></div>' +
      '<button type="button" class="ix-back ixb-close" aria-label="Close"></button><div class="ixb-party" aria-hidden="true"></div>' +
    '</div>';
  var root = null, giveBack = null, host = null, phase = '', note = '', pending = '', isSilent = false; // pending: the request under way, which outlives a closed page

  function find(selector) { return root.querySelector(selector); }
  function iconOf(name) { var i = document.createElement('div'), url = 'url("' + host.ui.icon(name) + '")'; i.className = 'ix-i'; i.style.webkitMaskImage = url; i.style.maskImage = url; return i; }

  /** What the main button says and does now. */
  function action() {
    if (phase === 'done') return { label: 'Choose your theme', run: function () { var choose = host.choose; close(); choose(); } };
    if (phase === 'buying') return { label: 'Waiting for the App Store', isWaiting: true };
    if (phase === 'restoring') return { label: 'Looking for your purchase', isWaiting: true };
    if (host.price()) return { label: 'Get Relay Pro for ' + host.price(), run: buy };
    return host.isPricing() ? { label: 'Getting the price', isWaiting: true } : { label: 'Try again', run: host.loadPrice };
  }
  function draw() {
    var now = action(), words = phase === 'done' ? DONE : OFFER, button = find('.ixb-buy'), lacksPrice = phase === 'offer' && !host.price() && !host.isPricing();
    find('.ixb').setAttribute('data-phase', phase);
    find('h1').textContent = words.title; find('p').textContent = words.text; find('ul').hidden = phase === 'done';
    find('.ixb-note').textContent = note || (lacksPrice ? NO_PRICE : '');
    button.disabled = !!now.isWaiting; button.classList.toggle('ixb-busy', !!now.isWaiting); find('.ixb-buy span').textContent = now.label;
    find('.ixb-restore').textContent = phase === 'done' ? 'Done' : 'Restore purchase'; find('.ixb-restore').disabled = phase === 'buying' || phase === 'restoring';
  }
  /** The offer fades while the ad drops; the thanks arrive once the picture has settled. */
  function thank() {
    if (host.ui.isOff()) return go('done');
    var words = find('.ixb-words'), old = words.cloneNode(true); old.classList.add('ixb-old'); old.setAttribute('aria-hidden', 'true');
    go('done'); words.parentElement.appendChild(old);
    old.animate([{ opacity: 1 }, { opacity: 0 }], { duration: LEAVE_MS, easing: 'ease-out', fill: 'forwards' }).onfinish = function () { old.remove(); };
    [words, find('.ixb-buy span')].forEach(function (el, i) {
      el.animate([{ opacity: 0, transform: 'translate3d(0,14px,0)' }, { opacity: 1, transform: 'none' }], { duration: TEXT_MS, delay: i ? 0 : TEXT_WAIT_MS, easing: EASE, fill: 'backwards' });
    });
  }
  /** The little screen tries on every theme colour and ends in the viewer's own. */
  function sweep() {
    var stage = find('.ixb-stage'), themes = window.RelayProLooks.THEMES;
    themes.concat(null).forEach(function (theme, i) { setTimeout(function () { if (theme) stage.style.setProperty('--ix-accent', theme.color); else stage.style.removeProperty('--ix-accent'); }, SWEEP_WAIT_MS + i * SWEEP_MS); });
  }
  function confetti() {
    var party = find('.ixb-party'), seal = find('.ixb-seal').getBoundingClientRect(), page = find('.ixb').getBoundingClientRect(), themes = window.RelayProLooks.THEMES;
    party.style.left = seal.left + seal.width / 2 - page.left + 'px'; party.style.top = seal.top + seal.height / 2 - page.top + 'px';
    for (var i = 0; i < CONFETTI; i += 1) {
      var bit = document.createElement('i'), angle = -Math.PI * (.08 + .84 * (i + Math.random()) / CONFETTI), force = 130 + Math.random() * 190, x = Math.cos(angle) * force, y = Math.sin(angle) * force, turn = (Math.random() - .5) * 1100;
      bit.style.background = themes[i % themes.length].color; bit.className = i % 3 ? '' : 'ixb-dot'; party.appendChild(bit);
      bit.animate([{ transform: 'translate3d(0,0,0) scale(.3)', opacity: 1, easing: 'cubic-bezier(.12,.7,.3,1)' }, { transform: 'translate3d(' + x + 'px,' + y + 'px,0) rotate(' + turn * .5 + 'deg)', opacity: 1, offset: .38, easing: 'cubic-bezier(.45,0,.9,.6)' },
        { transform: 'translate3d(' + x * 1.3 + 'px,' + (y + 420) + 'px,0) rotate(' + turn + 'deg)', opacity: 0 }], { duration: CONFETTI_MS * (.8 + Math.random() * .5), fill: 'forwards' }).onfinish = function () { this.effect.target.remove(); };
    }
  }
  function go(next, message) {
    phase = next; note = message || '';
    if (!root) return;
    draw();
  }
  function finish(isStill) {
    find('.ixb').classList.toggle('ixb-live', !isStill);
    if (isStill) return go('done');
    find('.ixb-body').scrollTop = 0; thank();
    if (!host.ui.isOff()) { var page = root; sweep(); setTimeout(function () { if (root === page) confetti(); }, CONFETTI_WAIT_MS); }
    find('h1').focus({ preventScroll: true }); // VoiceOver reads it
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
    pending = waiting; isSilent = false; go(waiting);
    var silence = setTimeout(function () { isSilent = true; if (root && phase === waiting) go(waiting, SILENT); }, SILENCE_MS);
    request().then(answer, function (e) { return (e && e.message) || 'The App Store could not finish this. Try again later.'; }).then(function (message) {
      clearTimeout(silence); pending = ''; isSilent = false;
      if (!root) { if (message || host.isOwned()) host.tell(message || 'Relay Pro is active. Thank you!'); return; }
      if (host.isOwned()) return update();
      go('offer', message);
    });
  }
  function buy() { ask('buying', host.buy, function (r) { return r.isPending ? 'Waiting for approval. Relay Pro starts as soon as the purchase is approved.' : r.owned ? '' : STOPPED; }); }
  function restore() { ask('restoring', host.restore, function (r) { return r.owned || r.isCancelled ? '' : 'No earlier purchase found for this Apple Account.'; }); }

  function close() {
    var page = root; if (!page) return;
    root = null;
    host.ui.leave(page.querySelector('.ixb'), function () { page.remove(); giveBack(); host.closed(); });
  }
  /** host: ui (icon, leave, isOff, className), hasAds, price, isPricing, loadPrice, isOwned, buy, restore, tell(message), choose, closed. */
  function open(from) {
    if (root) return;
    host = from; root = document.createElement('div'); root.className = ('ixb-root ' + (host.ui.className || '')).trim(); root.innerHTML = PAGE; if (!host.hasAds) find('.ixb-ad').remove();
    GAINS.forEach(function (g) { var li = document.createElement('li'), text = document.createElement('span'); text.textContent = g[1]; li.append(iconOf(g[0]), text); find('ul').appendChild(li); });
    find('.ixb-close').appendChild(iconOf('x'));
    find('.ix-dim').addEventListener('click', close); find('.ixb-close').addEventListener('click', close);
    find('.ixb-buy').addEventListener('click', function () { var run = action().run; if (run) run(); }); find('.ixb-restore').addEventListener('click', function () { if (phase === 'done') close(); else restore(); });
    document.body.appendChild(root);
    if (host.isOwned()) finish(true); else { go(pending || 'offer', isSilent ? SILENT : ''); if (!host.price() && !host.isPricing()) host.loadPrice(); }
    giveBack = window.__relayPro.holdFocus(root, close); find('.ixb').focus({ preventScroll: true });
  }
  window.__relayProPage = Object.freeze({ open: open, update: update });
})();
