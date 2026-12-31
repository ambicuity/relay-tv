'use strict';
// Phone Settings with a connected playlist (shell/mobile-settings.js): no prototype content.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadUmd } = require('./load-umd.cjs');
const S = loadUmd('mobile-settings.js');
const opened = [];
const env = (config = {}) => ({ config: { version: '2.0.0', ...config }, row: (label, icon, x) => ({ label, icon, ...x }), open: (url) => opened.push(url) });
const labels = (groups) => groups.flatMap((g) => g.rows.map((r) => r.label));
const rows = (...names) => names.map((label) => ({ label }));

test('the main list drops the invented plan, device id and pages that do nothing', () => {
  const out = S.apply([
    { title: 'Subscription', rows: rows('Relay Plus') },
    { title: 'Playlists', rows: rows('Mine', 'Add playlist') },
    { title: 'Advanced', rows: rows('General', 'User interface', 'Video player', 'Backup', 'EPG', 'DVR server') },
    { title: 'Support', footer: 'Relay 2.0 (210) · Device ID 4QZU-NYFA-YCNC', rows: rows('Help', 'Rate the app', 'Terms and Conditions') },
  ], null, env());
  assert.equal(labels(out).join(), 'Mine,Add playlist,User interface,EPG,Help,Terms and Conditions');
  assert.equal(out.at(-1).footer, 'Relay TV 2.0.0');
});

test('legal and support links appear only with a real https address, and open it', () => {
  assert.equal(labels(S.apply([], 'Terms and Conditions', env())).join(), '');
  assert.equal(labels(S.apply([], 'Terms and Conditions', env({ privacyUrl: 'javascript:alert(1)' }))).join(), '');
  const out = S.apply([], 'Terms and Conditions', env({ privacyUrl: 'https://relay.example/privacy' }));
  assert.equal(labels(out).join(), 'Privacy policy');
  out[1].rows[0].click();
  assert.equal(opened.join(), 'https://relay.example/privacy');
  assert.ok(labels(S.apply([], 'Help', env({ supportUrl: 'https://relay.example/help' }))).includes('Contact support'));
});

test('mock-up pages say they are unavailable instead of pretending to connect', () => {
  const out = S.apply([{ title: 'On your network', rows: rows('Living Room NAS · 192.168.1.20') }], 'DVR server', env());
  assert.equal(labels(out).join(), '');
  assert.match(out[0].footer, /not available/);
});

test('menus drop Recordings and the locks, and Reload really refreshes', () => {
  let refreshed = 0;
  const items = S.menuItems([{ label: 'Recordings' }, { label: 'Downloads' }, { sep: 1 }, { label: 'Show locked' }, { label: 'Reload playlist', run() {} }], () => { refreshed += 1; });
  assert.equal(items.map((i) => i.label || '-').join(), 'Downloads,-,Reload playlist');
  items[2].run();
  assert.equal(refreshed, 1);
});

test('User interface keeps only what the phone guide really applies', () => {
  const out = S.apply([
    { title: 'Advanced customizations', rows: rows('Home sections', 'App launch action') },
    { title: 'EPG style', rows: rows('Colorful', 'Greyscale') },
    { title: 'EPG layout', rows: rows('List', 'Grid') },
  ], 'User interface', env());
  assert.equal(labels(out).join(), 'Home sections,List,Grid');
});

test('the live player has no Record button, because phones cannot record', () => {
  assert.equal(S.playerButtons([{ label: 'Record' }, { label: 'Recording' }, { label: 'Full Screen' }]).map((b) => b.label).join(), 'Full Screen');
});

test('an M3U playlist is not described as an Xtream account', () => {
  const page = [{ rows: rows('Name').concat([{ label: 'Type', value: 'Xtream Codes' }]) }, { title: 'Account', rows: rows('Expires', 'Connections') }, { title: 'Library', rows: rows('Movies') }];
  const out = S.playlistPage(page, { typeLabel: 'M3U', server: 'M3U playlist' });
  assert.equal(out.map((g) => g.title || '-').join(), '-,Library');
  assert.equal(out[0].rows[1].value, 'M3U');
  assert.equal(S.playlistPage(page, { typeLabel: 'Plex', server: 'Attic' })[0].rows[1].value, 'Plex');
  assert.equal(S.playlistPage(page, { server: 'tv.example' }), page);
});

test('Help and Terms describe what the phone app does', () => {
  const text = (sub) => JSON.stringify(S.apply([], sub, env()));
  assert.doesNotMatch(text('Help'), /or file/);
  assert.match(text('Terms and Conditions'), /VPN/);
  assert.match(text('Terms and Conditions'), /Send to TV/);
});

test('an app that cannot open a VPN tunnel (iPhone) does not offer or mention VPN', () => {
  const main = [{ title: 'Network', rows: rows('VPN', 'VPN settings') }, { title: 'Support', rows: rows('Help') }];
  assert.equal(labels(S.apply(main, null, { ...env(), vpn: false })).join(), 'Help');
  assert.equal(labels(S.apply(main, null, env())).join(), 'VPN,VPN settings,Help');
  assert.doesNotMatch(JSON.stringify(S.apply([], 'Terms and Conditions', { ...env(), vpn: false })), /VPN/);
});
