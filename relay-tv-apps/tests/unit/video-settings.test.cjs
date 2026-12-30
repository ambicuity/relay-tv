'use strict';
// The phone's Video player page and licence notices (shell/mobile-settings.js).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadUmd } = require('./load-umd.cjs');
const S = loadUmd('mobile-settings.js', { Object, String, Array, Boolean });
const row = (label, icon, x) => ({ label, icon, ...x });
const env = (x) => ({ config: {}, row, open() {}, ...x });
const labels = (groups) => [...groups].flatMap((g) => [...g.rows].map((r) => r.label));

test('the page is listed only where there is something to choose', () => {
  const main = [{ title: 'Advanced', rows: ['User interface', 'Video player', 'EPG', 'DVR server'].map((label) => ({ label })) }], video = [{ title: 'Video engine', rows: [row('Automatic')] }];
  assert.deepEqual(labels(S.apply(main, null, env({ video }))), ['User interface', 'Video player', 'EPG']);
  assert.deepEqual(labels(S.apply(main, null, env({ video: [] }))), ['User interface', 'EPG']);
  assert.equal(S.apply([], 'Video player', env({ video })), video);
  assert.match(S.apply([], 'Video player', env({ video: [] }))[0].footer, /not available/);
});
test('each engine brings its licence notice', () => {
  const opened = [], vlc = S.apply([], 'Acknowledgements', env({ engine: 'VLC', open: (u) => opened.push(u) })), media3 = S.apply([], 'Acknowledgements', env({ engine: 'Media3' }));
  const notice = vlc.find((g) => g.title === 'VLC'); assert.match(notice.footer, /Lesser General Public License 2\.1/); [...notice.rows].forEach((r) => r.click()); assert.match(opened.join(' '), /gnu\.org.*videolan\.org/);
  assert.ok(!labels(vlc).some((l) => /Media3/.test(l))); assert.ok(labels(media3).includes('AndroidX Media3 — Apache 2.0')); assert.ok(!media3.some((g) => g.title === 'VLC'));
});
