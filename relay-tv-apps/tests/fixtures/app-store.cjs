// Stands in for Electron's inAppPurchase (RELAY_TEST_STORE): a purchase succeeds, except as RELAY_TEST_BUY says.
'use strict';
const { EventEmitter } = require('node:events');
const store = new EventEmitter(), id = 'com.relaytv.mobile.removeads', mode = process.env.RELAY_TEST_BUY || 'purchased';
const say = (transactionState, extra = {}) => setTimeout(() => store.emit('transactions-updated', {}, [{ transactionState, transactionDate: '2026-12-30T00:00:00Z', payment: { productIdentifier: id }, errorCode: 0, errorMessage: '', ...extra }]), 150);
module.exports = Object.assign(store, {
  canMakePayments: () => true, finishTransactionByDate() {}, getReceiptURL: () => '/nowhere/receipt',
  getProducts: async () => [{ productIdentifier: id, formattedPrice: '$0.99' }],
  purchaseProduct: async () => { say('purchasing'); if (mode === 'cancelled') say('failed', { errorCode: 2 }); else say(mode); return true; },
  restoreCompletedTransactions: () => say('restored'),
});
