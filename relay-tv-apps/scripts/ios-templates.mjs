// The iPhone front end: replaces screens of the phone design (after the shared mobile hooks) with the
// markup below. Styles: shell/ios-ui.css. Values: shell/ios-ui.js (`ios.*`) and shell/ios-data.js.
const LUCIDE = './vendor/lucide/icons/';
const mask = (src, cls) => `<div class="${cls}" style="-webkit-mask-image:url(${src});mask-image:url(${src});"></div>`;
const icon = (name, cls) => mask(`${LUCIDE}${name}.svg`, cls);
const each = (list, as, body) => `<sc-for list="{{ ${list} }}" as="${as}">${body}</sc-for>`;
const when = (value, body) => `<sc-if value="{{ ${value} }}">${body}</sc-if>`;
const button = (run, cls, body, label = '') => `<div role="button"${label ? ` aria-label="${label}"` : ''} onClick="{{ ${run} }}" class="${cls}">${body}</div>`;
// A sheet's backdrop must be the element right before it: swiping the sheet down clicks it (shell/ios-ui.js).
const sheet = (close, label, cls, body) => `<div role="button" aria-label="Close" onClick="{{ ${close} }}" class="ix-dim"></div><div data-screen-label="${label}" data-ios-sheet="1" role="dialog" class="${cls}">${body}</div>`;

export const guideRow = `<div role="button" onClick="{{ r.open }}" onTouchStart="{{ r.hold }}" class="ix-guide" style="background:{{ r.rowBg }};"><div class="ix-fill" style="width:{{ r.fill }};"></div><div class="ix-tile" style="background:{{ r.tileBg }};">${when('r.noLogo', icon('radio-tower', 'ix-i ix-antenna'))}<div class="ix-logo" style="background:{{ r.logo }};"></div></div><div class="ix-gtext"><div class="ix-gline"><span class="ix-gname">{{ r.name }}</span>${when('r.hasQuality', '<span class="ix-q">{{ r.quality }}</span>')}${when('r.hasNow', '<span class="ix-gtime">{{ r.time }}</span>')}</div>${when('r.hasNow', '<div class="ix-gnow">{{ r.now }}</div>')}</div></div>`;

const posterArt = (cls) => `<div class="${cls}" style="background:{{ m.bg }};">${when('m.noArt', icon('tv', 'ix-i ix-blank'))}${when('m.hasRating', '<div class="ix-rating">{{ m.rating }}</div>')}</div>`;
export const poster = `<div role="button" onClick="{{ m.open }}" onTouchStart="{{ m.hold }}" class="ix-poster">${posterArt('ix-art')}<div class="ix-cap"><div class="ix-t2">{{ m.title }}</div><div class="ix-sub">{{ m.sub }}</div></div></div>`;
const ranked = `<div role="button" aria-label="{{ m.title }}" onClick="{{ m.open }}" onTouchStart="{{ m.hold }}" class="ix-ranked"><div class="ix-rank"><span>{{ m.rank }}</span></div>${posterArt('ix-art')}</div>`;
const card = (withBadge) => `<div role="button" onClick="{{ m.open }}" onTouchStart="{{ m.hold }}" class="ix-card"><div class="ix-cart" style="background:{{ m.bg }};">${when('m.isBlank', '<div class="ix-i ix-blank" style="-webkit-mask-image:url({{ m.blankIcon }});mask-image:url({{ m.blankIcon }});"></div>')}<div class="ix-clogo" style="background:{{ m.logo }};"></div><div class="ix-shade"></div>${withBadge ? '<div class="ix-badge" style="background:{{ m.badgeBg }};"><div class="ix-i" style="-webkit-mask-image:url({{ m.badgeIcon }});mask-image:url({{ m.badgeIcon }});"></div></div>' : ''}${when('m.hasPct', '<div class="ix-track"><div style="width:{{ m.pct }};"></div></div>')}</div><div class="ix-cap"><div class="ix-t1">{{ m.title }}</div><div class="ix-sub">{{ m.sub }}</div></div></div>`;
const section = (withBadge) => `<div class="ix-section"><div class="ix-shead"><div class="ix-stitle">{{ s.title }}</div>${when('s.hasAll', button('s.viewAll', 'ix-all', 'View All'))}</div>${when('s.isCards', `<div class="ix-row ix-cards">${each('s.items', 'm', card(withBadge))}</div>`)}${when('s.isPosters', `<div class="ix-row">${each('s.items', 'm', poster)}</div>`)}${when('s.isRanked', `<div class="ix-row ix-ranks">${each('s.items', 'm', ranked)}</div>`)}${when('s.isGuide', `<div class="ix-guides">${each('s.items', 'r', guideRow)}</div>`)}</div>`;

const HOME = `${when('isHome', `<div data-screen-label="Home" class="ix-home">
  ${when('ios.home.hasHero', `<div class="ix-hero" onTouchStart="{{ ios.home.swipe }}"><div class="ix-hero-bg" style="background:{{ ios.home.hero.bg }};"></div><div class="ix-hero-shade"></div><div class="ix-hero-text"><div class="ix-chip">{{ ios.home.hero.badge }}</div>${when('ios.home.hero.hasLogo', '<div role="img" aria-label="{{ ios.home.hero.title }}" class="ix-hero-logo" style="background:{{ ios.home.hero.logo }};"></div>')}${when('ios.home.hero.noLogo', '<div class="ix-hero-title">{{ ios.home.hero.title }}</div>')}<div class="ix-facts">{{ ios.home.hero.facts }}</div>${button('ios.home.hero.open', 'ix-more', `${icon('info', 'ix-i')}More info`)}<div class="ix-dots">${each('ios.home.hero.dots', 'd', '<div onClick="{{ d.go }}" class="{{ d.cls }}"></div>')}</div></div></div>`)}
  ${when('ios.home.noHero', '<div class="ix-top"></div>')}
  ${each('ios.home.sections', 's', section(true))}
  ${button('openCustomize', 'ix-customize', `${mask('./shell/ios-icons/grid.svg', 'ix-i')}Customize`)}
</div>`)}
`;
const LIBRARY = `${when('isLib', `<div data-screen-label="Library" class="ix-lib">${when('ios.lib.isEmpty', `<div class="ix-empty">${mask('{{ ios.lib.emptyIcon }}', 'ix-i ix-eicon')}<div class="ix-etitle">{{ ios.lib.emptyTitle }}</div><div class="ix-ehint">{{ ios.lib.emptyHint }}</div></div>`)}${each('ios.lib.sections', 's', section(false))}${when('ios.lib.hasCats', `<div class="ix-section"><div class="ix-shead"><div class="ix-stitle">Categories</div></div><div class="ix-cats">${each('ios.lib.cats', 'c', button('c.open', 'ix-cat', '<span>{{ c.label }}</span>'))}</div></div>`)}</div>`)}
`;

const HEADER = `<div class="ix-edge" style="opacity:{{ ios.edge }};"></div>
<div class="{{ ios.header }}" style="opacity:{{ chromeOp }};"><div class="ix-bar">${when('isPushed', button('backCat', 'ix-glass ix-round', icon('arrow-left', 'ix-i'), 'Back'))}<div role="button" onClick="{{ titleMenu }}" class="ix-glass ix-title">${when('showAvatar', '<div class="ix-look" style="background:{{ ios.lookColor }};"><div class="ix-i" style="-webkit-mask-image:url({{ ios.lookIcon }});mask-image:url({{ ios.lookIcon }});"></div></div>')}<span>{{ title }}</span>${when('notPushed', icon('chevron-down', 'ix-i ix-chev'))}</div><div class="ix-grow"></div><div role="button" aria-label="More" onClick="{{ rightAction }}" class="ix-glass ix-round"><div class="ix-i" style="-webkit-mask-image:url({{ ios.rightIcon }});mask-image:url({{ ios.rightIcon }});"></div></div></div>
<div class="ix-glass ix-search">${mask('./shell/ios-icons/search.svg', 'ix-i')}<input value="{{ q }}" onChange="{{ onQ }}" placeholder="Search" aria-label="Search" enterkeyhint="search" autocorrect="off">${when('hasQ', button('clearQ', 'ix-clear', icon('circle-x', 'ix-i'), 'Clear search'))}</div></div>
`;
const TABS = `<div role="tablist" class="ix-tabs">${each('ios.tabs', 't', '<div role="tab" onClick="{{ t.select }}" class="{{ t.cls }}"><div class="ix-i" style="-webkit-mask-image:url({{ t.icon }});mask-image:url({{ t.icon }});"></div><span>{{ t.label }}</span></div>')}</div>
${when('ios.isBusy', '<div role="status" class="ix-busy"><div class="ix-busy-card"><div class="ix-spin"></div>{{ ios.busy }}</div></div>')}
`;

const look = (item) => `<div class="ix-ricon" style="background:{{ ${item}.color }};"><div class="ix-i" style="background:#fff;-webkit-mask-image:url({{ ${item}.icon }});mask-image:url({{ ${item}.icon }});"></div></div>`;
const radio = (on) => `<div class="ix-radio">${when(on, '<div></div>')}</div>`;
const chevron = icon('chevron-right', 'ix-i ix-go');
const PLAYLIST_SHEETS = `${when('ios.sheet.pickerOpen', sheet('ios.sheet.close', 'My playlists', 'ix-bottom', `<div class="ix-gtitle">My playlists</div><div class="ix-group">${each('ios.sheet.accounts', 'a', `<div role="button" onClick="{{ a.select }}" class="ix-line">${when('a.line', '<i></i>')}${look('a')}<div class="ix-label">{{ a.name }}</div>${radio('a.on')}</div>`)}</div><div class="ix-group ix-apart"><div role="button" onClick="{{ ios.sheet.add }}" class="ix-line"><div class="ix-ricon">${icon('plus', 'ix-i')}</div><div class="ix-label">Add playlist</div>${chevron}</div></div>`))}
${when('ios.sheet.infoOpen', sheet('ios.sheet.close', 'Playlist', 'ix-bottom', `<div class="ix-btitle">{{ ios.sheet.name }}</div><div class="ix-gtitle">Server information</div><div class="ix-group ix-server">${each('ios.sheet.server', 'x', '<div><div class="ix-i" style="-webkit-mask-image:url({{ x.icon }});mask-image:url({{ x.icon }});"></div>{{ x.label }}<b>{{ x.value }}</b></div>')}</div><div class="ix-gtitle ix-gap">Settings</div><div class="ix-group">${each('ios.sheet.actions', 'a', `<div role="button" onClick="{{ a.run }}" class="ix-line">${when('a.line', '<i></i>')}<div class="ix-ricon"><div class="ix-i" style="-webkit-mask-image:url({{ a.icon }});mask-image:url({{ a.icon }});"></div></div><div class="ix-label">{{ a.label }}</div>${chevron}</div>`)}</div>`))}
`;

const settingsRow = `<div role="button" onClick="{{ r.click }}" class="ix-line ix-set">${when('r.icon', '<div class="ix-ricon" style="background:{{ r.iconBg }};"><div class="ix-i" style="background:{{ r.iconFg }};-webkit-mask-image:url({{ r.icon }});mask-image:url({{ r.icon }});"></div></div>')}${when('r.showLabel', `<div class="ix-label" style="opacity:{{ r.op }};">{{ r.label }}${when('r.hint', '<div class="ix-hint">{{ r.hint }}</div>')}</div>`)}${when('r.isStepper', `<div role="button" aria-label="Less" onClick="{{ r.dec }}" class="ix-step" style="color:{{ r.decFg }};">${icon('minus', 'ix-i')}</div><div class="ix-stepv">{{ r.value }}</div><div role="button" aria-label="More" onClick="{{ r.inc }}" class="ix-step" style="color:{{ r.incFg }};">${icon('plus', 'ix-i')}</div>`)}${when('r.isField', '<input value="{{ r.value }}" onChange="{{ r.onChange }}" placeholder="{{ r.ph }}" class="ix-field">')}${when('r.isRadio', '<div class="ix-radio" style="border-color:{{ r.rRing }};"><div style="background:{{ r.rDot }};"></div></div>')}${when('r.showValue', '<div class="ix-value">{{ r.value }}</div>')}${when('r.isToggle', '<div role="switch" onClick="{{ r.toggle }}" class="ix-switch" style="background:{{ r.swBg }};"><div style="transform:translateX({{ r.knobX }});"></div></div>')}${when('r.isLink', chevron)}${when('r.sep', '<i class="ix-under"></i>')}</div>`;
const SETTINGS = `${when('settingsOpen', sheet('closeSettings', 'Settings', 'ix-full', `<div class="ix-fhead">${when('hasSub', button('subBack', 'ix-back', icon('arrow-left', 'ix-i'), 'Back'))}<div class="ix-ftitle">{{ ios.sTitle }}</div></div><div data-ios-scroll="1" class="ix-body">${each('sGroups', 'g', `<div class="ix-sgroup">${when('g.title', '<div class="ix-gtitle">{{ g.title }}</div>')}<div class="ix-group">${each('g.rows', 'r', settingsRow)}</div>${when('g.footer', '<div class="ix-foot">{{ g.footer }}</div>')}${when('g.mono', '<div class="ix-mono">{{ g.mono }}</div>')}</div>`)}</div>`))}
`;
const CUSTOMIZE = `${when('custOpen', sheet('closeCust', 'Customize', 'ix-full', `<div class="ix-fhead"><div class="ix-ftitle">Home sections</div></div><div data-ios-scroll="1" class="ix-body ix-pills">${each('ios.cust.rows', 'r', `<div class="{{ r.cls }}">${when('r.pinned', mask('./shell/ios-icons/pin.svg', 'ix-i ix-pin'))}${when('r.movable', `<div role="button" aria-label="Move {{ r.label }}" data-ios-drag="1" onTouchStart="{{ r.drag }}" onClick="{{ r.move }}" class="ix-handle"><b></b><b></b><b></b></div>`)}<div class="ix-plabel">{{ r.label }}${when('r.hasSub', '<div>{{ r.sub }}</div>')}</div>${when('r.hasOptions', button('r.settings', 'ix-sq', mask('./shell/ios-icons/sliders.svg', 'ix-i'), 'Options for {{ r.label }}'))}${button('r.remove', 'ix-sq', mask('./shell/ios-icons/trash.svg', 'ix-i'), 'Remove {{ r.label }}')}</div>`)}${button('ios.cust.add', 'ix-plus', icon('plus', 'ix-i'), 'Add section')}</div>`))}
`;
const ADD = `${when('addOpen', sheet('closeAdd', 'Add playlist', 'ix-bottom ix-add', `<div class="ix-bhead">${button('ios.add.back', 'ix-back', icon('arrow-left', 'ix-i'), 'Back')}<div class="ix-ftitle">Add playlist</div></div>
${when('addStep1', `<div class="ix-gtitle">Select the type of playlist</div><div class="ix-group">${each('ios.add.types', 't', `<div role="button" onClick="{{ t.select }}" class="ix-line ix-type">${when('t.line', '<i></i>')}<div class="ix-label">{{ t.label }}</div>${radio('t.on')}</div>`)}</div>`)}
${when('addStep2', `${each('addFields', 'f', '<div class="ix-gtitle">{{ f.label }}</div><div class="ix-group ix-input"><input value="{{ f.value }}" onChange="{{ f.onChange }}" placeholder="{{ f.ph }}" type="{{ f.type }}" autocapitalize="off" autocorrect="off" spellcheck="false" aria-label="{{ f.label }}"></div>')}<div class="ix-foot">{{ addSub }}</div>`)}
${when('addStep3', `<div class="ix-gtitle">{{ addSub }}</div><div class="ix-group">${each('importSteps', 'st', '<div class="ix-import"><div><span>{{ st.label }}</span><span>{{ st.status }}</span></div><div class="ix-prog"><div style="width:{{ st.pct }};"></div></div></div>')}</div>`)}
${button('ios.add.next', '{{ ios.add.cls }}', '{{ ios.add.label }}')}`))}
`;

/** [start marker, end marker, replacement]: everything from start up to (not including) end is replaced. */
export const REGIONS = Object.freeze([
  ['<!-- HOME -->', '<!-- LIVE / SERIES / MOVIES library -->', HOME],
  ['<!-- LIVE / SERIES / MOVIES library -->', '<!-- Category screen -->', LIBRARY],
  ['<!-- Header (Liquid Glass) -->', '<!-- Tab bar -->', HEADER],
  ['<!-- Tab bar -->', '<!-- Popover menus -->', TABS],
  ['<!-- Popover menus -->', '<sc-if value="{{ menuOpen }}"', PLAYLIST_SHEETS],
  ['<!-- Settings sheet -->', '<sc-if value="{{ srcOpen }}">', SETTINGS + CUSTOMIZE + ADD],
]);

function cut(html, start, end, replacement) {
  const from = html.indexOf(start), to = html.indexOf(end, from + start.length);
  if (from < 0 || to < 0) throw new Error(`iOS templates: could not find ${from < 0 ? start : end}`);
  return html.slice(0, from) + replacement + html.slice(to);
}
/** The rows inside every `<sc-for list="{{ name }}" as="x">…</sc-for>`; those lists contain no nested loop. */
function rowsOf(html, name, as, row) {
  const open = `<sc-for list="{{ ${name} }}" as="${as}">`, parts = html.split(open);
  if (parts.length < 2) throw new Error(`iOS templates: list ${name} (${as}) not found`);
  return parts.map((part, i) => (i ? open + row + part.slice(part.indexOf('</sc-for>')) : part)).join('');
}
function once(html, from, to) {
  if (html.split(from).length !== 2) throw new Error(`iOS templates: expected ${JSON.stringify(from)} exactly once`);
  return html.replace(from, () => to);
}
export function applyIosTemplates(source) {
  let html = source;
  for (const [start, end, replacement] of REGIONS) html = cut(html, start, end, replacement);
  html = rowsOf(html, 'gRows', 'r', guideRow);
  html = rowsOf(html, 'catRows', 'r', guideRow);
  html = rowsOf(html, 'catRows', 'm', poster);
  // Fixed offsets in the remaining screens assume the design's own status bar.
  html = html.split('padding:154px 16px').join('padding:calc(var(--ix-top) + 107px) 16px').split('top:100px;left:{{ menu.l }}').join('top:calc(var(--ix-top) + 53px);left:{{ menu.l }}');
  html = once(html, '<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:14px 10px;">\n                <sc-for list="{{ catRows }}" as="m">', '<div class="ix-grid">\n                <sc-for list="{{ catRows }}" as="m">');
  // Live TV opens on its own page (recent channels, guide preview, categories); the guide is one tap away.
  html = once(html, " && !(__RD && s.tab === 'live');", ';');
  html = once(html, "if (__RD && screen === 'guide') return this.setTab('live'); ", '');
  html = once(html, '<div style="height:120px;"></div>', '<div class="ix-end"></div>');
  html = once(html, "(s.screen === 'guide' || __RD && s.tab === 'live' && s.cat === null && !s.screen)", "s.screen === 'guide'");
  html = once(html, 'return window.__relayCatalogUI.mobile(this, {', 'return window.__relayIosUI.values(this, window.__relayCatalogUI.mobile(this, {');
  return once(html, '      toast: s.toast,\n    });\n  }\n}', '      toast: s.toast,\n    }));\n  }\n}');
}
