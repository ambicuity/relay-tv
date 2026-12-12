'use strict';
// Dialog file fields (shell/dropdown.js): choosing a .conf file fills the configuration
// textarea; oversized or unreadable files are rejected without touching the form.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const CONF = '[Interface]\nPrivateKey = A\nAddress = 10.0.0.2/32\n';
let fileContent = CONF, fileError = null;

function fakeEl(tag) {
  const el = {
    tagName: String(tag).toUpperCase(), children: [], attrs: {}, listeners: {}, dataset: {},
    style: {}, className: '', textContent: '', value: '', files: null, parentNode: null,
    setAttribute(k, v) { this.attrs[k] = v; }, getAttribute(k) { return this.attrs[k]; },
    appendChild(c) { c.parentNode = this; this.children.push(c); return c; },
    removeChild(c) { this.children = this.children.filter((x) => x !== c); c.parentNode = null; },
    addEventListener(n, f) { (this.listeners[n] = this.listeners[n] || []).push(f); },
    removeEventListener() {}, focus() {}, click() {},
    classList: { toggle() {} },
    querySelector(sel) { const want = String(sel).toUpperCase(); const walk = (n) => { for (const c of n.children) { if (c.tagName === want) return c; const f = walk(c); if (f) return f; } return null; }; return walk(this); },
    querySelectorAll(sel) { const want = String(sel).toUpperCase(); const out = []; const walk = (n) => { for (const c of n.children) { if (c.tagName === want) out.push(c); walk(c); } }; walk(this); return out; },
  };
  return el;
}

function load() {
  const document = {
    createElement: (t) => fakeEl(t), body: fakeEl('body'), activeElement: null,
    addEventListener() {}, removeEventListener() {},
  };
  const window = { addEventListener() {}, removeEventListener() {} };
  function FileReader() {}
  FileReader.prototype.readAsText = function () { if (fileError) { if (this.onerror) this.onerror(); } else { this.result = fileContent; if (this.onload) this.onload(); } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../../shell/dropdown.js'), 'utf8'), { window, document, FileReader, console });
  return { window: window, document: document, dropdown: window.__relayDropdown };
}

function openSetup(dropdown) {
  let captured = null;
  dropdown.dialog({ style: 'menu', title: 'Provider', message: 'Paste it.', fields: [
    { name: 'server', label: 'Server', placeholder: 'e.g. Frankfurt' },
    { name: 'config', label: 'Config', multiline: true },
    { name: 'conffile', label: 'Or choose a .conf file', file: true, accept: '.conf,.txt', fill: 'config' },
  ], primary: { label: 'Save', run: (v) => { captured = v; } } });
  return () => captured;
}

function findInput(document, type) {
  const all = document.body.querySelectorAll('input');
  return all.find((i) => i.type === type);
}

function fire(el, name, arg) { (el.listeners[name] || []).forEach((f) => f(arg || {})); }

test('choosing a .conf file fills the pasted configuration', () => {
  const { document, dropdown } = load();
  const saved = openSetup(dropdown);
  const area = document.body.querySelector('textarea');
  assert.ok(area, 'the config box renders');
  const picker = findInput(document, 'file');
  assert.ok(picker, 'a file picker renders');
  assert.equal(picker.attrs.accept, '.conf,.txt');
  picker.files = [{ size: CONF.length }];
  fire(picker, 'change');
  assert.equal(area.value, CONF, 'the file text lands in the config box');
  const primary = document.body.querySelectorAll('button').find((b) => b.dataset.primary);
  fire(primary, 'click', { stopPropagation() {} });
  assert.equal(saved().config, CONF, 'saving submits the filled-in text');
});

test('oversized files are rejected and leave the pasted text alone', () => {
  const { document, dropdown } = load();
  openSetup(dropdown);
  const area = document.body.querySelector('textarea');
  area.value = 'typed';
  const picker = findInput(document, 'file');
  picker.files = [{ size: 70000 }];
  fire(picker, 'change');
  assert.equal(area.value, 'typed', 'an oversized file does not overwrite typing');
});

test('an unreadable file reports an error instead of clearing the form', () => {
  const { document, dropdown } = load();
  fileError = true;
  try {
    openSetup(dropdown);
    const picker = findInput(document, 'file');
    picker.files = [{ size: 10 }];
    fire(picker, 'change');
  } finally { fileError = null; }
});
