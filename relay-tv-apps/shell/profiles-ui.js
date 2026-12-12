// Profile screens for every app (shell/profiles.js holds the data): "Who's watching?" at launch when a
// device has more than one profile (or a locked one), Manage Profiles, Add / Edit Profile (name, avatar,
// children's profile, autoplay next episode, profile lock, delete) and the 4-digit PIN pad. Plain
// buttons throughout, so mouse, touch, keyboard and the TV remote (shell/tv-shell.js) all work.
(function () {
  'use strict';
  var store = window.__relayProfiles;
  if (!store) return;
  var COLORS = [['#2f80ed', '#1b5fc4'], ['#f2c94c', '#d9a514'], ['#eb5757', '#c23a3a'], ['#27ae60', '#1b8a49'], ['#9b51e0', '#7a33c0'], ['#f2994a', '#d6762a'], ['#2dd4bf', '#14a594'], ['#e0e0e6', '#b8b8c2']];
  var host = null, view = null, onLaunch = false, stack = [];
  // Wrong PINs: after a few tries the pad waits a little (stops a child trying every code).
  var MAX_PIN_TRIES = 5, PIN_LOCKOUT_MS = 30000, pinFailures = 0, pinBlockedUntil = 0;

  function el(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; }
  function button(cls, label, run) { var b = el('button', cls); b.type = 'button'; if (label instanceof Node) b.appendChild(label); else b.textContent = label; b.addEventListener('click', run); return b; }

  /** A friendly face avatar (8 colours, a few expressions), as inline SVG. */
  function avatar(index, kids) {
    var c = COLORS[index % COLORS.length], dark = index % COLORS.length === 7;
    var face = dark ? '#3a3a40' : '#ffffff';
    var eyes = [
      '<circle cx="34" cy="40" r="5"/><circle cx="66" cy="40" r="5"/>',
      '<rect x="29" y="36" width="10" height="9" rx="4"/><rect x="61" y="36" width="10" height="9" rx="4"/>',
      '<path d="M28 42q6-8 12 0M60 42q6-8 12 0" fill="none" stroke="' + face + '" stroke-width="4.5" stroke-linecap="round"/>',
      '<circle cx="34" cy="40" r="6"/><circle cx="66" cy="40" r="3.5"/>',
    ][index % 4];
    var mouth = index % 3 === 1 ? '<path d="M36 64q14 12 28 0" fill="none" stroke="' + face + '" stroke-width="5" stroke-linecap="round"/>'
      : index % 3 === 2 ? '<ellipse cx="50" cy="66" rx="9" ry="6"/>'
        : '<path d="M30 60q20 18 40 0" fill="none" stroke="' + face + '" stroke-width="5" stroke-linecap="round"/>';
    var badge = kids ? '<rect x="58" y="78" width="36" height="16" rx="5" fill="#ffffff"/><text x="76" y="90.5" font-size="11" font-weight="800" text-anchor="middle" fill="' + c[1] + '" font-family="-apple-system,Helvetica,Arial,sans-serif">kids</text>' : '';
    var wrap = el('span', 'rpf-avatar');
    wrap.innerHTML = '<svg viewBox="0 0 100 100" aria-hidden="true"><defs><linearGradient id="g' + index + '" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="' + c[0] + '"/><stop offset="1" stop-color="' + c[1] + '"/></linearGradient></defs>'
      + '<rect width="100" height="100" rx="16" fill="url(#g' + index + ')"/><g fill="' + face + '">' + eyes + mouth + '</g>' + badge + '</svg>';
    return wrap;
  }
  function lockIcon() { var s = el('span', 'rpf-lock'); s.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2" fill="currentColor"/><path d="M8 11V8a4 4 0 0 1 8 0v3" fill="none" stroke="currentColor" stroke-width="2"/></svg>'; s.title = 'Profile lock is on'; return s; }

  function ensureHost() {
    if (host) return host;
    host = el('div', 'rpf-root');
    host.id = 'relay-profiles';
    host.setAttribute('role', 'dialog');
    host.setAttribute('aria-modal', 'true');
    document.body.appendChild(host);
    return host;
  }
  function render(node, focusSelector) {
    ensureHost();
    host.textContent = '';
    host.appendChild(node);
    var first = focusSelector ? host.querySelector(focusSelector) : host.querySelector('button, input');
    if (first) setTimeout(function () { try { first.focus({ preventScroll: true }); } catch (e) { /* not focusable */ } if (window.__relayTv) window.__relayTv.focus(first); }, 30);
  }
  // Reloading after a choice is not a new launch: Who's watching shows again only when the app starts.
  var PICKED_KEY = 'relay.profiles.picked';
  function reload() { try { sessionStorage.setItem(PICKED_KEY, store.active().id); } catch (e) { /* private mode: the picker shows again */ } location.reload(); }
  function pickedThisSession() { try { return sessionStorage.getItem(PICKED_KEY) === store.active().id; } catch (e) { return false; } }
  function close() { if (host) { host.remove(); host = null; } view = null; stack = []; onLaunch = false; }
  function show(name, build) { if (view) stack.push(view); view = { name: name, build: build }; build(); }
  function back() {
    if (!host) return false;
    if (stack.length) { view = stack.pop(); view.build(); return true; }
    if (onLaunch) return false; // someone has to be chosen: Back leaves the app instead
    close(); return true;
  }

  // ---- "Who's watching?" / Manage Profiles ------------------------------------------------------------
  function picker(manage) {
    var box = el('div', 'rpf-panel');
    box.appendChild(el('h1', 'rpf-title', manage ? 'Manage Profiles' : 'Who’s watching?'));
    var grid = el('div', 'rpf-grid');
    store.list().forEach(function (p) {
      var face = avatar(p.avatar, p.kids);
      var tile = button('rpf-tile' + (manage ? ' rpf-editing' : ''), face, function () { manage ? show('edit', function () { editor(p.id); }) : choose(p); });
      if (manage) { var pen = el('span', 'rpf-pen'); pen.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4l10-10-4-4L4 16v4z" fill="currentColor"/></svg>'; face.appendChild(pen); }
      if (p.locked && !manage) face.appendChild(lockIcon());
      tile.appendChild(el('span', 'rpf-name', p.name));
      tile.setAttribute('aria-label', (manage ? 'Edit ' : '') + p.name + (p.kids ? ', children’s profile' : '') + (p.locked ? ', locked' : ''));
      if (!manage && p.id === store.active().id && !onLaunch) tile.classList.add('rpf-current');
      grid.appendChild(tile);
    });
    if (store.canAdd()) {
      var plus = el('span', 'rpf-avatar rpf-add-face'); plus.innerHTML = '<svg viewBox="0 0 100 100" aria-hidden="true"><path d="M50 30v40M30 50h40" stroke="currentColor" stroke-width="7" stroke-linecap="round"/></svg>';
      var add = button('rpf-tile rpf-add', plus, function () { show('edit', function () { editor(null); }); });
      add.appendChild(el('span', 'rpf-name', 'Add Profile'));
      grid.appendChild(add);
    }
    box.appendChild(grid);
    var actions = el('div', 'rpf-actions');
    actions.appendChild(button('rpf-btn', manage ? 'Done' : 'Manage Profiles', function () { manage ? back() : show('manage', function () { picker(true); }); }));
    if (!onLaunch && !manage) actions.appendChild(button('rpf-btn rpf-quiet', 'Cancel', close));
    box.appendChild(actions);
    render(box, manage ? '.rpf-tile' : '.rpf-current, .rpf-tile');
  }
  function choose(p) {
    var go = function () {
      var same = p.id === store.active().id;
      store.setActive(p.id);
      if (same) { try { sessionStorage.setItem(PICKED_KEY, p.id); } catch (e) { /* no session storage */ } close(); return; }
      reload(); // every module reads the new profile's data
    };
    if (!p.locked) return go();
    show('pin', function () { pinPad({ title: 'Enter your PIN to access this profile.', hint: p.name + ' · Profile lock is on.', verify: function (pin) { return store.verifyPin(p.id, pin); }, done: go }); });
  }

  // ---- Add / Edit Profile -----------------------------------------------------------------------------
  function editor(id) {
    var editing = id ? store.get(id) : null;
    var draft = editing ? { name: editing.name, avatar: editing.avatar, kids: editing.kids, autoplayNext: editing.autoplayNext } : { name: '', avatar: store.list().length % 8, kids: false, autoplayNext: true };
    var box = el('div', 'rpf-panel rpf-form');
    box.appendChild(el('h1', 'rpf-title', editing ? 'Edit Profile' : 'Add Profile'));
    var faceRow = el('div', 'rpf-face-row');
    var big = el('div', 'rpf-big'); big.appendChild(avatar(draft.avatar, draft.kids));
    faceRow.appendChild(big);
    var choices = el('div', 'rpf-choices');
    for (var i = 0; i < store.AVATARS; i++) (function (n) {
      var b = button('rpf-choice' + (n === draft.avatar ? ' rpf-picked' : ''), avatar(n, false), function () {
        draft.avatar = n; big.textContent = ''; big.appendChild(avatar(n, draft.kids));
        choices.querySelectorAll('.rpf-choice').forEach(function (x, k) { x.classList.toggle('rpf-picked', k === n); });
      });
      b.setAttribute('aria-label', 'Avatar ' + (n + 1));
      choices.appendChild(b);
    })(i);
    faceRow.appendChild(choices);
    box.appendChild(faceRow);
    var name = el('input', 'rpf-input'); name.type = 'text'; name.placeholder = 'Profile name'; name.maxLength = 20; name.value = draft.name;
    name.setAttribute('aria-label', 'Profile name');
    name.setAttribute('autocomplete', 'off'); name.setAttribute('enterkeyhint', 'done');
    name.addEventListener('keydown', function (e) { e.stopPropagation(); });
    box.appendChild(name);
    function toggle(label, hint, key) {
      var row = button('rpf-row', el('span'), function () { draft[key] = !draft[key]; sw.classList.toggle('rpf-on', !!draft[key]); row.setAttribute('aria-checked', String(!!draft[key])); if (key === 'kids') { big.textContent = ''; big.appendChild(avatar(draft.avatar, draft.kids)); } });
      row.textContent = '';
      row.setAttribute('role', 'switch'); row.setAttribute('aria-checked', String(!!draft[key]));
      var text = el('span', 'rpf-row-text'); text.appendChild(el('b', '', label)); text.appendChild(el('small', '', hint));
      var sw = el('span', 'rpf-switch' + (draft[key] ? ' rpf-on' : '')); sw.appendChild(el('i'));
      row.appendChild(text); row.appendChild(sw);
      return row;
    }
    box.appendChild(toggle('Children’s profile', 'Family categories only, for children 12 and under. Adult categories are always hidden.', 'kids'));
    box.appendChild(toggle('Autoplay next episode', 'Starts the next episode of a series when one ends.', 'autoplayNext'));
    var status = el('p', 'rpf-status');
    if (editing) {
      var lockRow = button('rpf-row', el('span'), function () { show('lock', function () { lockPage(id); }); });
      lockRow.textContent = '';
      var lt = el('span', 'rpf-row-text'); lt.appendChild(el('b', '', 'Profile Lock')); lt.appendChild(el('small', '', editing.locked ? 'On · a 4-digit PIN is needed to open this profile' : 'Add a 4-digit PIN to this profile'));
      lockRow.appendChild(lt); lockRow.appendChild(el('span', 'rpf-chevron', '›'));
      box.appendChild(lockRow);
    }
    box.appendChild(status);
    var actions = el('div', 'rpf-actions');
    actions.appendChild(button('rpf-btn rpf-quiet', 'Cancel', back));
    actions.appendChild(button('rpf-btn rpf-primary', 'Save', function () {
      try {
        draft.name = name.value;
        if (editing) store.update(id, draft); else store.add(draft);
        if (editing && id === store.active().id) { reload(); return; } // children's setting etc. apply now
        back();
      } catch (err) { status.textContent = err.message; status.classList.add('rpf-error'); }
    }));
    box.appendChild(actions);
    if (editing && store.list().length > 1) box.appendChild(button('rpf-delete', 'Delete Profile', function () {
      var ask = function () { show('delete', function () { confirmDelete(id); }); };
      if (!editing.locked) return ask();
      // A locked profile's PIN is needed to delete it; the PIN pad is then replaced by the confirmation.
      show('pin', function () { pinPad({ title: 'Enter the PIN for “' + editing.name + '” to delete it.', verify: function (pin) { return store.verifyPin(id, pin); }, done: function () { view = stack.pop(); ask(); } }); });
    }));
    render(box, editing ? '.rpf-input' : '.rpf-input');
  }
  function confirmDelete(id) {
    var p = store.get(id);
    var box = el('div', 'rpf-panel rpf-narrow');
    box.appendChild(el('h1', 'rpf-title', 'Delete “' + p.name + '”?'));
    box.appendChild(el('p', 'rpf-lead', 'This profile’s favorites, watchlist, Continue Watching and settings are removed from this device. The playlist stays.'));
    var actions = el('div', 'rpf-actions');
    actions.appendChild(button('rpf-btn rpf-quiet', 'Keep Profile', back));
    actions.appendChild(button('rpf-btn rpf-danger', 'Delete Profile', function () {
      var wasActive = id === store.active().id;
      store.remove(id);
      if (wasActive) { reload(); return; }
      stack = stack.filter(function (v) { return v.name !== 'edit'; });
      back();
    }));
    box.appendChild(actions);
    render(box, '.rpf-quiet');
  }

  // ---- Profile Lock -----------------------------------------------------------------------------------
  function lockPage(id) {
    var p = store.get(id);
    var box = el('div', 'rpf-panel rpf-narrow rpf-center');
    var icon = el('div', 'rpf-lock-big'); icon.appendChild(lockIcon()); box.appendChild(icon);
    box.appendChild(el('h1', 'rpf-title', p.locked ? 'Profile lock is on' : 'Create a profile lock'));
    box.appendChild(el('p', 'rpf-lead', p.locked ? 'A 4-digit PIN is needed to open “' + p.name + '”.' : 'Make this profile private by adding a 4-digit PIN that is needed to open it.'));
    var actions = el('div', 'rpf-actions rpf-stack');
    var setNew = function () {
      show('pin', function () {
        pinPad({ title: 'Choose a 4-digit PIN for “' + p.name + '”.', collect: function (first) {
          show('pin', function () { pinPad({ title: 'Enter the PIN again to confirm.', collect: function (second) {
            if (second !== first) return 'The PINs don’t match. Try again.';
            store.setPin(id, first).then(function () { stack = stack.filter(function (v) { return v.name !== 'pin' && v.name !== 'lock'; }); view = stack.pop() || null; if (view) view.build(); else close(); });
            return null;
          } }); });
          return null;
        } });
      });
    };
    var requireCurrent = function (then) { show('pin', function () { pinPad({ title: 'Enter the current PIN.', verify: function (pin) { return store.verifyPin(id, pin); }, done: function () { stack.pop(); view = stack.pop(); then(); } }); }); };
    if (!p.locked) actions.appendChild(button('rpf-btn rpf-primary', 'Create a Profile Lock', setNew));
    else {
      actions.appendChild(button('rpf-btn', 'Change PIN', function () { requireCurrent(setNew); }));
      actions.appendChild(button('rpf-btn rpf-danger', 'Remove Profile Lock', function () { requireCurrent(function () { store.setPin(id, null).then(function () { view.build(); }); }); }));
    }
    actions.appendChild(button('rpf-btn rpf-quiet', 'Back', back));
    box.appendChild(actions);
    render(box, '.rpf-actions button');
  }

  // ---- PIN pad ----------------------------------------------------------------------------------------
  /** opts: { title, hint?, verify(pin) → Promise<bool> + done() } or { title, collect(pin) → error|null }. */
  function pinPad(opts) {
    var digits = '';
    var box = el('div', 'rpf-panel rpf-narrow rpf-center rpf-pin');
    if (opts.hint) box.appendChild(el('p', 'rpf-kicker', opts.hint));
    box.appendChild(el('h1', 'rpf-title', opts.title));
    var cells = el('div', 'rpf-cells');
    for (var i = 0; i < 4; i++) cells.appendChild(el('span', 'rpf-cell'));
    box.appendChild(cells);
    var msg = el('p', 'rpf-status', ' ');
    box.appendChild(msg);
    function paint() { cells.querySelectorAll('.rpf-cell').forEach(function (c, k) { c.textContent = k < digits.length ? '●' : ''; c.classList.toggle('rpf-active', k === digits.length); }); }
    function fail(text) { msg.textContent = text; msg.classList.add('rpf-error'); digits = ''; paint(); cells.classList.remove('rpf-shake'); void cells.offsetWidth; cells.classList.add('rpf-shake'); }
    function submit() {
      var pin = digits;
      if (pin.length !== 4) return fail('Your PIN must be 4 numbers.');
      if (opts.collect) { var err = opts.collect(pin); if (err) fail(err); return; }
      var wait = Math.ceil((pinBlockedUntil - Date.now()) / 1000);
      if (wait > 0) return fail('Too many tries. Wait ' + wait + ' seconds.');
      opts.verify(pin).then(function (ok) {
        if (ok) { pinFailures = 0; opts.done(); return; }
        if (++pinFailures >= MAX_PIN_TRIES) { pinFailures = 0; pinBlockedUntil = Date.now() + PIN_LOCKOUT_MS; return fail('Too many tries. Wait ' + PIN_LOCKOUT_MS / 1000 + ' seconds.'); }
        fail('Incorrect PIN. Try again.');
      }, function (e) { fail(e.message); });
    }
    function press(d) { msg.classList.remove('rpf-error'); msg.textContent = ' '; if (digits.length < 4) { digits += d; paint(); if (digits.length === 4) setTimeout(submit, 120); } }
    function erase() { digits = digits.slice(0, -1); paint(); }
    var pad = el('div', 'rpf-pad');
    ['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', '⌫'].forEach(function (k) {
      if (!k) { pad.appendChild(el('span')); return; }
      var b = button('rpf-key', k, function () { if (k === '⌫') erase(); else press(k); });
      if (k === '⌫') b.setAttribute('aria-label', 'Delete');
      pad.appendChild(b);
    });
    box.appendChild(pad);
    box.appendChild(button('rpf-btn rpf-quiet', 'Cancel', back));
    // Number keys on a keyboard or remote (KEYCODE_0–9) type straight in.
    box.addEventListener('keydown', function (e) {
      if (/^\d$/.test(e.key)) { e.preventDefault(); press(e.key); }
      else if (e.key === 'Backspace') { e.preventDefault(); erase(); }
    });
    paint();
    render(box, '.rpf-key');
  }
  // Remote / keyboard digits anywhere while the PIN pad is up.
  window.addEventListener('keydown', function (e) {
    if (!host || !host.querySelector('.rpf-pin') || host.contains(e.target)) return;
    if (/^\d$/.test(e.key) || e.key === 'Backspace') { var t = host.querySelector('.rpf-pin'); t.dispatchEvent(new KeyboardEvent('keydown', { key: e.key, bubbles: false })); e.preventDefault(); }
  }, true);

  // Escape on a keyboard (desktop): one step back. The TV remote's Back goes through shell/tv-shell.js.
  window.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape' || !host || window.__relayTv) return;
    e.preventDefault(); e.stopPropagation();
    back();
  }, true);

  // ---- launch -------------------------------------------------------------------------------------------
  function needsChoice() { return (store.askOnLaunch() || store.active().locked) && !pickedThisSession(); }
  function launch() {
    if (!needsChoice()) return;
    (function wait() {
      // First run: onboarding (adding a playlist) comes first.
      if (window.__relayOnboarding && window.__relayOnboarding.isActive()) { setTimeout(wait, 500); return; }
      onLaunch = true;
      show('picker', function () { picker(false); });
    })();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', launch); else launch();

  window.__relayProfilesUI = Object.freeze({
    open: function () { onLaunch = false; stack = []; view = null; show('picker', function () { picker(false); }); },
    manage: function () { onLaunch = false; stack = []; view = null; show('manage', function () { picker(true); }); },
    isOpen: function () { return !!host; },
    back: back,
    avatar: avatar,
    activeName: function () { return store.active().name; },
  });
})();
