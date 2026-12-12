// VPN provider catalog shared by every app and the desktop main process (UMD: window.__relayVpnCatalog
// in the apps, module.exports in Node). Holds what the Settings screens show (names, logos, help
// pages, how each provider can be set up), the FastestVPN server list for signing in with an account,
// automatic location naming from a server host name, and the safety filter for imported .ovpn files.
// No secrets live here: the OpenVPN certificates in the FastestVPN template are the public ones the
// provider publishes for every customer.
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.__relayVpnCatalog = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---- providers ---------------------------------------------------------------------------------
  // methods: 'signin' = Relay connects with the account login (built-in server list),
  //          'ovpn'   = import the provider's .ovpn file and sign in with the account login,
  //          'wireguard' = import a WireGuard .conf generated in the provider's account.
  var PROVIDERS = [
    { id: 'fastestvpn', label: 'FastestVPN', site: 'https://fastestvpn.com', methods: ['signin', 'wireguard', 'ovpn'], help: 'https://support.fastestvpn.com/', loginHint: 'Your FastestVPN username and password (the ones you use in the FastestVPN app).' },
    { id: 'nordvpn', label: 'NordVPN', site: 'https://nordvpn.com', methods: ['wireguard', 'ovpn'], help: 'https://support.nordvpn.com/hc/en-us/articles/20398642652561', loginHint: 'Use your NordVPN service credentials (Nord Account ▸ NordVPN ▸ Manual setup), not your email login.' },
    { id: 'protonvpn', label: 'Proton VPN', site: 'https://protonvpn.com', methods: ['wireguard', 'ovpn'], help: 'https://account.protonvpn.com/downloads', loginHint: 'Use the OpenVPN / IKEv2 username and password from account.protonvpn.com ▸ Account.' },
    { id: 'surfshark', label: 'Surfshark', site: 'https://surfshark.com', methods: ['wireguard', 'ovpn'], help: 'https://my.surfshark.com/vpn/manual-setup/main', loginHint: 'Use the service credentials from Surfshark ▸ Manual setup, not your email login.' },
    { id: 'mullvad', label: 'Mullvad', site: 'https://mullvad.net', methods: ['wireguard', 'ovpn'], help: 'https://mullvad.net/en/account/wireguard-config', loginHint: 'Your Mullvad account number is the username; the password is “m”.' },
    { id: 'expressvpn', label: 'ExpressVPN', site: 'https://www.expressvpn.com', methods: ['ovpn'], help: 'https://www.expressvpn.com/setup#manual', loginHint: 'Use the manual-configuration username and password from ExpressVPN ▸ Set up other devices.' },
    { id: 'pia', label: 'Private Internet Access', site: 'https://www.privateinternetaccess.com', methods: ['wireguard', 'ovpn'], help: 'https://www.privateinternetaccess.com/openvpn-configuration-generator', loginHint: 'Your PIA username (p1234567) and password.' },
    { id: 'windscribe', label: 'Windscribe', site: 'https://windscribe.com', methods: ['wireguard', 'ovpn'], help: 'https://windscribe.com/getconfig/openvpn', loginHint: 'Use the OpenVPN credentials shown on the Windscribe config generator page.' },
    { id: 'ipvanish', label: 'IPVanish', site: 'https://www.ipvanish.com', methods: ['wireguard', 'ovpn'], help: 'https://support.ipvanish.com/', loginHint: 'Your IPVanish username and password.' },
    { id: 'purevpn', label: 'PureVPN', site: 'https://www.purevpn.com', methods: ['wireguard', 'ovpn'], help: 'https://my.purevpn.com/', loginHint: 'Use the VPN credentials from the PureVPN member area.' },
    { id: 'ivpn', label: 'IVPN', site: 'https://www.ivpn.net', methods: ['wireguard', 'ovpn'], help: 'https://www.ivpn.net/setup/', loginHint: 'Your IVPN account ID is the username; the password is “ivpn”.' },
    { id: 'torguard', label: 'TorGuard', site: 'https://torguard.net', methods: ['wireguard', 'ovpn'], help: 'https://torguard.net/tgconf.php', loginHint: 'Use your TorGuard VPN username and password (not the client-area login).' },
    { id: 'vyprvpn', label: 'VyprVPN', site: 'https://www.vyprvpn.com', methods: ['wireguard', 'ovpn'], help: 'https://support.vyprvpn.com/', loginHint: 'Your VyprVPN email and password.' },
    { id: 'privatevpn', label: 'PrivateVPN', site: 'https://privatevpn.com', methods: ['wireguard', 'ovpn'], help: 'https://privatevpn.com/support', loginHint: 'Your PrivateVPN username and password.' },
    { id: 'privado', label: 'PrivadoVPN', site: 'https://privadovpn.com', methods: ['wireguard', 'ovpn'], help: 'https://privadovpn.com/support/', loginHint: 'Your PrivadoVPN username and password.' },
    { id: 'hidemyass', label: 'HMA (HideMyAss)', site: 'https://www.hidemyass.com', methods: ['ovpn'], help: 'https://support.hidemyass.com/', loginHint: 'Use the OpenVPN username and password from your HMA account.' },
    { id: 'slickvpn', label: 'SlickVPN', site: 'https://www.slickvpn.com', methods: ['wireguard', 'ovpn'], help: 'https://www.slickvpn.com/tutorials/', loginHint: 'Your SlickVPN username and password.' },
    { id: 'giganews', label: 'Giganews VyprVPN', site: 'https://giganews.com', methods: ['wireguard', 'ovpn'], help: 'https://www.giganews.com/', loginHint: 'Your Giganews username and password.' },
    { id: 'custom', label: 'Other provider', site: '', methods: ['wireguard', 'ovpn'], help: '', loginHint: 'The VPN username and password your provider gave you.' },
  ];
  PROVIDERS.forEach(function (p) {
    p.logo = p.id === 'custom' ? '' : 'shell/vpn-logos/' + p.id + '.png';
    // Protocol summary shown under the provider's name.
    p.protocols = [p.methods.indexOf('wireguard') >= 0 ? 'WireGuard' : '', p.methods.some(function (m) { return m === 'signin' || m === 'ovpn'; }) ? 'OpenVPN' : ''].filter(Boolean);
    Object.freeze(p.methods); Object.freeze(p.protocols); Object.freeze(p);
  });
  Object.freeze(PROVIDERS);
  function provider(id) {
    for (var i = 0; i < PROVIDERS.length; i++) if (PROVIDERS[i].id === id) return PROVIDERS[i];
    return null;
  }

  // ---- FastestVPN servers (from support.fastestvpn.com/download/fastestvpn_ovpn) -------------------
  // [id, ISO country, city or label, host]. Every server listens on 4443 over UDP and TCP.
  var FASTEST = [
    ['us-newyork', 'US', 'New York', 'us-ny1.jumptoserver.com'], ['us-ashburn', 'US', 'Ashburn', 'us-ash.jumptoserver.com'],
    ['us-washington', 'US', 'Washington', 'us-wt1.jumptoserver.com'], ['us-chicago', 'US', 'Chicago', 'us-ch.jumptoserver.com'],
    ['us-miami', 'US', 'Miami', 'us-mia.jumptoserver.com'], ['us-seattle', 'US', 'Seattle', 'us-se.jumptoserver.com'],
    ['us-stream', 'US', 'Streaming', 'us-ash-stream.jumptoserver.com'],
    ['ca-1', 'CA', 'Canada', 'ca-01.jumptoserver.com'], ['ca-stream', 'CA', 'Streaming', 'ca-stream.jumptoserver.com'],
    ['mx', 'MX', 'Mexico', 'mx3.jumptoserver.com'], ['br-1', 'BR', 'Brazil 1', 'br-03.jumptoserver.com'], ['br-2', 'BR', 'Brazil 2', 'br-04.jumptoserver.com'],
    ['co', 'CO', 'Colombia', 'clmb.jumptoserver.com'],
    ['gb-1', 'GB', 'London 1', 'uk-01.jumptoserver.com'], ['gb-2', 'GB', 'London 2', 'uk-02.jumptoserver.com'], ['gb-stream', 'GB', 'Streaming', 'uk-streaming.jumptoserver.com'],
    ['ie', 'IE', 'Ireland', 'ir.jumptoserver.com'], ['fr-1', 'FR', 'Paris 1', 'fr.jumptoserver.com'], ['fr-2', 'FR', 'Paris 2', 'fr2.jumptoserver.com'],
    ['fr-via-gb', 'FR', 'Double VPN via UK', 'uk-dbl.jumptoserver.com'],
    ['de-frankfurt', 'DE', 'Frankfurt', 'de-01.jumptoserver.com'], ['de-dus1', 'DE', 'Düsseldorf 1', 'de-dus1.jumptoserver.com'], ['de-dus2', 'DE', 'Düsseldorf 2', 'de-dus2.jumptoserver.com'],
    ['be', 'BE', 'Brussels', 'bel-01.jumptoserver.com'], ['lu', 'LU', 'Luxembourg', 'lux1.jumptoserver.com'], ['ch', 'CH', 'Zurich', 'ch-01.jumptoserver.com'],
    ['ch-via-us', 'CH', 'Double VPN via USA', 'us-dvpn.jumptoserver.com'], ['at', 'AT', 'Vienna', 'at-01.jumptoserver.com'],
    ['it', 'IT', 'Milan', 'it-01.jumptoserver.com'], ['es', 'ES', 'Madrid', 'es-01.jumptoserver.com'], ['pt', 'PT', 'Lisbon', 'pt.jumptoserver.com'],
    ['dk', 'DK', 'Copenhagen', 'dk-01.jumptoserver.com'], ['no', 'NO', 'Oslo', 'nr-01.jumptoserver.com'], ['se', 'SE', 'Stockholm', 'se-01.jumptoserver.com'],
    ['fi', 'FI', 'Helsinki', 'fi.jumptoserver.com'], ['pl', 'PL', 'Warsaw', 'pl.jumptoserver.com'], ['cz', 'CZ', 'Prague', 'cz-01.jumptoserver.com'],
    ['hu', 'HU', 'Budapest', 'hng.jumptoserver.com'], ['ro', 'RO', 'Bucharest', 'ro-01.jumptoserver.com'], ['bg', 'BG', 'Sofia', 'bg-01.jumptoserver.com'],
    ['rs', 'RS', 'Belgrade', 'rs-01.jumptoserver.com'], ['gr', 'GR', 'Athens', 'grc.jumptoserver.com'], ['tr', 'TR', 'Istanbul', 'tr.jumptoserver.com'],
    ['ru', 'RU', 'Moscow', 'ru-vr.jumptoserver.com'], ['za', 'ZA', 'Johannesburg', 'sa-jn.jumptoserver.com'], ['in', 'IN', 'India', 'in-vr.jumptoserver.com'],
    ['hk', 'HK', 'Hong Kong', 'hk.jumptoserver.com'], ['jp', 'JP', 'Tokyo', 'jp-op.jumptoserver.com'], ['kr', 'KR', 'Seoul', 'kr.jumptoserver.com'],
    ['my', 'MY', 'Kuala Lumpur', 'my2.jumptoserver.com'], ['au', 'AU', 'Sydney', 'auau.jumptoserver.com'],
  ].map(function (s) { return Object.freeze({ id: s[0], country: s[1], city: s[2], host: s[3], port: 4443 }); });
  Object.freeze(FASTEST);
  var SERVERS = Object.freeze({ fastestvpn: FASTEST });
  function servers(providerId) { return SERVERS[providerId] || []; }
  /** "London 1, United Kingdom"; just "Canada" when the server is named after its country. */
  function serverLabel(s) {
    if (!s) return '';
    var country = countryName(s.country);
    return s.city && s.city.indexOf(country) !== 0 ? s.city + ', ' + country : (s.city || country);
  }
  /** Flag and label with a fixed gap, for rows and summaries. */
  function withFlag(flagText, label) { return flagText ? flagText + '\u2002' + label : label; }
  function server(providerId, id) {
    var list = servers(providerId);
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  }

  // ---- countries and flags -------------------------------------------------------------------------
  var regionNames = null;
  try { regionNames = new Intl.DisplayNames(['en'], { type: 'region' }); } catch (e) { regionNames = null; }
  var ALIASES = { UK: 'GB', EL: 'GR' };
  /** ISO 3166 code for a 2-letter token, or '' when it is not a country. */
  function countryCode(token) {
    var c = String(token || '').toUpperCase();
    if (ALIASES[c]) c = ALIASES[c];
    if (!/^[A-Z]{2}$/.test(c) || !regionNames) return '';
    var name = '';
    try { name = regionNames.of(c); } catch (e) { return ''; }
    return name && name !== c && !/^Unknown/i.test(name) ? c : '';
  }
  function countryName(code) {
    if (!code) return '';
    try { return (regionNames && regionNames.of(code)) || code; } catch (e) { return code; }
  }
  function flag(code) {
    if (!/^[A-Z]{2}$/.test(String(code || ''))) return '';
    return String.fromCodePoint(0x1F1E6 + code.charCodeAt(0) - 65, 0x1F1E6 + code.charCodeAt(1) - 65);
  }

  // ---- automatic location from a server host -----------------------------------------------------
  // Providers name servers like us-at.jumptoserver.com, us-atl-wg-001.relays.mullvad.net,
  // de-fra.prod.surfshark.com or uk1234.nordvpn.com: a country code, then often a city code.
  var CITY_CODES = {
    at: 'Atlanta', atl: 'Atlanta', ny: 'New York', ny1: 'New York', nyc: 'New York', ch: 'Chicago', chi: 'Chicago',
    mia: 'Miami', ash: 'Ashburn', se: 'Seattle', sea: 'Seattle', wt: 'Washington', wt1: 'Washington', was: 'Washington',
    dc: 'Washington', la: 'Los Angeles', lax: 'Los Angeles', dal: 'Dallas', den: 'Denver', phx: 'Phoenix', sf: 'San Francisco',
    sfo: 'San Francisco', sj: 'San Jose', sjc: 'San Jose', lv: 'Las Vegas', las: 'Las Vegas', hou: 'Houston', bos: 'Boston',
    slc: 'Salt Lake City', lon: 'London', man: 'Manchester', fra: 'Frankfurt', dus: 'Düsseldorf', ber: 'Berlin',
    ams: 'Amsterdam', par: 'Paris', mad: 'Madrid', mil: 'Milan', sto: 'Stockholm', tor: 'Toronto', mtl: 'Montreal',
    van: 'Vancouver', syd: 'Sydney', mel: 'Melbourne', tok: 'Tokyo', tyo: 'Tokyo', sin: 'Singapore', zrh: 'Zurich',
    vie: 'Vienna', waw: 'Warsaw', prg: 'Prague', cph: 'Copenhagen', osl: 'Oslo', hel: 'Helsinki', dub: 'Dublin',
  };
  function hostOf(endpoint) {
    var s = String(endpoint || '').trim();
    var v6 = /^\[([^\]]+)\](?::\d+)?$/.exec(s);
    if (v6) return v6[1];
    return s.replace(/:\d+$/, '').toLowerCase();
  }
  /** { country, city, label, flag } for a server host or host:port, never throwing. */
  function describeEndpoint(endpoint, providerId) {
    var host = hostOf(endpoint);
    var known = null;
    Object.keys(SERVERS).forEach(function (pid) {
      if (providerId && pid !== providerId) return;
      SERVERS[pid].forEach(function (s) { if (!known && s.host === host) known = s; });
    });
    if (known) return { country: known.country, city: known.city, label: serverLabel(known), flag: flag(known.country), host: host };
    if (!host || /^[\d.]+$/.test(host) || host.indexOf(':') >= 0) return place('', '', host);
    var first = host.split('.')[0];
    var tokens = first.split(/[-_]/).filter(Boolean);
    var lead = /^([a-z]{2})(\d*)$/.exec(tokens[0] || '');
    var country = lead ? countryCode(lead[1]) : '';
    var city = '';
    if (country && tokens.length > 1) {
      var code = tokens[1].replace(/\d+$/, '');
      if (code && CITY_CODES[code]) city = CITY_CODES[code];
    }
    return place(country, city, host);
  }
  function place(country, city, host) {
    var name = countryName(country);
    var cityLabel = city && city !== name ? city : '';
    var label = country ? (cityLabel ? cityLabel + ', ' + name : name) : (host || 'Custom server');
    return { country: country, city: cityLabel, label: label, flag: flag(country), host: host };
  }

  // ---- .ovpn safety filter -------------------------------------------------------------------------
  // OpenVPN runs with admin rights, and directives like `up`, `script-security` or `plugin` would run
  // programs from the file. Only connection settings are kept; inline certificate blocks are kept;
  // everything else is refused by name so the user knows why the file was rejected.
  var SAFE = ['client', 'dev', 'dev-type', 'proto', 'remote', 'remote-random', 'remote-random-hostname', 'port', 'rport', 'lport',
    'resolv-retry', 'nobind', 'persist-key', 'persist-tun', 'tun-mtu', 'mssfix', 'fragment', 'ping', 'ping-restart', 'ping-exit',
    'keepalive', 'reneg-sec', 'comp-lzo', 'compress', 'allow-compression', 'cipher', 'data-ciphers', 'data-ciphers-fallback',
    'ncp-ciphers', 'auth', 'tls-client', 'tls-version-min', 'tls-cipher', 'tls-ciphersuites', 'remote-cert-tls', 'ns-cert-type',
    'verify-x509-name', 'key-direction', 'auth-user-pass', 'auth-nocache', 'auth-retry', 'verb', 'mute', 'mute-replay-warnings',
    'explicit-exit-notify', 'redirect-gateway', 'block-outside-dns', 'pull', 'pull-filter', 'route-delay', 'route-method',
    'sndbuf', 'rcvbuf', 'fast-io', 'float', 'connect-retry', 'connect-retry-max', 'connect-timeout', 'server-poll-timeout',
    'hand-window', 'tran-window', 'replay-window', 'setenv', 'ignore-unknown-option', 'topology', 'route', 'route-ipv6',
    'tun-ipv6', 'tls-timeout', 'push-peer-info', 'udp-mtu', 'link-mtu', 'mtu-disc', 'proto-force', 'tls-auth', 'tls-crypt',
    'tls-crypt-v2', 'ca', 'cert', 'key', 'pkcs12', 'auth-token', 'peer-fingerprint'];
  var INLINE = ['ca', 'cert', 'key', 'tls-auth', 'tls-crypt', 'tls-crypt-v2', 'extra-certs', 'pkcs12', 'peer-fingerprint'];
  var MAX_OVPN = 65536;
  /** Returns { config, remotes:[{host,port,proto}] } or throws a user-facing Error. */
  function sanitizeOvpn(text) {
    var src = String(text || '');
    if (!src.trim()) throw new Error('Choose your provider’s .ovpn file.');
    if (src.length > MAX_OVPN) throw new Error('That file is too large to be an OpenVPN configuration.');
    var lines = src.replace(/\r\n?/g, '\n').split('\n');
    var out = [], remotes = [], refused = [], block = null, skip = null, proto = 'udp', fileRefs = [];
    for (var i = 0; i < lines.length; i++) {
      var raw = lines[i], line = raw.trim();
      if (skip) { if (line.toLowerCase() === '</' + skip + '>') skip = null; continue; } // unknown block: dropped whole
      if (block) {
        out.push(raw.replace(/\s+$/, ''));
        if (line.toLowerCase() === '</' + block + '>') block = null;
        continue;
      }
      if (!line || line[0] === '#' || line[0] === ';') continue;
      var open = /^<([a-z0-9-]+)>$/i.exec(line);
      if (open) {
        var tag = open[1].toLowerCase();
        if (INLINE.indexOf(tag) < 0) { refused.push('<' + tag + '>'); skip = tag; continue; }
        block = tag; out.push('<' + tag + '>'); continue;
      }
      var parts = line.split(/\s+/), name = parts[0].replace(/^--/, '').toLowerCase();
      if (SAFE.indexOf(name) < 0) { if (refused.indexOf(name) < 0) refused.push(name); continue; }
      // Certificates must be inline: a path would make OpenVPN read files on this computer.
      if (INLINE.indexOf(name) >= 0 && parts.length > 1 && !(name === 'tls-auth' && parts[1] === '[inline]')) { fileRefs.push(name); continue; }
      if (name === 'auth-user-pass') { out.push('auth-user-pass'); continue; } // the login file is supplied by Relay
      if (name === 'setenv' && !/^setenv\s+(CLIENT_CERT|UV_[A-Z_]+|FORWARD_COMPATIBLE)\s/i.test(line)) { refused.push('setenv ' + (parts[1] || '')); continue; }
      if (name === 'proto') proto = /tcp/i.test(parts[1] || '') ? 'tcp' : 'udp';
      if (name === 'remote') {
        var host = parts[1] || '', port = Number(parts[2]) || 1194;
        if (!/^[a-z0-9.-]+$/i.test(host) || port < 1 || port > 65535) throw new Error('A remote line in the file is not a valid server.');
        remotes.push({ host: host.toLowerCase(), port: port, proto: parts[3] ? (/tcp/i.test(parts[3]) ? 'tcp' : 'udp') : '' });
      }
      out.push(parts.join(' '));
    }
    if (block) throw new Error('The file has an unfinished <' + block + '> section.');
    if (fileRefs.length) throw new Error('The file points to certificate files on disk (' + fileRefs.join(', ') + '). Use the provider’s single-file .ovpn download, which has them built in.');
    var dangerous = refused.filter(function (n) { return /^(up|down|script-security|plugin|route-up|route-pre-down|ipchange|client-connect|client-disconnect|learn-address|tls-verify|auth-user-pass-verify|config|cd|chroot|daemon|management|log|log-append|writepid|status|iproute|ifconfig|up-restart|setenv)/.test(n); });
    if (dangerous.length) throw new Error('For your safety Relay does not run .ovpn files that start programs (' + dangerous.slice(0, 3).join(', ') + '). Download a standard configuration from your provider.');
    if (!remotes.length) throw new Error('The file has no server (remote) line.');
    if (!/^<ca>$/m.test(out.join('\n'))) throw new Error('The file has no <ca> certificate. Use the provider’s single-file .ovpn download.');
    remotes.forEach(function (r) { if (!r.proto) r.proto = proto; });
    return { config: out.join('\n') + '\n', remotes: remotes };
  }

  return Object.freeze({
    PROVIDERS: PROVIDERS, provider: provider, servers: servers, server: server,
    describeEndpoint: describeEndpoint, flag: flag, serverLabel: serverLabel, withFlag: withFlag, countryName: countryName, countryCode: countryCode,
    sanitizeOvpn: sanitizeOvpn,
  });
});
