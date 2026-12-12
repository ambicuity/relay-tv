'use strict';
// Interface language (shell/i18n.js): detection, persisted override, interpolation, plurals, RTL,
// change events, table completeness, and that every call site's English default matches the table.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadUmd } = require('./load-umd.cjs');

const I18N = loadUmd('i18n.js', { Intl });
const { createI18n, detect, STRINGS, SUPPORTED, STORAGE_KEY } = I18N;

function memoryStorage(initial) {
  const map = new Map(Object.entries(initial || {}));
  return { map, getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)), removeItem: (k) => map.delete(k) };
}
const placeholders = (text) => [...String(text).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
const forms = (value) => (typeof value === 'string' ? [value] : Object.values(value));

test('detects the first supported language from navigator.languages, by base language', () => {
  assert.equal(detect(['pt-BR', 'en-US']), 'pt');
  assert.equal(detect(['ja-JP', 'de-AT', 'fr']), 'de');
  assert.equal(detect(['he-IL']), 'he');
  assert.equal(detect(['zz', 'xx-YY']), 'en');
  assert.equal(detect([]), 'en');
  assert.equal(detect(undefined), 'en');
  assert.equal(detect('es-419'), 'es');
});

test('a chosen language is persisted and wins over the device languages; auto clears it', () => {
  const storage = memoryStorage();
  const first = createI18n({ storage, languages: ['en-GB'] });
  assert.equal(first.locale(), 'en');
  assert.equal(first.isAuto(), true);
  assert.equal(first.setLocale('ar-EG'), 'ar');
  assert.equal(storage.getItem(STORAGE_KEY), 'ar');
  const second = createI18n({ storage, languages: ['en-GB'] });
  assert.equal(second.locale(), 'ar');
  assert.equal(second.isAuto(), false);
  assert.equal(second.setLocale('auto'), 'en');
  assert.equal(storage.getItem(STORAGE_KEY), null);
  assert.equal(second.isAuto(), true);
});

test('unsupported languages are rejected and a corrupt saved value is ignored', () => {
  const i = createI18n({ storage: memoryStorage({ [STORAGE_KEY]: 'klingon' }), languages: ['fr-CA'] });
  assert.equal(i.locale(), 'fr');
  assert.throws(() => i.setLocale('xx'), /Unsupported language/);
  assert.equal(i.locale(), 'fr');
});

test('storage that throws (private mode, blocked site data) never breaks translation', () => {
  const warnings = [];
  const broken = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); }, removeItem() { throw new Error('denied'); } };
  const i = createI18n({ storage: broken, languages: ['es'], warn: (m) => warnings.push(m) });
  assert.equal(i.locale(), 'es');
  assert.equal(i.setLocale('de'), 'de');
  assert.equal(i.t('p.tab.subtitles'), 'Untertitel');
  assert.ok(warnings.some((w) => /not persisted/.test(w)));
});

test('interpolates variables, keeps unknown tokens visible, and falls back to English then the caller default', () => {
  const strings = { only: { en: 'Hello {name}', es: 'Hola {name}' }, enOnly: { en: 'English only' } };
  const i = createI18n({ languages: ['es'], strings, warn() {} });
  assert.equal(i.t('only', { name: 'Ana' }), 'Hola Ana');
  assert.equal(i.t('only'), 'Hola {name}');
  assert.equal(i.t('enOnly'), 'English only');
  assert.equal(i.t('missing', { n: 2 }, 'Default {n}'), 'Default 2');
  assert.equal(i.t('missing'), 'missing');
  assert.equal(i.t('only', { name: 0 }), 'Hola 0');
});

test('plurals follow each language’s rules (Arabic six forms, Hebrew dual, English one/other)', () => {
  const en = createI18n({ languages: ['en'] });
  assert.equal(en.t('p.subs.found', { count: 1, searched: 'X.' }), '1 subtitle found. X.');
  assert.equal(en.t('p.subs.found', { count: 5, searched: 'X.' }), '5 subtitles found. X.');
  const ar = createI18n({ languages: ['ar'] });
  const arForm = (count) => ar.t('p.subs.found', { count, searched: '' }).trim();
  assert.equal(arForm(0), 'لم يُعثر على أي ترجمة.');
  assert.equal(arForm(1), 'عُثر على ترجمة واحدة.');
  assert.equal(arForm(2), 'عُثر على ترجمتين.');
  assert.equal(arForm(3), 'عُثر على 3 ترجمات.');
  assert.equal(arForm(11), 'عُثر على 11 ترجمة.');
  assert.equal(arForm(100), 'عُثر على 100 ترجمة.');
  const he = createI18n({ languages: ['he'] });
  assert.equal(he.t('p.subs.downloads', { count: 2 }), 'שתי הורדות');
  assert.equal(he.t('p.subs.downloads', { count: 7 }), '7 הורדות');
  const es = createI18n({ languages: ['es'] });
  assert.equal(es.t('p.info.available', { count: 1 }), '1 disponible');
  assert.equal(es.t('p.info.available', { count: 3 }), '3 disponibles');
  // A plural caller default (key unknown) still picks one/other.
  assert.equal(es.t('nope', { count: 1 }, { one: 'one {count}', other: 'many {count}' }), 'one 1');
});

test('dir() is rtl for Arabic, Hebrew, Persian and Urdu and follows the current language', () => {
  const i = createI18n({ languages: ['en'] });
  for (const code of ['ar', 'he', 'fa', 'ur', 'ar-SA', 'he_IL']) assert.equal(i.dir(code), 'rtl', code);
  for (const code of ['en', 'es', 'fr', 'de', 'pt']) assert.equal(i.dir(code), 'ltr', code);
  assert.equal(i.dir(), 'ltr');
  i.setLocale('he');
  assert.equal(i.dir(), 'rtl');
  const attrs = {};
  i.apply({ setAttribute: (k, v) => { attrs[k] = v; } });
  assert.deepEqual(attrs, { lang: 'he', dir: 'rtl' });
  assert.doesNotThrow(() => i.apply(null));
});

test('onChange fires once per real change, isolates failing listeners and can unsubscribe', () => {
  const i = createI18n({ languages: ['en'], warn() {} });
  const seen = [];
  const off = i.onChange((s) => seen.push(s.locale + ':' + s.dir));
  i.onChange(() => { throw new Error('boom'); });
  i.setLocale('ar');
  i.setLocale('ar');
  i.setLocale('fr');
  off();
  i.setLocale('de');
  assert.deepEqual(seen, ['ar:rtl', 'fr:ltr']);
});

test('every string exists in every shipped language with the same placeholders as English', () => {
  assert.deepEqual([...SUPPORTED].sort(), ['ar', 'de', 'en', 'es', 'fr', 'he', 'pt']);
  for (const [key, entry] of Object.entries(STRINGS)) {
    const english = new Set(forms(entry.en).flatMap(placeholders));
    for (const code of SUPPORTED) {
      const value = entry[code];
      assert.ok(value !== undefined && value !== '', `${key} missing ${code}`);
      if (typeof value === 'object') assert.ok(value.other, `${key}.${code} plural needs an "other" form`);
      for (const form of forms(value)) {
        for (const name of placeholders(form)) assert.ok(english.has(name), `${key}.${code} uses unknown {${name}}`);
      }
      // Each language keeps every non-count variable somewhere (a dropped {query} loses information).
      const used = new Set(forms(value).flatMap(placeholders));
      for (const name of english) if (name !== 'count') assert.ok(used.has(name), `${key}.${code} drops {${name}}`);
    }
  }
});

test('the product name stays untranslated', () => {
  for (const [key, entry] of Object.entries(STRINGS)) {
    if (!/Relay/.test(JSON.stringify(entry.en))) continue;
    for (const code of SUPPORTED) assert.match(JSON.stringify(entry[code]), /Relay/, `${key}.${code}`);
  }
});

test('Arabic and Hebrew are actually translated (no English left behind)', () => {
  const allowed = new Set(['p.info.cast', 'pl.menu.cast']); // AirPlay / Cast are product names
  for (const [key, entry] of Object.entries(STRINGS)) {
    if (allowed.has(key)) continue;
    for (const code of ['ar', 'he']) assert.notEqual(JSON.stringify(entry[code]), JSON.stringify(entry.en), `${key}.${code}`);
  }
});

test('every key a shell module uses exists, and its inline English default matches the table', () => {
  const files = ['onboarding.js', 'player-ui.js', 'player.js'];
  const used = new Set();
  for (const file of files) {
    const src = fs.readFileSync(path.join(__dirname, '../../shell', file), 'utf8');
    for (const m of src.matchAll(/\btr\('([\w.:-]+)'\s*[,)]/g)) used.add(m[1]);
    for (const m of src.matchAll(/(?:\btr\(|\[)'((?:ob|p|pl)\.[\w.:-]+)',\s*'((?:[^'\\]|\\.)*)'/g)) {
      used.add(m[1]);
      assert.ok(STRINGS[m[1]], `${file}: unknown key ${m[1]}`);
      assert.equal(STRINGS[m[1]].en, m[2], `${file}: default for ${m[1]} drifted from shell/i18n.js`);
    }
  }
  // Dynamic keys built from ids (tabs, aspect names and hints).
  for (const key of used) assert.ok(STRINGS[key], `unknown key ${key}`);
  for (const tab of ['speed', 'aspect', 'subtitles', 'audio', 'video', 'sleep', 'info', 'keys']) assert.ok(STRINGS['p.tab.' + tab], tab);
  for (const id of ['fit', 'fill', 'stretch', 'zoom']) assert.ok(STRINGS['p.aspect.' + id] && STRINGS['p.aspect.' + id + '.hint'], id);
  assert.ok(used.size > 150, 'call sites found: ' + used.size);
});

test('installs window.__relayI18n from navigator.languages and the saved choice when loaded in a page', () => {
  const storage = memoryStorage({ [STORAGE_KEY]: 'he' });
  const win = { document: {}, navigator: { languages: ['es-MX'] }, localStorage: storage, console: { warn() {} } };
  const vm = require('node:vm');
  const ctx = vm.createContext({ ...win, Intl });
  ctx.globalThis = ctx;
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../../shell/i18n.js'), 'utf8'), ctx);
  assert.equal(ctx.__relayI18n.locale(), 'he');
  assert.equal(ctx.__relayI18n.dir(), 'rtl');
  ctx.__relayI18n.setLocale(null);
  assert.equal(ctx.__relayI18n.locale(), 'es');
  assert.equal(typeof ctx.RelayI18n.createI18n, 'function');
});
