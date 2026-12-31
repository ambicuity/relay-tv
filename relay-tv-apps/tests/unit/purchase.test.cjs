'use strict';
// The Mac App Store purchase (desktop/purchase.cjs) against a stand-in for Electron's inAppPurchase.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { createPurchase, createDockIcon, PRODUCT, ICONS } = require('../../desktop/purchase.cjs');

function setup(t, over = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-pro-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const finished = [], told = [], file = path.join(dir, 'pro.json'), receipt = path.join(dir, 'receipt');
  const store = Object.assign(new EventEmitter(), { canMakePayments: () => true, getReceiptURL: () => receipt, finishTransactionByDate: (d) => finished.push(d), getProducts: async () => [{ productIdentifier: PRODUCT, formattedPrice: '₹9' }], purchaseProduct: async () => true, restoreCompletedTransactions() {} }, over);
  const make = () => createPurchase({ store, file, notify: (o) => told.push(o), restoreMs: 40, buyMs: 40, warn() {} });
  const say = (transactionState, extra = {}) => store.emit('transactions-updated', {}, [{ transactionState, transactionDate: 'd1', payment: { productIdentifier: PRODUCT }, ...extra }]);
  return { store, make, say, finished, told, file, receipt };
}
// A receipt as Apple builds it: DER, with purchases as [product, cancelled date].
const der = (tag, ...parts) => { const body = Buffer.concat(parts), n = body.length, head = n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 255]; return Buffer.concat([Buffer.from([tag, ...head]), body]); };
const attr = (type, value) => der(0x30, der(2, Buffer.from([type >> 8, type & 255])), der(2, Buffer.from([1])), der(4, value));
const str = (tag, v) => der(tag, Buffer.from(v));
const receiptOf = (...bought) => {
  const list = der(0x31, attr(2, str(12, 'com.relaytv.mobile')), ...bought.map(([id, off]) => attr(17, der(0x31, attr(1702, str(12, id)), ...(off === undefined ? [] : [attr(1712, str(22, off))])))));
  const oid = der(6, Buffer.from([42, 1])); return der(0x30, oid, der(0xa0, der(0x30, der(2, Buffer.from([1])), der(0x31), der(0x30, oid, der(0xa0, der(4, list))))));
};
const soon = () => new Promise((r) => setTimeout(r, 5));

test('buying is owned once Apple says so, finished, announced and kept after a restart', async (t) => {
  const s = setup(t), shop = s.make(); assert.deepEqual(shop.status(), { owned: false }); assert.deepEqual(await shop.price(), { price: '₹9' });
  const answer = shop.buy(); await soon(); s.say('purchasing'); s.say('purchased');
  assert.deepEqual(await answer, { owned: true }); assert.deepEqual(s.finished, ['d1']); assert.deepEqual(s.told, [true]);
  assert.deepEqual(s.make().status(), { owned: true });
});
test('cancelled says nothing, refused says why, and both can be tried again', async (t) => {
  const s = setup(t), shop = s.make();
  let answer = shop.buy(); await soon(); s.say('failed', { errorCode: 2 }); assert.deepEqual(await answer, {});
  answer = shop.buy(); await soon(); s.say('failed', { errorCode: 5, errorMessage: 'Card declined' }); await assert.rejects(answer, /Card declined/);
  answer = shop.buy(); await soon(); s.say('purchased'); assert.deepEqual(await answer, { owned: true });
});
test('waiting for a parent’s approval, then approved later', async (t) => {
  const s = setup(t), shop = s.make(), answer = shop.buy(); await soon(); s.say('deferred');
  assert.deepEqual(await answer, { isPending: true }); assert.equal(shop.status().owned, false);
  s.say('purchased'); assert.equal(shop.status().owned, true); assert.deepEqual(s.told, [true]);
});
test('two taps make one purchase; no answer does not wait for ever', async (t) => {
  let asked = 0; const s = setup(t, { purchaseProduct: async () => { asked += 1; return true; } }), shop = s.make();
  const both = await Promise.all([shop.buy(), shop.buy()]); assert.equal(asked, 1); assert.deepEqual(both, [{ owned: false }, { owned: false }]);
});
test('not for sale, or purchases turned off: a reason', async (t) => {
  await assert.rejects(setup(t, { purchaseProduct: async () => false }).make().buy(), /not available/);
  await assert.rejects(setup(t, { canMakePayments: () => false }).make().buy(), /turned off/);
  assert.deepEqual(await setup(t, { getProducts: async () => { throw new Error('offline'); } }).make().price(), { price: '' });
});
test('restoring finds an earlier purchase, from Apple or from the receipt, or says there is none', async (t) => {
  const s = setup(t), shop = s.make(), answer = shop.restore(); s.say('restored'); assert.deepEqual(await answer, { owned: true });
  await assert.rejects(setup(t).make().restore(), /no earlier purchase/);
  const r = setup(t); fs.writeFileSync(r.receipt, receiptOf(['other'], [PRODUCT, ''])); assert.deepEqual(r.make().status(), { owned: true }); assert.deepEqual(await r.make().restore(), { owned: true });
});
test('a refund locks again, even though the purchase was remembered; buying again counts', async (t) => {
  const s = setup(t), shop = s.make(); s.say('purchased'); assert.equal(shop.status().owned, true);
  fs.writeFileSync(s.receipt, receiptOf([PRODUCT, new Date(Date.now() + 1000).toISOString()])); assert.equal(shop.status().owned, false);
  fs.writeFileSync(s.receipt, receiptOf([PRODUCT, '2020-01-01T00:00:00Z'])); assert.equal(shop.status().owned, true); // bought after that refund
  fs.writeFileSync(s.receipt, receiptOf([PRODUCT, '2020-01-01T00:00:00Z'], [PRODUCT])); fs.rmSync(s.file); assert.equal(s.make().status().owned, true);
});
test('a receipt that cannot be read neither gives nor takes', (t) => {
  const s = setup(t), shop = s.make(); fs.writeFileSync(s.receipt, Buffer.from(PRODUCT)); assert.equal(shop.status().owned, false); s.say('purchased'); assert.equal(shop.status().owned, true);
  fs.writeFileSync(s.receipt, receiptOf([PRODUCT]).subarray(0, 60)); assert.equal(shop.status().owned, true);
});
test('a failed purchase without a date is not finished by date', async (t) => { const s = setup(t), shop = s.make(), answer = shop.buy(); await soon(); s.say('failed', { errorCode: 2, transactionDate: '' }); await answer; assert.deepEqual(s.finished, []); });
test('another product changes nothing', (t) => { const s = setup(t), shop = s.make(); s.say('purchased', { payment: { productIdentifier: 'other' } }); assert.equal(shop.status().owned, false); });
test('Dock icons: only the known ones, and only with Relay Pro', () => {
  const set = [], dock = createDockIcon({ app: { dock: { setIcon: (f) => set.push(f) } }, folder: '/i' });
  dock.set('Blue', true); dock.set('Standard', false); assert.deepEqual(set, ['/i/Blue.png', '/i/Standard.png']);
  assert.throws(() => dock.set('Blue', false), /Relay Pro/); assert.throws(() => dock.set('../x', true));
  for (const name of ICONS) assert.ok(fs.existsSync(path.join(__dirname, '../../desktop/pro-icons', `${name}.png`)), name);
});
