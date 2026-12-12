(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;else root.RelayProviderStore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // Plain IndexedDB key/value store for the catalog on native platforms (it holds no credentials).
  function catalogStore(indexedDB) {
    let opening;
    function db() {
      if (!opening) opening = new Promise((resolve, reject) => {
        const r = indexedDB.open('relay-catalog', 1);
        r.onupgradeneeded = () => r.result.createObjectStore('catalogs');
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(new Error('The library storage could not be opened.'));
      });
      return opening;
    }
    function run(mode, work) {
      return db().then(d => new Promise((resolve, reject) => {
        const tx = d.transaction('catalogs', mode), store = tx.objectStore('catalogs');
        let result;
        Promise.resolve(work(store, v => { result = v; })).catch(reject);
        tx.oncomplete = () => resolve(result);
        tx.onerror = tx.onabort = () => reject(new Error('The library could not be saved on this device.'));
      }));
    }
    return {
      get: key => run('readonly', (store, done) => { const r = store.get(key); r.onsuccess = () => done(r.result || null); }),
      put: (key, value) => run('readwrite', store => { store.put(value, key); }),
      removeExcept: keep => run('readwrite', store => { const r = store.getAllKeys(); r.onsuccess = () => r.result.filter(k => k !== keep).forEach(k => store.delete(k)); })
    };
  }
  function createStore(options = {}) {
    const native = options.native;
    if (Object.prototype.hasOwnProperty.call(options, 'native')) {
      const catalogs = options.catalogDb ? catalogStore(options.catalogDb) : null;
      return {
        read: async () => {
          if (!native) throw new Error('Native encrypted account storage is unavailable.');
          const r = await native.read();
          if (r.value == null) return null;
          const value = JSON.parse(r.value);
          // Older installs kept the catalog inline; newer ones keep it in IndexedDB.
          if (value && value.catalogRef && catalogs) return { ...value, catalogRef: undefined, catalog: await catalogs.get(value.catalogRef) };
          return value;
        },
        write: async value => {
          if (!native) throw new Error('Native encrypted account storage is unavailable.');
          if (!catalogs) return native.write({ value: JSON.stringify(value) });
          const ref = 'catalog-' + Date.now().toString(36);
          await catalogs.put(ref, value.catalog);
          await native.write({ value: JSON.stringify({ ...value, catalog: undefined, catalogRef: ref }) });
          await catalogs.removeExcept(ref); // the committed account points at `ref` only
        },
        clear: async () => {
          if (!native) throw new Error('Native encrypted account storage is unavailable.');
          await native.clear();
          if (catalogs) await catalogs.removeExcept(null);
        }
      };
    }
    const crypto = options.crypto || globalThis.crypto;
    const indexedDB = options.indexedDB || globalThis.indexedDB;
    let opening;
    function db() {
      if (!crypto || !crypto.subtle || !indexedDB) throw new Error('Encrypted account storage is unavailable in this browser.');
      if (!opening) opening = new Promise((resolve, reject) => {
        const r = indexedDB.open('relay-provider-secure', 1);
        r.onupgradeneeded = () => r.result.createObjectStore('account');
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(new Error('Encrypted account storage could not be opened.'));
      });
      return opening;
    }
    async function readRecord() {
      const d = await db();
      return new Promise((resolve, reject) => {
        const tx = d.transaction('account', 'readonly');
        const r = tx.objectStore('account').get('current');
        tx.oncomplete = () => resolve(r.result || null);
        tx.onerror = tx.onabort = () => reject(new Error('Encrypted account storage could not be read.'));
      });
    }
    // Ciphertext, IV, and nonextractable key replace one record in one IDB transaction.
    async function commit(value) {
      const d = await db();
      return new Promise((resolve, reject) => {
        const tx = d.transaction('account', 'readwrite');
        if (value) tx.objectStore('account').put(value, 'current');else tx.objectStore('account').delete('current');
        tx.oncomplete = () => resolve();
        tx.onerror = tx.onabort = () => reject(new Error('Encrypted account storage could not be committed.'));
      });
    }
    return {
      read: async () => {
        const r = await readRecord();
        if (!r) return null;
        try {
          return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({
            name: 'AES-GCM',
            iv: r.iv
          }, r.key, r.ciphertext)));
        } catch {
          throw new Error('The encrypted account could not be unlocked.');
        }
      },
      write: async value => {
        const key = await crypto.subtle.generateKey({
          name: 'AES-GCM',
          length: 256
        }, false, ['encrypt', 'decrypt']);
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const ciphertext = await crypto.subtle.encrypt({
          name: 'AES-GCM',
          iv
        }, key, new TextEncoder().encode(JSON.stringify(value)));
        await commit({
          key,
          iv,
          ciphertext
        });
      },
      clear: () => commit(null)
    };
  }
  return {
    createStore
  };
});
