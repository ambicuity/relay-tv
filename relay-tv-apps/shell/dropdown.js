// One dropdown for both apps. The designs' own pickers either select the current item on the mouse-up
// of the click that opened them (desktop: the list opens under the cursor, so a plain click closed it
// again) or only cycle to the next value (mobile seasons), and long lists ran off-screen. This shows a
// real list: anchored below its button and kept inside the window on desktop, a bottom sheet on phones;
// scrollable, the current item checked and scrolled into view, keyboard support, and a search field
// for long lists.
(function () {
  'use strict';
  var SEARCH_FROM = 12; // options before a search field is shown
  var POPOVER_SEARCH_FROM = 30; // on a phone the keyboard hides a short list
  var GAP = 6, MARGIN = 8, MIN_HEIGHT = 160, MIN_WIDTH = 220, MAX_WIDTH = 380;
  var current = null;

  function el(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; }
  function rectOf(anchor) { return anchor && typeof anchor.getBoundingClientRect === 'function' ? anchor.getBoundingClientRect() : anchor; }

  function close() {
    if (!current) return;
    var c = current; current = null;
    document.removeEventListener('keydown', c.onKey, true);
    window.removeEventListener('resize', c.onResize);
    window.removeEventListener('blur', close);
    if (c.root.parentNode) c.root.parentNode.removeChild(c.root);
    if (c.onClose) c.onClose();
  }

  /**
   * options: [{ label, value?, detail? }] (value defaults to label); current: the selected value.
   * style: 'menu' (anchored, desktop), 'sheet' (bottom sheet, phones) or 'popover' (anchored, with rows sized for a finger).
   */
  function open(config) {
    close();
    var options = (config.options || []).map(function (o) { return typeof o === 'string' ? { label: o, value: o } : Object.assign({ value: o.label }, o); });
    var sheet = config.style === 'sheet', popover = config.style === 'popover';
    var root = el('div', 'rd-root ' + (sheet ? 'rd-sheet-mode' : 'rd-menu-mode') + (popover ? ' rd-popover-mode' : ''));
    var backdrop = el('div', 'rd-backdrop');
    var panel = el('div', sheet ? 'rd-sheet' : 'rd-menu');
    panel.setAttribute('role', 'dialog');
    if (config.title) panel.setAttribute('aria-label', config.title);
    root.appendChild(backdrop); root.appendChild(panel);
    if (sheet && config.title) panel.appendChild(el('div', 'rd-title', config.title));
    var search = null;
    if (options.length > (popover ? POPOVER_SEARCH_FROM : SEARCH_FROM)) {
      search = el('input', 'rd-search');
      search.type = 'search';
      search.placeholder = 'Search ' + options.length + ' ' + (config.noun || 'items') + '…';
      search.setAttribute('aria-label', 'Search');
      panel.appendChild(search);
    }
    var list = el('div', 'rd-list');
    list.setAttribute('role', 'listbox');
    panel.appendChild(list);
    var empty = el('div', 'rd-empty', 'No matches');
    if (sheet) { var cancel = el('button', 'rd-cancel', 'Cancel'); cancel.type = 'button'; cancel.addEventListener('click', close); panel.appendChild(cancel); }

    var shown = [], active = -1, width = window.innerWidth;
    // On a phone the keyboard changes only the height; turning the phone changes the width.
    function onResize() { if (!(sheet || popover) || window.innerWidth !== width) close(); }
    function pick(option) { close(); if (config.onPick) config.onPick(option.value, option); }
    function setActive(i, scroll) {
      if (active >= 0 && shown[active]) shown[active].node.classList.remove('rd-active');
      active = Math.max(-1, Math.min(shown.length - 1, i));
      if (active >= 0) { shown[active].node.classList.add('rd-active'); if (scroll) shown[active].node.scrollIntoView({ block: 'nearest' }); }
    }
    function render(query) {
      var q = String(query || '').trim().toLowerCase();
      list.textContent = ''; shown = []; active = -1;
      options.forEach(function (o) {
        if (q && String(o.label).toLowerCase().indexOf(q) < 0) return;
        var isCurrent = o.value === config.current;
        var item = el('div', 'rd-item' + (isCurrent ? ' rd-current' : ''));
        item.setAttribute('role', 'option');
        item.setAttribute('aria-selected', isCurrent ? 'true' : 'false');
        item.appendChild(el('span', 'rd-check', isCurrent ? '✓' : ''));
        item.appendChild(el('span', 'rd-label', o.label));
        if (o.detail) item.appendChild(el('span', 'rd-detail', o.detail));
        item.addEventListener('click', function (e) { e.stopPropagation(); pick(o); });
        item.addEventListener('mousemove', function () { var i = shown.findIndex(function (s) { return s.node === item; }); if (i !== active) setActive(i, false); });
        list.appendChild(item);
        shown.push({ node: item, option: o });
      });
      if (!shown.length) list.appendChild(empty);
      var cur = shown.findIndex(function (s) { return s.option.value === config.current; });
      setActive(q ? 0 : cur, true);
    }

    function onKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); setActive(active + (e.key === 'ArrowDown' ? 1 : -1), true); return; }
      if (e.key === 'Enter' && shown[active]) { e.preventDefault(); e.stopPropagation(); pick(shown[active].option); return; }
      // Typing goes to the search field; other app shortcuts stay off while the list is open.
      if (search && document.activeElement !== search && e.key.length === 1 && !e.metaKey && !e.ctrlKey) search.focus();
      e.stopPropagation();
    }
    // Close on a press outside (mousedown, so the press that opened the list never closes it).
    backdrop.addEventListener('mousedown', function (e) { e.preventDefault(); close(); });
    backdrop.addEventListener('touchstart', function (e) { e.preventDefault(); close(); }, { passive: false });
    if (search) search.addEventListener('input', function () { render(search.value); });

    document.body.appendChild(root);
    render('');
    if (!sheet) place(panel, rectOf(config.anchor), options, popover ? root.clientHeight : window.innerHeight);
    if (active >= 0) shown[active].node.scrollIntoView({ block: 'center' }); // now that the list has its final height
    current = { root: root, onKey: onKey, onClose: config.onClose, onResize: onResize };
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onResize);
    if (!sheet && !popover) window.addEventListener('blur', close); // on phones an ad or the keyboard takes the focus
    if (search && !sheet && !popover) search.focus({ preventScroll: true });
    return close;
  }

  // Below the anchor when it fits (else above, whichever side has more room), inside the window.
  function place(panel, r, options, vh) {
    var vw = window.innerWidth;
    var longest = options.reduce(function (n, o) { return Math.max(n, String(o.label).length + (o.detail ? String(o.detail).length + 4 : 0)); }, 0);
    var width = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, Math.max(r ? r.width : 0, longest * 7.4 + 64)));
    var below = r ? vh - r.bottom - GAP - MARGIN : vh - 2 * MARGIN;
    var above = r ? r.top - GAP - MARGIN : 0;
    var natural = panel.scrollHeight;
    var downward = below >= Math.min(natural, MIN_HEIGHT) || below >= above;
    var height = Math.min(natural, Math.max(MIN_HEIGHT, downward ? below : above));
    var left = r ? Math.min(Math.max(MARGIN, r.left), vw - width - MARGIN) : (vw - width) / 2;
    var top = !r ? (vh - height) / 2 : downward ? r.bottom + GAP : r.top - GAP - height;
    panel.style.width = width + 'px';
    panel.style.maxHeight = height + 'px';
    panel.style.left = left + 'px';
    panel.style.top = Math.max(MARGIN, top) + 'px';
    if (r) panel.style.transformOrigin = Math.round(r.left + r.width / 2 - left) + 'px ' + (downward ? 'top' : 'bottom');
  }

  /**
   * A small dialog (centred on desktop, a bottom sheet on phones) for entering a value or following a
   * sign-in: { title, message, fields: [{ name, label, placeholder, secret, multiline, file, accept, fill, value }], code, link: { label, url },
   * primary: { label, run(values) -> Promise }, secondary: { label, run }, style }. run() rejecting shows its
   * message in the dialog; resolving closes it. Returns { close, update({ message, code, error, busy }) }.
   */
  function dialog(config) {
    close();
    var sheet = config.style === 'sheet';
    var root = el('div', 'rd-root ' + (sheet ? 'rd-sheet-mode' : 'rd-dialog-mode'));
    var backdrop = el('div', 'rd-backdrop'), panel = el('div', sheet ? 'rd-sheet rd-form' : 'rd-dialog rd-form');
    panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-modal', 'true');
    root.appendChild(backdrop); root.appendChild(panel);
    var body = el('div', 'rd-form-body');
    panel.appendChild(body);
    if (config.title) { var t = el('div', 'rd-form-title', config.title); body.appendChild(t); panel.setAttribute('aria-label', config.title); }
    var message = el('div', 'rd-form-message', config.message || ''); body.appendChild(message);
    var code = el('div', 'rd-form-code', config.code || ''); code.style.display = config.code ? '' : 'none'; body.appendChild(code);
    if (config.link) {
      var a = el('a', 'rd-form-link', config.link.label); a.href = config.link.url; a.target = '_blank'; a.rel = 'noopener';
      a.addEventListener('click', function (e) { e.stopPropagation(); }); body.appendChild(a);
    }
    var inputs = {};
    (config.fields || []).forEach(function (f) {
      var label = el('label', 'rd-form-field');
      label.appendChild(el('span', '', f.label || ''));
      var input = f.multiline ? el('textarea') : el('input');
      if (f.file) input.type = 'file';
      else if (!f.multiline) input.type = f.secret ? 'password' : 'text';
      if (f.multiline) input.rows = 8;
      if (f.file && f.accept) input.setAttribute('accept', f.accept);
      // A file field fills another field (fill: its name) with the file's text — used for
      // pasting a WireGuard .conf by choosing the file instead. Content is never logged.
      if (f.file && f.fill) input.addEventListener('change', function () {
        var file = input.files && input.files[0];
        if (!file) return;
        if (file.size > 65536) { update({ error: 'That file is too large to be a configuration file.' }); try { input.value = ''; } catch (e) {} return; }
        var reader = new FileReader();
        reader.onload = function () { var target = inputs[f.fill]; if (target) target.value = String(reader.result || ''); update({ error: '' }); changed(); };
        reader.onerror = function () { update({ error: 'That file could not be read.' }); };
        try { reader.readAsText(file); } catch (e) { update({ error: 'That file could not be read.' }); }
      });
      input.placeholder = f.placeholder || ''; if (!f.file) input.value = f.value || '';
      input.autocomplete = 'off'; input.spellcheck = false; input.setAttribute('autocapitalize', 'off');
      // Hidden fields hold text a file field fills in (e.g. an .ovpn file) without showing it.
      if (f.hidden) label.style.display = 'none';
      if (!f.file) input.addEventListener('input', function () { changed(); });
      label.appendChild(input); body.appendChild(label); inputs[f.name] = input;
    });
    // onChange(values, update): lets a form describe what was entered (e.g. a detected location).
    function changed() { if (typeof config.onChange === 'function') { try { config.onChange(values(), update); } catch (e) { /* display only */ } } }
    var status = el('div', 'rd-form-status'); body.appendChild(status);
    var actions = el('div', 'rd-form-actions'); panel.appendChild(actions);
    function values() { var out = {}; Object.keys(inputs).forEach(function (k) { out[k] = inputs[k].value; }); return out; }
    function update(u) {
      if ('message' in u) message.textContent = u.message || '';
      if ('code' in u) { code.textContent = u.code || ''; code.style.display = u.code ? '' : 'none'; }
      if ('error' in u || 'status' in u) { status.textContent = u.error || u.status || ''; status.classList.toggle('rd-error', !!u.error); }
      if ('busy' in u) actions.querySelectorAll('button').forEach(function (b) { if (b.dataset.primary) b.disabled = !!u.busy; });
    }
    function button(spec, primary) {
      var b = el('button', primary ? 'rd-btn rd-btn-primary' : 'rd-btn', spec.label); b.type = 'button';
      if (primary) b.dataset.primary = '1';
      b.addEventListener('click', function (e) {
        e.stopPropagation();
        if (!spec.run) return close();
        var result = spec.run(values(), update);
        if (!result || typeof result.then !== 'function') return result === false ? undefined : close();
        update({ busy: true, error: '' });
        result.then(function (keepOpen) { if (keepOpen === true) update({ busy: false }); else close(); }, function (err) { update({ busy: false, error: err && err.message || 'Something went wrong.' }); });
      });
      return b;
    }
    actions.appendChild(button(config.secondary || { label: 'Cancel' }, false));
    if (config.primary) actions.appendChild(button(config.primary, true));
    function onKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
      if (e.key === 'Enter' && config.primary && document.activeElement && document.activeElement.tagName === 'INPUT') { e.preventDefault(); actions.lastChild.click(); }
      e.stopPropagation(); // typing never reaches the app's shortcuts
    }
    backdrop.addEventListener('mousedown', function (e) { e.preventDefault(); close(); });
    document.body.appendChild(root);
    current = { root: root, onKey: onKey, onClose: config.onClose };
    document.addEventListener('keydown', onKey, true);
    var first = body.querySelector('input'); if (first && !sheet) first.focus();
    return { close: close, update: update };
  }

  window.__relayDropdown = Object.freeze({ open: open, dialog: dialog, close: close, isOpen: function () { return !!current; } });
})();
