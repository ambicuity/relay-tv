// Before an App Store release: are the iPhone app's AdMob ids Relay's own? `npm run ios:check-ads`.
// Test ids earn nothing, and ids of two different AdMob accounts never show an ad.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PLIST = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'mobile', 'ios', 'App', 'App', 'Info.plist');
const TEST_PUBLISHER = '3940256099942544', UNITS = ['banner', 'interstitial', 'open', 'rewarded'];

/** What is wrong with the ids in an Info.plist, in plain words; empty when it can be released. */
export function adProblems(plist) {
  const app = /<key>GADApplicationIdentifier<\/key>\s*<string>ca-app-pub-(\d{16})~\d{10}<\/string>/.exec(plist);
  if (!app) return ['The AdMob app id is missing or malformed: the app would close as soon as it opens.'];
  const problems = app[1] === TEST_PUBLISHER ? ['The app id is Google’s test id.'] : [], ids = new Set();
  for (const unit of UNITS) {
    const id = new RegExp(`<key>${unit}</key>\\s*<string>ca-app-pub-(\\d{16})/(\\d{10})</string>`).exec(plist);
    if (!id) { problems.push(`The ${unit} ad unit is missing or malformed.`); continue; }
    if (id[1] === TEST_PUBLISHER) problems.push(`The ${unit} ad unit is Google’s test unit.`);
    else if (id[1] !== app[1]) problems.push(`The ${unit} ad unit belongs to another AdMob account than the app id.`);
    if (ids.has(id[2])) problems.push(`The ${unit} ad unit is used twice.`);
    ids.add(id[2]);
  }
  return problems;
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const problems = adProblems(readFileSync(PLIST, 'utf8'));
  process.stdout.write(problems.length ? `Not ready for the App Store:\n- ${problems.join('\n- ')}\n` : 'The AdMob ids are ready for a release.\n');
  process.exitCode = problems.length ? 1 : 0;
}
