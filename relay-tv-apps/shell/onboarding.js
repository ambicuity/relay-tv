// First-run experience. Shown once per install (localStorage flag), in the visual
// language of whichever design is mounted. Hands off to the design's own Add
// Playlist flow (`openAdd`) and watches the design's state to know whether the
// playlist was added or the sheet was cancelled. Never modifies the design.
(function () {
  var STORAGE_KEY = 'relay.onboarding.v1';
  var TAG = '[relay-onboarding]';
  // Absolute URL: a relative url() inside a CSS custom property resolves against the stylesheet.
  var ICONS = new URL('vendor/lucide/icons/', document.baseURI).href;
  var POLL_MS = 100;
  var SHEET_OPEN_TIMEOUT_MS = 3000;

  var MARK_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="100%" height="100%" aria-hidden="true"><defs><linearGradient id="ob-bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#2d3038"/><stop offset="1" stop-color="#101114"/></linearGradient><linearGradient id="ob-acc" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffb340"/><stop offset="1" stop-color="#ff9f0a"/></linearGradient></defs><rect x="64" y="64" width="896" height="896" rx="200" fill="url(#ob-bg)"/><rect x="64" y="64" width="896" height="896" rx="200" fill="none" stroke="rgba(255,255,255,.14)" stroke-width="6"/><rect x="212" y="300" width="600" height="400" rx="56" fill="rgba(255,255,255,.08)" stroke="rgba(255,255,255,.35)" stroke-width="14"/><path d="M452 400 L452 600 L632 500 Z" fill="url(#ob-acc)"/><rect x="392" y="740" width="240" height="26" rx="13" fill="rgba(255,255,255,.35)"/></svg>';

  // Each text is [i18n key, English default] (shell/i18n.js holds the translations); a plain string
  // is a product name and is never translated. A third element carries interpolation values.
  var COPY = {
    welcome: {
      kicker: ['ob.welcome.kicker', 'Welcome'],
      title: ['ob.welcome.title', 'Welcome to Relay TV'],
      lead: ['ob.welcome.lead', 'Live TV, series and movies from your own playlists, in one place.'],
      features: [
        ['tv', ['ob.welcome.f1.title', 'Live TV and TV Guide'], ['ob.welcome.f1.text', 'Live channels and available provider guide data.']],
        ['tv-minimal-play', ['ob.welcome.f2.title', 'Series and Movies'], ['ob.welcome.f2.text', 'Your library, organized and searchable.']],
        ['heart', ['ob.welcome.f3.title', 'Favorites and Watchlist'], ['ob.welcome.f3.text', 'Keep your channels and titles close at hand.']],
      ],
      primary: ['ob.welcome.primary', 'Get Started'],
      footnote: ['ob.welcome.footnote', 'Relay is a media player. It does not provide any content; you add the playlists you have the rights to watch.'],
      languages: true,
    },
    playlist: {
      kicker: ['ob.playlist.kicker', 'Step {step} of {total}', { step: 1, total: 1 }],
      title: ['ob.playlist.title', 'Add your first playlist'],
      lead: ['ob.playlist.lead', 'Relay works with the playlist your provider gave you.'],
      features: [
        ['server', 'Xtream Codes', ['ob.playlist.f1.text', 'Server address, username and password.']],
        ['link', ['ob.playlist.f2.title', 'Provider get.php URL'], ['ob.playlist.f2.text', 'An Xtream get.php link containing your account details.']],
        ['shield', ['ob.playlist.f3.title', 'Your own subscription'], ['ob.playlist.f3.text', 'Use an active provider account you have permission to watch.']],
      ],
      primary: ['ob.playlist.primary', 'Add Playlist'],
      footnote: ['ob.playlist.footnote', 'Relay needs at least one playlist. You can add or change playlists later from Add Playlist.'],
    },
    done: {
      kicker: ['ob.done.kicker', 'All set'],
      title: ['ob.done.title', 'You’re ready to watch'],
      lead: ['ob.done.lead', 'Your playlist is in. Browse your library and available guide data.'],
      features: [
        ['house', ['ob.done.f1.title', 'Home'], ['ob.done.f1.text', 'Featured titles from your playlist.']],
        ['calendar-range', ['ob.done.f2.title', 'TV Guide'], ['ob.done.f2.text', 'What is on now and next, by category.']],
        ['settings', ['ob.done.f3.title', 'Settings'], ['ob.done.f3.text', 'Playback, appearance, playlists and more.']],
      ],
      primary: ['ob.done.primary', 'Start Watching'],
    },
  };

  // ---- language (shell/i18n.js; English defaults when it is not loaded) ----------------------------
  function i18n() { var I = window.__relayI18n; return I && typeof I.t === 'function' ? I : null; }
  function fill(text, vars) { return String(text).replace(/\{(\w+)\}/g, function (m, k) { return vars && vars[k] != null ? String(vars[k]) : m; }); }
  function tr(key, fallback, vars) { var I = i18n(); return I ? I.t(key, vars, fallback) : fill(fallback, vars); }
  function text(entry) { return typeof entry === 'string' ? entry : tr(entry[0], entry[1], entry[2]); }
  function applyDirection() { var I = i18n(); if (I && state.el) I.apply(state.el); }

  var state = { step: null, root: null, el: null, watcher: null, alertWatcher: null, sawSheet: false, plBefore: null, enteredName: null, active: false, primary: null };

  function isDone() { try { return localStorage.getItem(STORAGE_KEY) === 'done'; } catch (err) { console.warn(TAG + ' storage unavailable, showing onboarding once per session', err); return window.__relayOnboardingSessionDone === true; } }
  function markDone() { try { localStorage.setItem(STORAGE_KEY, 'done'); } catch (err) { window.__relayOnboardingSessionDone = true; } }
  // On a first run the design would paint its sample Home screen before the overlay can cover it:
  // keep it transparent (onboarding.css) from page start until Welcome is up.
  function hideDesign(hidden) { document.documentElement.classList[hidden ? 'add' : 'remove']('relay-first-run-pending'); }
  function theme() { return window.__relayDesign && window.__relayDesign.isMobile() ? 'mobile' : 'desktop'; }
  function designRoot() { return window.__relayDesign ? window.__relayDesign.findRoot(function (l) { return typeof l.openAdd === 'function'; }) : null; }

  function el(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  function icon(name) { var i = el('i', 'ob-icon'); i.style.setProperty('--ob-icon', 'url("' + ICONS + name + '.svg")'); return i; }

  // The overlay covers the design's own screen: the whole app window inside the native shells,
  // the macOS window / iPhone screen in the browser preview. Re-fitted whenever that target resizes
  // (the Electron shell pins the design's window to the viewport shortly after boot).
  var fitObserver = null;
  function fitToDesign() {
    if (!state.el) return;
    var native = !!window.relayShell || (window.Capacitor && typeof window.Capacitor.isNativePlatform === 'function' && window.Capacitor.isNativePlatform());
    var target = document.querySelector('[data-screen-label="iPhone"]') || document.querySelector('[data-screen-label="Main window"]');
    var r = !native && target ? target.getBoundingClientRect() : null;
    var full = !r || (r.width >= innerWidth - 2 && r.height >= innerHeight - 2);
    state.el.style.inset = full ? '0' : r.top + 'px ' + (innerWidth - r.right) + 'px ' + (innerHeight - r.bottom) + 'px ' + r.left + 'px';
    state.el.style.borderRadius = full ? '0' : getComputedStyle(target).borderRadius;
    if (target && !fitObserver && typeof ResizeObserver === 'function') {
      fitObserver = new ResizeObserver(function () { fitToDesign(); });
      fitObserver.observe(target);
    }
  }

  function languagePicker(focusCode) {
    var I = i18n();
    if (!I) return null;
    var row = el('div', 'ob-langs');
    row.setAttribute('role', 'group');
    row.setAttribute('aria-label', tr('ob.language', 'Language'));
    var focusBtn = null;
    I.languages().forEach(function (lang) {
      var on = lang.code === I.locale();
      var b = el('button', 'ob-lang' + (on ? ' on' : ''), lang.name); b.type = 'button';
      b.setAttribute('lang', lang.code);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      b.addEventListener('click', function () { chooseLanguage(lang.code); });
      if (lang.code === focusCode) focusBtn = b;
      row.appendChild(b);
    });
    row.__focus = focusBtn;
    return row;
  }
  function chooseLanguage(code) {
    var I = i18n(); if (!I) return;
    try { I.setLocale(code); } catch (err) { console.warn(TAG + ' language change failed', err); return; }
    if (state.active && state.el && !state.el.hidden) render(state.step, code);
  }

  function render(step, focusLang) {
    state.step = step;
    var c = COPY[step];
    var host = state.el;
    host.innerHTML = '';
    applyDirection();
    host.setAttribute('aria-label', text(c.title));
    var card = el('div', 'ob-card');
    var view = el('div', 'ob-step');
    view.setAttribute('data-step', step);
    var mark = el('div', 'ob-mark'); mark.innerHTML = MARK_SVG; view.appendChild(mark);
    view.appendChild(el('div', 'ob-kicker', text(c.kicker)));
    view.appendChild(el('h1', null, text(c.title)));
    view.appendChild(el('p', 'ob-lead', text(c.lead)));
    var list = el('ul', 'ob-features');
    c.features.forEach(function (f) {
      var li = el('li', 'ob-feature');
      var ic = el('div', 'ob-feature-icon'); ic.appendChild(icon(f[0])); li.appendChild(ic);
      var txt = el('div'); txt.appendChild(el('b', null, text(f[1]))); txt.appendChild(el('span', null, text(f[2]))); li.appendChild(txt);
      list.appendChild(li);
    });
    view.appendChild(list);
    var langs = c.languages ? languagePicker(focusLang) : null;
    if (langs) view.appendChild(langs);
    var actions = el('div', 'ob-actions');
    if (theme() === 'desktop') {
      actions.appendChild(el('div', 'ob-spacer'));
    }
    // TV: the playlist can come from a phone or computer on the same Wi-Fi instead of the remote.
    var pairUI = window.__relayPairUI;
    if (step === 'playlist' && pairUI && pairUI.canReceive()) {
      var pairBtn = el('button', 'ob-secondary', tr('ob.pair', 'Set up from phone or computer')); pairBtn.type = 'button';
      pairBtn.addEventListener('click', function () { pairUI.receive(); });
      actions.appendChild(pairBtn);
    }
    var primary = el('button', 'ob-primary', text(c.primary)); primary.type = 'button'; primary.addEventListener('click', advance);
    state.primary = primary;
    actions.appendChild(primary);
    view.appendChild(actions);
    if (theme() === 'mobile') {
      var dots = el('div', 'ob-dots');
      ['welcome', 'playlist', 'done'].forEach(function (s) { var d = el('i'); if (s === step) d.className = 'on'; dots.appendChild(d); });
      view.appendChild(dots);
    }
    if (c.footnote) view.appendChild(el('p', 'ob-footnote', text(c.footnote)));
    card.appendChild(view);
    host.appendChild(card);
    host.hidden = false;
    fitToDesign();
    // After a language change the chosen language keeps focus (a TV remote stays where it was).
    ((langs && langs.__focus) || primary).focus({ preventScroll: true });
  }

  function advance() {
    if (state.step === 'welcome') return render('playlist');
    if (state.step === 'playlist') return openDesignAddPlaylist();
    if (state.step === 'done') return finish();
  }
  // No skip path: COPY defines no secondary action, so the overlay only advances or finishes.

  // Hide the overlay, open the design's Add Playlist flow and watch how it ends. Both designs
  // select the new playlist (`pl`) only when the import completes, so that is the success signal.
  function openDesignAddPlaylist() {
    var root = designRoot();
    if (!root) { console.warn(TAG + ' design root not found; returning to playlist setup'); return render('playlist'); }
    state.el.hidden = true;
    state.plBefore = root.state.pl;
    root.openAdd();
    // The design applies the state synchronously in practice; checking right away means a sheet
    // that is opened and cancelled within the first poll interval is still accounted for.
    state.sawSheet = !!root.state.add;
    var waited = 0;
    clearInterval(state.watcher);
    state.watcher = setInterval(function () {
      if (root.state.add) { state.sawSheet = true; state.enteredName = root.state.add.f && root.state.add.f.name; return; }
      if (!state.sawSheet) {
        waited += POLL_MS;
        if (waited < SHEET_OPEN_TIMEOUT_MS) return; // sheet not open yet
        console.warn(TAG + ' the design\'s Add Playlist sheet never opened; returning to the playlist step');
      }
      clearInterval(state.watcher); state.watcher = null;
      var imported = root.state.pl !== state.plBefore;
      if (imported && window.__relayLibrary) window.__relayLibrary.adoptFromDesign(root, state.enteredName);
      if (imported) return render('done');
      // A failed import closes the sheet and shows the design's own alert; stay out of its way
      // until the user dismisses it, then return to the playlist step.
      state.alertWatcher = setInterval(function () {
        if (!state.active) { clearInterval(state.alertWatcher); state.alertWatcher = null; return; }
        if (!root.state.alert) { clearInterval(state.alertWatcher); state.alertWatcher = null; render('playlist'); }
      }, POLL_MS);
    }, POLL_MS);
  }

  function finish(reason) {
    clearInterval(state.watcher); state.watcher = null;
    clearInterval(state.alertWatcher); state.alertWatcher = null;
    markDone();
    state.active = false;
    document.body.classList.remove('relay-first-run');
    if (state.el) { state.el.remove(); state.el = null; }
    state.primary = null;
    window.removeEventListener('resize', fitToDesign);
    window.removeEventListener('keydown', trapKeys, true);
    if (fitObserver) { fitObserver.disconnect(); fitObserver = null; }
    if (reason !== 'test') console.info(TAG + ' completed');
  }

  // While the overlay is up, keep the design's global shortcuts from firing underneath it.
  function trapKeys(e) {
    if (!state.active || !state.el || state.el.hidden) return;
    if (e.key === 'Enter') {
      e.preventDefault(); e.stopImmediatePropagation();
      var focused = document.activeElement;
      // Enter on another button (language, pairing) presses that button, not the primary action.
      if (focused && focused !== state.primary && focused.tagName === 'BUTTON' && state.el.contains(focused)) return focused.click();
      return advance();
    }
    if (e.key === 'Tab') {
      var controls = Array.prototype.filter.call(state.el.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'), function (n) { return !n.disabled && !n.hidden; });
      var first = controls[0], last = controls[controls.length - 1];
      if (!first) { e.preventDefault(); return; }
      if (!state.el.contains(document.activeElement) || (e.shiftKey && document.activeElement === first) || (!e.shiftKey && document.activeElement === last)) {
        e.preventDefault(); (e.shiftKey ? last : first).focus();
      }
      e.stopImmediatePropagation();
      return;
    }
    if (e.metaKey && (e.key === 'q' || e.key === 'w' || e.key === 'm')) return; // real window commands
    e.stopImmediatePropagation();
    if (e.key === 'Escape') e.preventDefault();
  }

  function show() {
    if (state.active) return;
    state.active = true;
    state.el = el('div');
    state.el.id = 'relay-onboarding';
    state.el.setAttribute('role', 'dialog');
    state.el.setAttribute('aria-modal', 'true');
    state.el.setAttribute('data-theme', theme());
    document.body.classList.add('relay-first-run');
    document.body.appendChild(state.el);
    window.addEventListener('resize', fitToDesign);
    window.addEventListener('keydown', trapKeys, true);
    render('welcome');
    hideDesign(false);
  }

  // Android Back: step back through the onboarding; false at the first step (app may exit).
  function back() {
    if (!state.active) return false;
    if (state.el && state.el.hidden) return false; // the design's own sheet is open; let the shell handle it
    if (state.step === 'playlist') { render('welcome'); return true; }
    if (state.step === 'done') { advance(); return true; }
    return false;
  }

  function reset() { try { localStorage.removeItem(STORAGE_KEY); } catch (err) {} if (window.__relayLibrary) window.__relayLibrary.clear(); window.__relayOnboardingSessionDone = false; if (!state.active) start(true); }
  function start(force) {
    if (!force && isDone()) return;
    var tries = 0;
    var timer = setInterval(function () {
      tries += 1;
      if (designRoot()) { clearInterval(timer); show(); }
      else if (tries > 200) { clearInterval(timer); hideDesign(false); console.warn(TAG + ' design root not found; skipping onboarding'); }
    }, 50);
  }

  window.__relayOnboarding = Object.freeze({
    isActive: function () { return state.active; },
    step: function () { return state.step; },
    complete: function (reason) { if (state.active) finish(reason || 'api'); else { markDone(); hideDesign(false); } },
    reset: reset,
    // Removing the only playlist: without one the design would show its sample content after the reload.
    replayOnNextLaunch: function () { try { localStorage.removeItem(STORAGE_KEY); } catch (err) { console.warn(TAG + ' cannot clear the first-run flag', err); } },
    back: back,
  });

  // A language picked elsewhere (player panel, DevTools) re-renders an open overlay in place.
  if (i18n() && typeof i18n().onChange === 'function') i18n().onChange(function () { if (state.active && state.el && !state.el.hidden) render(state.step); else applyDirection(); });

  if (window.relayShell && typeof window.relayShell.onOnboardingReset === 'function') window.relayShell.onOnboardingReset(reset);
  if (!isDone()) hideDesign(true);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { start(false); }); else start(false);
})();
