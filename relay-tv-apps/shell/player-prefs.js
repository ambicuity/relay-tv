// Per-device player preferences (aspect ratio, brightness, volume, subtitle size/language,
// deinterlacing, OpenSubtitles credentials). Immutable snapshots; validated on every write;
// persisted in localStorage (`relay.player.v1`). Shared by the browser, Electron and Capacitor
// builds and by the Node unit tests (UMD).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else {
    var api = factory();
    root.RelayPlayerPrefs = api;
    try { root.__relayPlayerPrefs = api.createPrefs({ storage: root.localStorage }); }
    catch (e) { root.__relayPlayerPrefs = api.createPrefs({ storage: null }); }
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  var STORAGE_KEY = 'relay.player.v1';
  var ASPECTS = Object.freeze([
    { id: 'fit', label: 'Fit', hint: 'Whole picture, black bars if needed' },
    { id: 'fill', label: 'Fill', hint: 'Crop to fill the screen' },
    { id: 'stretch', label: 'Stretch', hint: 'Ignore the aspect ratio' },
    { id: '16:9', label: '16:9', hint: 'Force widescreen' },
    { id: '4:3', label: '4:3', hint: 'Force classic TV' },
    { id: 'zoom', label: 'Zoom', hint: 'Enlarge the picture by a third' },
  ]);
  var SPEEDS = Object.freeze([0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]);
  var DEINTERLACE = Object.freeze(['auto', 'on', 'off']);
  var SUBTITLE_SIZE = Object.freeze({ min: 14, max: 40, step: 2 });
  var SESSION_ONLY = Object.freeze(['speed']); // playback speed resets with the app, like every player
  var ENGINES = Object.freeze(['auto', 'system', 'native', 'direct', 'convert']);
  var LIVE_BUFFER = Object.freeze({ min: 2, max: 20, step: 2 });
  var DEFAULTS = Object.freeze({
    aspect: 'fit',
    brightness: 1,
    volume: 1,
    speed: 1,
    subtitleSize: 22,
    subtitleLang: 'auto',
    engine: 'auto', // auto | system | native (phones, TV) | direct | convert (computers)
    matchRate: false, // switch the screen to the video's frame rate (Android, computers)
    liveBuffer: 4, // seconds of live TV kept ahead (MPEG-TS streams)
    autoSubtitles: true, // fetch and show online subtitles in the preferred language when a title starts
    deinterlace: 'auto',
    osKey: '',
    ssKey: '', // SubSource API key (when not built in)
    tmdbKey: '', // TMDB API key for cast photos (when not built in)
    osUser: '',
    osToken: '',
    osLang: 'en',
  });

  function clamp(n, min, max, fallback) { n = Number(n); return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback; }
  function text(v, fallback, max) { return typeof v === 'string' ? v.slice(0, max || 200) : fallback; }
  function validate(patch, base) {
    var out = {};
    if ('aspect' in patch) out.aspect = ASPECTS.some(function (a) { return a.id === patch.aspect; }) ? patch.aspect : base.aspect;
    if ('brightness' in patch) out.brightness = clamp(patch.brightness, 0.2, 1, base.brightness);
    if ('volume' in patch) out.volume = clamp(patch.volume, 0, 1, base.volume);
    if ('speed' in patch) out.speed = clamp(patch.speed, SPEEDS[0], SPEEDS[SPEEDS.length - 1], base.speed);
    if ('subtitleSize' in patch) out.subtitleSize = clamp(patch.subtitleSize, SUBTITLE_SIZE.min, SUBTITLE_SIZE.max, base.subtitleSize);
    if ('engine' in patch) out.engine = ENGINES.indexOf(patch.engine) >= 0 ? patch.engine : base.engine;
    if ('matchRate' in patch) out.matchRate = patch.matchRate === true;
    if ('liveBuffer' in patch) out.liveBuffer = clamp(patch.liveBuffer, LIVE_BUFFER.min, LIVE_BUFFER.max, base.liveBuffer);
    if ('subtitleLang' in patch) out.subtitleLang = text(patch.subtitleLang, base.subtitleLang, 12);
    if ('autoSubtitles' in patch) out.autoSubtitles = patch.autoSubtitles !== false;
    if ('deinterlace' in patch) out.deinterlace = DEINTERLACE.indexOf(patch.deinterlace) >= 0 ? patch.deinterlace : base.deinterlace;
    if ('osKey' in patch) out.osKey = text(patch.osKey, base.osKey, 120).trim();
    if ('ssKey' in patch) out.ssKey = text(patch.ssKey, base.ssKey, 200).trim();
    if ('tmdbKey' in patch) out.tmdbKey = text(patch.tmdbKey, base.tmdbKey, 400).trim();
    if ('osUser' in patch) out.osUser = text(patch.osUser, base.osUser, 120).trim();
    if ('osToken' in patch) out.osToken = text(patch.osToken, base.osToken, 2000);
    if ('osLang' in patch) out.osLang = text(patch.osLang, base.osLang, 40).trim() || base.osLang;
    return out;
  }
  function read(storage, key) {
    if (!storage) return {};
    try {
      var raw = storage.getItem(key);
      var parsed = raw ? JSON.parse(raw) : null;
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (e) { return {}; }
  }
  function write(storage, key, prefs) {
    if (!storage) return;
    var persisted = {};
    Object.keys(prefs).forEach(function (k) { if (SESSION_ONLY.indexOf(k) < 0) persisted[k] = prefs[k]; });
    try { storage.setItem(key, JSON.stringify(persisted)); } catch (e) { /* private mode or quota: in-memory prefs still work */ }
  }

  function createPrefs(options) {
    options = options || {};
    var storage = options.storage || null, key = options.key || STORAGE_KEY;
    var current = Object.freeze(Object.assign({}, DEFAULTS, validate(read(storage, key), DEFAULTS)));
    var listeners = [];
    function get() { return current; }
    function set(patch) {
      var next = Object.freeze(Object.assign({}, current, validate(patch || {}, current)));
      current = next;
      write(storage, key, next);
      listeners.slice().forEach(function (fn) { try { fn(next); } catch (e) { /* a listener must not break the others */ } });
      return next;
    }
    function subscribe(fn) { listeners.push(fn); return function () { listeners = listeners.filter(function (x) { return x !== fn; }); }; }
    return Object.freeze({ get: get, set: set, subscribe: subscribe });
  }
  return Object.freeze({ createPrefs: createPrefs, DEFAULTS: DEFAULTS, ASPECTS: ASPECTS, SPEEDS: SPEEDS, DEINTERLACE: DEINTERLACE, SUBTITLE_SIZE: SUBTITLE_SIZE, LIVE_BUFFER: LIVE_BUFFER, ENGINES: ENGINES, STORAGE_KEY: STORAGE_KEY });
});
