// Relay Pro in the Mac App Store version: one purchase that never expires, the same product as on the iPhone
// (RelayPurchasePlugin.swift). Apple's receipt inside the app is the record, refunds included; a small file
// remembers a purchase the receipt does not show yet.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { readPurchase } = require('./receipt.cjs');

const PRODUCT = 'com.relaytv.mobile.removeads';
const RESTORE_MS = 20_000, BUY_MS = 10 * 60_000, ERROR_CANCELLED = 2;
const ICONS = ['Standard', 'Blue', 'Purple', 'Pink', 'Sunset', 'Green', 'Light', 'Night'];

function createPurchase({ store, file, notify, restoreMs = RESTORE_MS, buyMs = BUY_MS, warn = console.warn }) {
  let buying = null, restoring = null;

  /** When the purchase was remembered (ms), or 0. */
  function rememberedAt() { try { const r = JSON.parse(fs.readFileSync(file, 'utf8')); return r.owned === true ? Number(r.at) || 1 : 0; } catch { return 0; } }
  function receipt() {
    let bytes; try { bytes = fs.readFileSync(store.getReceiptURL()); } catch { return 'none'; } // no receipt: a development build
    try { return readPurchase(bytes, PRODUCT); } catch (err) { warn(`[pro] ${err.message}`); return 'none'; }
  }
  /** A refund ends a purchase remembered before it; one bought again afterwards counts. */
  function isOwned() { const found = receipt(), at = rememberedAt(); return found === 'owned' || (at > 0 && (found === 'none' || at > found)); }
  function remember() {
    try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify({ owned: true, at: Date.now() })); } catch (err) { warn(`[pro] purchase not saved: ${err.message}`); }
  }
  /** One request at a time; the App Store's answer arrives as an event, or never. */
  function waiting(ms, late) {
    let settle; const promise = new Promise((resolve, reject) => { settle = { resolve, reject }; });
    const timer = setTimeout(() => settle.resolve(late()), ms); timer.unref?.();
    return { promise: promise.finally(() => clearTimeout(timer)), ...settle };
  }

  function finish(t) { if (t.transactionDate) store.finishTransactionByDate(t.transactionDate); }

  store.on('transactions-updated', (_event, transactions) => {
    for (const t of Array.isArray(transactions) ? transactions : []) {
      if (!t.payment || t.payment.productIdentifier !== PRODUCT) continue;
      const answer = (value) => { buying?.resolve(value); };
      if (t.transactionState === 'purchased' || t.transactionState === 'restored') {
        remember(); finish(t);
        answer({ owned: true }); restoring?.resolve({ owned: true }); notify(true);
      } else if (t.transactionState === 'deferred') answer({ isPending: true });
      else if (t.transactionState === 'failed') {
        finish(t);
        if (t.errorCode === ERROR_CANCELLED) answer({}); else buying?.reject(new Error(t.errorMessage || 'The App Store could not finish this purchase.'));
      }
    }
  });
  async function product() { return (await store.getProducts([PRODUCT])).find((p) => p.productIdentifier === PRODUCT); }

  return Object.freeze({
    status: () => ({ owned: isOwned() }),
    async price() {
      try { const found = await product(); return { price: found ? found.formattedPrice : '' }; } catch (err) { warn(`[pro] no price: ${err.message}`); return { price: '' }; }
    },
    async buy() {
      if (buying) return buying.promise;
      if (!store.canMakePayments()) throw new Error('Purchases are turned off on this Mac (Screen Time).');
      const request = waiting(buyMs, () => ({ owned: isOwned() })); buying = request;
      request.promise.catch(() => {}); // handled by whoever asked; never an unhandled rejection
      try {
        if (!(await store.purchaseProduct(PRODUCT))) throw new Error('This purchase is not available in the App Store right now.');
        return await request.promise;
      } finally { request.resolve({}); buying = null; }
    },
    /** Apple sends an event per earlier purchase, and nothing at all when there is none, or no connection. */
    async restore() {
      if (restoring) return restoring.promise;
      if (receipt() === 'owned') return { owned: true };
      restoring = waiting(restoreMs, () => ({ owned: false }));
      store.restoreCompletedTransactions();
      let answer; try { answer = await restoring.promise; } finally { restoring = null; }
      if (!answer.owned) throw new Error('The App Store sent no earlier purchase. Check the connection and that you are signed in with the Apple Account that paid, then try again.');
      return answer;
    },
  });
}

/** The Dock picture while the app is open; macOS always shows the app's own icon in Finder. */
function createDockIcon({ app, folder }) {
  return Object.freeze({
    set(name, isOwned) {
      if (!ICONS.includes(name)) throw new Error('Choose one of the icons.');
      if (name !== 'Standard' && !isOwned) throw new Error('This icon comes with Relay Pro.');
      if (app.dock) app.dock.setIcon(path.join(folder, `${name}.png`));
      return true;
    },
  });
}
module.exports = { createPurchase, createDockIcon, PRODUCT, ICONS };
