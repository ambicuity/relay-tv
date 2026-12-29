// What the iPhone app remembers about its own screens: the Home sections (order, on/off, source) and,
// per playlist, favourites, recently watched channels and hidden categories. One localStorage key,
// separate for each profile (shell/profiles.js).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else {
    root.RelayIosStore = factory();
    root.__relayIosStore = root.RelayIosStore.create(root.localStorage);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  var KEY = 'relay.phone.v1';
  var MAX_RECENT = 20;
  var PINNED = 'featured';
  // `options`: what the section's settings button offers (the first is the default).
  var DEFINITIONS = Object.freeze([
    { id: 'featured', label: 'Featured', options: ['For you', 'Trending'] },
    { id: 'cont', label: 'Continue watching', options: ['Everything', 'Movies and series', 'Channels'] },
    { id: 'disc', label: 'Discover', options: ['Series', 'Movies'] },
    { id: 'guide', label: 'TV Guide', options: ['Recently watched', 'Favorite channels', 'All channels'] },
    { id: 'favch', label: 'Favorite channels', options: [] },
    { id: 'favseries', label: 'Favorite series', options: [] },
    { id: 'favmovies', label: 'Favorite movies', options: [] },
    { id: 'tseries', label: 'Trending series', options: [] },
    { id: 'tmovies', label: 'Trending movies', options: [] },
  ]);

  function definition(id) { return DEFINITIONS.filter(function (d) { return d.id === id; })[0] || null; }
  function isObject(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
  function strings(v) { return Array.isArray(v) ? v.map(String) : []; }
  function section(id, option) {
    var d = definition(id);
    return { id: d.id, label: d.label, options: d.options, option: d.options.indexOf(option) >= 0 ? option : d.options[0] || '' };
  }
  function cleanSections(input) {
    if (!Array.isArray(input)) return DEFINITIONS.map(function (d) { return section(d.id); });
    var seen = {};
    return input.filter(function (x) { return isObject(x) && definition(x.id) && !seen[x.id] && (seen[x.id] = true); }).map(function (x) { return section(x.id, x.option); });
  }
  function pinnedFirst(list) { return list.filter(function (x) { return x.id === PINNED; }).concat(list.filter(function (x) { return x.id !== PINNED; })); }
  function cleanLibrary(input) {
    var lib = isObject(input) ? input : {}, fav = isObject(lib.favorites) ? lib.favorites : {}, hidden = isObject(lib.hidden) ? lib.hidden : {};
    return {
      favorites: { channels: strings(fav.channels), series: strings(fav.series), movies: strings(fav.movies) },
      hidden: { live: strings(hidden.live), series: strings(hidden.series), movies: strings(hidden.movies) },
      recent: (Array.isArray(lib.recent) ? lib.recent : []).filter(function (r) { return isObject(r) && r.sid !== undefined; }).map(function (r) { return { sid: String(r.sid), at: Number(r.at) || 0 }; }),
    };
  }
  function toggled(list, id) { return list.indexOf(id) >= 0 ? list.filter(function (x) { return x !== id; }) : list.concat([id]); }

  function create(storage) {
    var listeners = [];
    function read() {
      var raw = null;
      try { raw = JSON.parse(storage.getItem(KEY) || 'null'); } catch (e) { raw = null; }
      raw = isObject(raw) ? raw : {};
      return { sections: cleanSections(raw.sections), libs: isObject(raw.libs) ? raw.libs : {} };
    }
    var state = read();
    function commit(next) {
      state = next;
      var saved = { sections: next.sections.map(function (s) { return { id: s.id, option: s.option }; }), libs: next.libs };
      try { storage.setItem(KEY, JSON.stringify(saved)); } catch (e) { if (typeof console !== 'undefined') console.warn('[relay-ios] could not save this change', e && e.message); }
      listeners.slice().forEach(function (fn) { fn(); });
    }
    function setSections(list) { commit(Object.assign({}, state, { sections: pinnedFirst(list) })); }
    function library(lib) { return cleanLibrary(state.libs[lib]); }
    function setLibrary(lib, value) {
      var one = {}; one[lib] = value;
      commit(Object.assign({}, state, { libs: Object.assign({}, state.libs, one) }));
    }
    function replaced(group, kind, list) { var one = {}; one[kind] = list; return Object.assign({}, group, one); }

    return Object.freeze({
      sections: function () { return state.sections.slice(); },
      missing: function () { return DEFINITIONS.filter(function (d) { return !state.sections.some(function (s) { return s.id === d.id; }); }); },
      move: function (id, to) {
        var item = state.sections.filter(function (s) { return s.id === id; })[0];
        if (!item) return;
        var rest = state.sections.filter(function (s) { return s.id !== id; });
        setSections(rest.slice(0, to).concat([item], rest.slice(to)));
      },
      remove: function (id) { setSections(state.sections.filter(function (s) { return s.id !== id; })); },
      add: function (id) { if (definition(id) && !state.sections.some(function (s) { return s.id === id; })) setSections(state.sections.concat([section(id)])); },
      setOption: function (id, option) { setSections(state.sections.map(function (s) { return s.id === id ? section(id, option) : s; })); },
      favorites: function (lib, kind) { return library(lib).favorites[kind]; },
      isFavorite: function (lib, kind, id) { return library(lib).favorites[kind].indexOf(String(id)) >= 0; },
      /** Returns true when the item is a favourite afterwards. */
      toggleFavorite: function (lib, kind, id) {
        var l = library(lib), list = toggled(l.favorites[kind], String(id));
        setLibrary(lib, Object.assign({}, l, { favorites: replaced(l.favorites, kind, list) }));
        return list.indexOf(String(id)) >= 0;
      },
      recents: function (lib) { return library(lib).recent; },
      addRecent: function (lib, sid, at) {
        var l = library(lib), entry = { sid: String(sid), at: at || Date.now() };
        setLibrary(lib, Object.assign({}, l, { recent: [entry].concat(l.recent.filter(function (r) { return r.sid !== entry.sid; })).slice(0, MAX_RECENT) }));
      },
      hidden: function (lib, kind) { return library(lib).hidden[kind]; },
      isHidden: function (lib, kind, name) { return library(lib).hidden[kind].indexOf(String(name)) >= 0; },
      toggleHidden: function (lib, kind, name) { var l = library(lib); setLibrary(lib, Object.assign({}, l, { hidden: replaced(l.hidden, kind, toggled(l.hidden[kind], String(name))) })); },
      onChange: function (fn) { listeners.push(fn); },
    });
  }
  return Object.freeze({ create: create, KEY: KEY, DEFINITIONS: DEFINITIONS });
});
