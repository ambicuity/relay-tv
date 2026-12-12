// Named secrets for integrations (user-entered API keys, Trakt sign-in tokens), kept in the platform's
// protected storage: Electron safeStorage on desktop (desktop/secrets.cjs), the RelayStore plugin's
// Keystore/Keychain slots on phones. The plain browser build (development only) falls back to
// localStorage. Values are strings; null removes a slot.
(function () {
  'use strict';
  var PREFIX = 'relay.secret.';
  function backend() {
    var shell = window.relayShell, C = window.Capacitor;
    if (shell && shell.secrets) return { get: shell.secrets.get, set: shell.secrets.set };
    var plugin = C && C.isNativePlatform && C.isNativePlatform() && (C.Plugins && C.Plugins.RelayStore || C.registerPlugin && C.registerPlugin('RelayStore'));
    if (plugin && typeof plugin.readSlot === 'function') return {
      get: function (slot) { return plugin.readSlot({ slot: slot }).then(function (r) { return r && typeof r.value === 'string' ? r.value : null; }); },
      set: function (slot, value) { return plugin.writeSlot({ slot: slot, value: value || '' }); },
    };
    return {
      get: function (slot) { try { return Promise.resolve(localStorage.getItem(PREFIX + slot)); } catch (e) { return Promise.resolve(null); } },
      set: function (slot, value) { try { if (value) localStorage.setItem(PREFIX + slot, value); else localStorage.removeItem(PREFIX + slot); } catch (e) {} return Promise.resolve(); },
    };
  }
  var store = null;
  function impl() { return store || (store = backend()); }
  window.__relaySecrets = Object.freeze({
    get: function (slot) { return Promise.resolve().then(function () { return impl().get(slot); }); },
    set: function (slot, value) { return Promise.resolve().then(function () { return impl().set(slot, value == null ? null : String(value)); }); },
    getJson: function (slot) { return this.get(slot).then(function (v) { try { return v ? JSON.parse(v) : null; } catch (e) { return null; } }); },
    setJson: function (slot, value) { return this.set(slot, value == null ? null : JSON.stringify(value)); },
  });
})();
