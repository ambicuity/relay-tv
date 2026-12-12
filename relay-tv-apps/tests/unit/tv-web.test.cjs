'use strict';
// Samsung (Tizen) / LG (webOS) builds: remote keymap and platform helpers (shell/tv-shell.js), and the
// generated config.xml / appinfo.json (scripts/build-tv-web.mjs).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { loadUmd } = require('./load-umd.cjs');

const TV = loadUmd('tv-shell.js');
const buildScript = () => import(pathToFileURL(path.join(__dirname, '../../scripts/build-tv-web.mjs')).href);

test('platform detection: Tizen, webOS, Capacitor Android, plain web', () => {
  assert.equal(TV.detect({ tizen: {}, navigator: { userAgent: '' } }), 'tizen');
  assert.equal(TV.detect({ navigator: { userAgent: 'Mozilla/5.0 (SMART-TV; LINUX; Tizen 6.0) AppleWebKit/537.36' } }), 'tizen');
  assert.equal(TV.detect({ webOS: {}, navigator: { userAgent: '' } }), 'webos');
  assert.equal(TV.detect({ PalmSystem: {}, navigator: { userAgent: '' } }), 'webos');
  assert.equal(TV.detect({ navigator: { userAgent: 'Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36' } }), 'webos');
  assert.equal(TV.detect({ Capacitor: { isNativePlatform: () => true, getPlatform: () => 'android' }, navigator: { userAgent: '' } }), 'android');
  assert.equal(TV.detect({ Capacitor: { isNativePlatform: () => false }, navigator: { userAgent: 'Chrome' } }), 'web');
});

test('remote keyCodes map onto tv-shell actions on Tizen and webOS', () => {
  const cases = [
    [10009, 'Back'], [461, 'Back'], [10252, 'MediaPlayPause'], [415, 'MediaPlay'], [19, 'MediaPause'], [413, 'MediaStop'],
    [417, 'MediaFastForward'], [412, 'MediaRewind'], [427, 'ChannelUp'], [428, 'ChannelDown'], [403, 'ColorF0Red'],
    [13, 'Enter'], [37, 'ArrowLeft'], [38, 'ArrowUp'], [39, 'ArrowRight'], [40, 'ArrowDown'],
  ];
  for (const platform of ['tizen', 'webos']) {
    for (const [keyCode, name] of cases) assert.equal(TV.keyName({ keyCode, key: 'Unidentified' }, platform), name, `${platform} ${keyCode}`);
    for (let d = 0; d <= 9; d++) assert.equal(TV.keyName({ keyCode: 48 + d, key: 'Unidentified' }, platform), String(d));
    assert.equal(TV.keyName({ keyCode: 65, key: 'a' }, platform), 'a');
  }
  // Android TV / desktop keep the browser's key names (keyCode 19 is not "pause" there).
  assert.equal(TV.keyName({ keyCode: 19, key: 'Pause' }, 'android'), 'Pause');
  assert.equal(TV.keyName({ keyCode: 427, key: 'ChannelUp' }, 'web'), 'ChannelUp');
});

test('Tizen key registration: media, colour, channel and digit keys, skipping unsupported ones', () => {
  const registered = [];
  const win = { tizen: { tvinputdevice: {
    getSupportedKeys: () => TV.TIZEN_KEYS.filter((k) => k !== 'ColorF3Blue').map((name) => ({ name })),
    registerKey: (k) => { if (k === 'MediaStop') throw new Error('not allowed'); registered.push(k); },
  } } };
  const origWarn = console.warn; console.warn = () => {};
  try { assert.deepEqual([...TV.registerKeys(win)], registered); } finally { console.warn = origWarn; }
  for (const k of ['MediaPlayPause', 'MediaPlay', 'MediaPause', 'MediaFastForward', 'MediaRewind', 'ChannelUp', 'ChannelDown', 'ColorF0Red', '0', '9']) assert.ok(registered.includes(k), k);
  assert.ok(!registered.includes('ColorF3Blue'));
  assert.ok(!registered.includes('MediaStop'));
  assert.equal(TV.registerKeys({}).length, 0);
});

test('exitApp uses each platform’s own exit, falling back to window.close', () => {
  const calls = [];
  const tizen = { tizen: { application: { getCurrentApplication: () => ({ exit: () => calls.push('tizen') }) } } };
  assert.equal(TV.exitApp(tizen, 'tizen'), 'tizen.exit');
  assert.equal(TV.exitApp({ webOS: { platformBack: () => calls.push('webos') } }, 'webos'), 'webOS.platformBack');
  assert.equal(TV.exitApp({ PalmSystem: { platformBack: () => calls.push('palm') } }, 'webos'), 'PalmSystem.platformBack');
  assert.equal(TV.exitApp({ Capacitor: { Plugins: { App: { exitApp: () => calls.push('cap') } } } }, 'android'), 'capacitor.exitApp');
  assert.equal(TV.exitApp({ close: () => calls.push('close') }, 'webos'), 'window.close');
  assert.deepEqual(calls, ['tizen', 'webos', 'palm', 'cap', 'close']);
});

// Minimal XML reader for the generated config.xml: elements with attributes, nesting checked.
function parseXml(xml) {
  assert.match(xml, /^<\?xml version="1\.0" encoding="UTF-8"\?>\n/);
  const body = xml.replace(/^<\?xml[^>]*\?>/, '').replace(/<!--[\s\S]*?-->/g, '');
  const rootNode = { name: '#root', attrs: {}, children: [], text: '' };
  const stack = [rootNode];
  const re = /<(\/?)([\w:.-]+)((?:\s+[\w:.-]+="[^"<>]*")*)\s*(\/?)>|([^<]+)/g;
  let m, consumed = 0;
  while ((m = re.exec(body))) {
    assert.equal(m.index, consumed, `unparsable XML near: ${body.slice(consumed, consumed + 40)}`);
    consumed = re.lastIndex;
    if (m[5] !== undefined) { stack[stack.length - 1].text += m[5].trim(); continue; }
    const [, close, name, attrText, selfClose] = m;
    if (close) { const open = stack.pop(); assert.equal(open.name, name, 'mismatched closing tag'); continue; }
    const attrs = {};
    for (const a of attrText.matchAll(/([\w:.-]+)="([^"]*)"/g)) { assert.ok(!(a[1] in attrs), `duplicate attribute ${a[1]}`); attrs[a[1]] = a[2]; }
    const node = { name, attrs, children: [], text: '' };
    stack[stack.length - 1].children.push(node);
    if (!selfClose) stack.push(node);
  }
  assert.equal(consumed, body.length);
  assert.equal(stack.length, 1, 'unclosed elements');
  assert.equal(rootNode.children.length, 1, 'one document element');
  return rootNode.children[0];
}

test('Tizen config.xml: widget, application id/package, privileges, landscape, icon, access', async () => {
  const { tizenConfigXml, APP } = await buildScript();
  const w = parseXml(tizenConfigXml({ version: '2.0.0' }));
  assert.equal(w.name, 'widget');
  assert.equal(w.attrs.xmlns, 'http://www.w3.org/ns/widgets');
  assert.equal(w.attrs['xmlns:tizen'], 'http://tizen.org/ns/widgets');
  assert.equal(w.attrs.version, '2.0.0');
  const all = (n) => w.children.filter((c) => c.name === n);
  const one = (n) => { const list = all(n); assert.equal(list.length, 1, n); return list[0]; };
  const app = one('tizen:application');
  assert.match(app.attrs.package, /^[A-Za-z0-9]{10}$/);
  assert.equal(app.attrs.id, `${app.attrs.package}.${APP.tizenAppName}`);
  assert.match(app.attrs.id, /^[A-Za-z0-9]{10}\.[A-Za-z0-9]{1,52}$/);
  assert.ok(app.attrs.required_version);
  assert.equal(one('tizen:profile').attrs.name, 'tv-samsung');
  assert.equal(one('content').attrs.src, 'index.html');
  assert.equal(one('icon').attrs.src, 'icon.png');
  assert.equal(one('name').text, 'Relay TV');
  assert.deepEqual(one('access').attrs, { origin: '*', subdomains: 'true' });
  const privileges = all('tizen:privilege').map((p) => p.attrs.name);
  assert.ok(privileges.includes('http://tizen.org/privilege/internet'));
  assert.ok(privileges.includes('http://tizen.org/privilege/tv.inputdevice'));
  assert.equal(one('tizen:setting').attrs['screen-orientation'], 'landscape');
  assert.throws(() => tizenConfigXml({ version: '2.0' }), /x\.y\.z/);
});

test('webOS appinfo.json: id, version, web type, main, icons, Back without history, 1080p', async () => {
  const { webosAppInfo } = await buildScript();
  const info = JSON.parse(JSON.stringify(webosAppInfo({ version: '2.0.0' })));
  assert.match(info.id, /^[a-z0-9]+(\.[a-z0-9-]+)+$/);
  assert.equal(info.version, '2.0.0');
  assert.equal(info.type, 'web');
  assert.equal(info.main, 'index.html');
  assert.equal(info.title, 'Relay TV');
  assert.equal(info.icon, 'icon.png');
  assert.equal(info.largeIcon, 'largeIcon.png');
  assert.equal(info.disableBackHistoryAPI, true);
  assert.equal(info.resolution, '1920x1080');
  assert.ok(info.vendor);
});

test('zip writer: valid signatures, CRC-32 and central directory', async () => {
  const { zip, crc32 } = await buildScript();
  assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926); // the standard CRC-32 check value
  const a = Buffer.from('<widget/>'), b = Buffer.alloc(4096, 'x');
  const out = zip([{ name: 'config.xml', data: a }, { name: 'shell/big.txt', data: b }]);
  assert.equal(out.readUInt32LE(0), 0x04034b50);
  const end = out.length - 22;
  assert.equal(out.readUInt32LE(end), 0x06054b50);
  assert.equal(out.readUInt16LE(end + 10), 2);
  const dirOffset = out.readUInt32LE(end + 16);
  assert.equal(out.readUInt32LE(dirOffset), 0x02014b50);
  assert.equal(out.readUInt32LE(dirOffset + 16), crc32(a));
  const zlib = require('node:zlib');
  // Second entry is deflated: inflate it back.
  const second = dirOffset + 46 + 'config.xml'.length;
  assert.equal(out.readUInt16LE(second + 10), 8);
  const localOff = out.readUInt32LE(second + 42), nameLen = out.readUInt16LE(localOff + 26), size = out.readUInt32LE(localOff + 18);
  assert.deepEqual(zlib.inflateRawSync(out.subarray(localOff + 30 + nameLen, localOff + 30 + nameLen + size)), b);
});
