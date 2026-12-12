// AirPlay / Chromecast ("Remote Playback") for the player's <video>. Uses what the platform
// exposes: WebKit's AirPlay picker (iOS, macOS Safari-based views) and the Remote Playback API
// (Chromium on Android, Cast-enabled browsers). Where neither exists (Electron on macOS/Windows,
// most Android WebViews) `available()` is null and the UI says so instead of pretending.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RelayPlayerCast = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  function detect(video) {
    if (!video) return null;
    if (typeof video.webkitShowPlaybackTargetPicker === 'function') return 'airplay';
    if (video.remote && typeof video.remote.prompt === 'function') return 'remote';
    return null;
  }
  function label(kind) { return kind === 'airplay' ? 'AirPlay' : kind === 'remote' ? 'Cast' : 'AirPlay / Cast'; }
  function createCast(options) {
    options = options || {};
    var video = options.video || null, listeners = [], watchId = null, devices = false, state = 'disconnected';
    function emit() { listeners.slice().forEach(function (fn) { try { fn(snapshot()); } catch (e) { /* listeners never break playback */ } }); }
    function snapshot() { return Object.freeze({ kind: detect(video), devices: devices, state: state, label: label(detect(video)) }); }
    function attach(nextVideo) {
      stopWatching();
      video = nextVideo || null;
      devices = false; state = 'disconnected';
      if (!video) { emit(); return; }
      try { video.setAttribute('x-webkit-airplay', 'allow'); } catch (e) { /* not WebKit */ }
      var kind = detect(video);
      if (kind === 'remote') {
        try {
          state = video.remote.state || 'disconnected';
          video.remote.onconnecting = function () { state = 'connecting'; emit(); };
          video.remote.onconnect = function () { state = 'connected'; emit(); };
          video.remote.ondisconnect = function () { state = 'disconnected'; emit(); };
          Promise.resolve(video.remote.watchAvailability(function (ok) { devices = !!ok; emit(); })).then(function (id) { watchId = id; }).catch(function () { devices = true; emit(); }); // availability unknown: let the user try
        } catch (e) { devices = true; }
      } else if (kind === 'airplay') {
        devices = true; // WebKit only reports targets after the picker opened; always offer it
        if (typeof video.addEventListener === 'function') video.addEventListener('webkitplaybacktargetavailabilitychanged', function (e) { devices = e && e.availability !== 'not-available'; emit(); });
        if (typeof video.addEventListener === 'function') video.addEventListener('webkitcurrentplaybacktargetiswirelesschanged', function () { state = video.webkitCurrentPlaybackTargetIsWireless ? 'connected' : 'disconnected'; emit(); });
      }
      emit();
    }
    function stopWatching() {
      if (video && video.remote && watchId !== null && typeof video.remote.cancelWatchAvailability === 'function') { try { video.remote.cancelWatchAvailability(watchId); } catch (e) { /* already gone */ } }
      watchId = null;
    }
    function prompt() {
      var kind = detect(video);
      if (!video || !kind) return Promise.reject(new Error('AirPlay and Cast are not available on this device.'));
      if (kind === 'airplay') { try { video.webkitShowPlaybackTargetPicker(); return Promise.resolve('airplay'); } catch (e) { return Promise.reject(new Error('The AirPlay picker could not be opened.')); } }
      return Promise.resolve(video.remote.prompt()).then(function () { return 'remote'; }).catch(function (err) {
        var name = err && err.name;
        if (name === 'NotSupportedError') throw new Error('Casting is not available on this device.');
        if (name === 'NotFoundError') throw new Error('No AirPlay or Cast devices were found on this network.');
        if (name === 'NotAllowedError') throw new Error('Casting needs a tap on the Cast button first.');
        if (name === 'InvalidStateError') return 'remote'; // already prompting/connected
        throw new Error('Casting failed' + (err && err.message ? ': ' + err.message : '.'));
      });
    }
    function available() { return detect(video) ? snapshot() : null; }
    function subscribe(fn) { listeners.push(fn); return function () { listeners = listeners.filter(function (x) { return x !== fn; }); }; }
    if (video) attach(video);
    return Object.freeze({ attach: attach, prompt: prompt, available: available, subscribe: subscribe, detach: function () { attach(null); } });
  }
  return Object.freeze({ createCast: createCast, detect: detect, label: label });
});
