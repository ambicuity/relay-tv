'use strict';
// "Send to TV" from the desktop app (shell/pair-ui.js): the renderer passes the TV address, the one-time
// code and the synced settings; the playlist login is added here (it never reaches the page) and the
// setup bundle is posted to the TV's temporary setup service on the local network.
// Plaintext HTTP by design: private-LAN only, 6-digit code, ephemeral port bound while the pairing
// screen is open. Keep the server lifetime tied to that screen; do not reuse the bundle elsewhere.
const { net } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const provider = require('./provider.cjs');

const TIMEOUT_MS = 20_000;

function lib() {
  for (const dir of [path.join(__dirname, 'www'), path.join(__dirname, '..', 'www', 'desktop')]) {
    const file = path.join(dir, 'shell', 'pair.js');
    if (fs.existsSync(file)) return require(file);
  }
  throw new Error('Relay TV: shell/pair.js not found. Run `npm run build:www` in relay-tv-apps first.');
}

async function send(host, port, code, bundle) {
  const P = lib();
  const target = P.parseTvAddress(`${host}:${port}`); // private LAN IPv4 only
  if (!P.validCode(code)) throw new Error('Enter the 6-digit code shown on the TV.');
  const connection = provider.pairConnection();
  if (!connection) throw new Error('Connect a playlist in this app first, then send it to the TV.');
  const full = P.validateBundle({ ...(bundle || {}), v: P.VERSION, connection });
  let res;
  try {
    res = await net.fetch(`http://${target.host}:${target.port}/pair`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: String(code), bundle: full }), signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new Error('The TV could not be reached. Make sure both devices are on the same Wi-Fi and the setup screen is open on the TV.');
  }
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}

module.exports = { send };
