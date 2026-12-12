// Read-only live provider check. Output deliberately excludes provider URLs and credentials.
//   npm run provider:check            authentication on every server in docs/url_connection.rtf
//   npm run provider:check -- --full  plus the complete catalog, series details and a sample of each stream kind
// RELAY_XTREAM_URL (server or full get.php link) with RELAY_XTREAM_USER/RELAY_XTREAM_PASS replaces the document.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { parseCredentialDocument, verifyConnection, verifyConnections, maskHost } from './provider-verify.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CREDENTIAL_DOCUMENT = path.join(ROOT, 'docs/url_connection.rtf');

/** Authentication-only probe of a single connection (kept for scripts that expect the flat shape). */
export async function checkProvider(input, fetchImpl = fetch) {
  const result = await verifyConnection({ ...input, label: 'server' }, { fetch: fetchImpl, full: false });
  const { label, ...rest } = result;
  return rest;
}

function connectionsFromEnvironment(env) {
  if (!env.RELAY_XTREAM_URL) return null;
  const connection = { url: env.RELAY_XTREAM_URL, user: env.RELAY_XTREAM_USER, pass: env.RELAY_XTREAM_PASS };
  return [{ ...connection, label: maskHost(/^https?:\/\//i.test(connection.url) ? connection.url : 'http://' + connection.url) }];
}

function connectionsFromDocument() {
  const text = execFileSync('textutil', ['-convert', 'txt', '-stdout', CREDENTIAL_DOCUMENT], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  return parseCredentialDocument(text);
}

async function main() {
  const full = process.argv.includes('--full');
  let result;
  try {
    const connections = connectionsFromEnvironment(process.env) || connectionsFromDocument();
    result = await verifyConnections(connections, { full });
  } catch {
    result = { verified: false, phase: 'configuration', failure: 'CREDENTIALS_UNAVAILABLE' };
  }
  console.log(JSON.stringify(result, null, 2));
  if (!result.verified) process.exitCode = 1;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
