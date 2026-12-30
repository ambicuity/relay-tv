// Puts VideoLAN's own MobileVLCKit (the iPhone app's second video engine, LGPL 2.1) into mobile/ios/VLC.
// The package is 230 MB with every architecture and debug symbols, so it is not in git: run
// `npm run ios:vlc` once before building the iPhone app. Pass a path to use an already downloaded file.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const VERSION = '3.7.5';
const URL = `https://download.videolan.org/pub/cocoapods/prod/MobileVLCKit-${VERSION}-a213fd11-6de05adc.tar.xz`;
const SHA256 = 'a76f7a6cfcde4209b56f943e6e18400659d8a7a93ff482f8b1d059468d11e6be'; // as in VideoLAN's podspec
const HOME = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'mobile', 'ios', 'VLC');
const FRAMEWORK = path.join(HOME, 'MobileVLCKit.xcframework'), STAMP = path.join(FRAMEWORK, '.version');
const SLICES = [['ios-arm64_armv7_armv7s', 'device'], ['ios-arm64_x86_64-simulator', 'simulator']];

// Apple asks every library for the reasons it uses these system calls; VideoLAN's package has no such file.
const REASONS = { UserDefaults: 'CA92.1', FileTimestamp: 'C617.1', SystemBootTime: '35F9.1', DiskSpace: 'E174.1' };
const PRIVACY = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>NSPrivacyTracking</key><false/><key>NSPrivacyTrackingDomains</key><array/><key>NSPrivacyCollectedDataTypes</key><array/>
<key>NSPrivacyAccessedAPITypes</key><array>
${Object.entries(REASONS).map(([api, reason]) => `<dict><key>NSPrivacyAccessedAPIType</key><string>NSPrivacyAccessedAPICategory${api}</string><key>NSPrivacyAccessedAPITypeReasons</key><array><string>${reason}</string></array></dict>`).join('\n')}
</array></dict></plist>
`;

const run = (cmd, args) => execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'inherit'] });

async function archive(work) {
  const given = process.argv[2], file = given ? path.resolve(given) : path.join(work, 'kit.tar.xz');
  if (!given) {
    const res = await fetch(URL);
    if (!res.ok) throw new Error(`VideoLAN answered ${res.status}`);
    writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  }
  const sum = createHash('sha256').update(readFileSync(file)).digest('hex');
  if (sum !== SHA256) throw new Error(`Checksum mismatch for MobileVLCKit: ${sum}`);
  return file;
}

/** Adds the privacy file to each framework that lacks this one, and signs it again. */
function declarePrivacy() {
  for (const slice of readdirSync(FRAMEWORK).filter((name) => name.startsWith('ios-'))) {
    const framework = path.join(FRAMEWORK, slice, 'MobileVLCKit.framework'), file = path.join(framework, 'PrivacyInfo.xcprivacy');
    if (existsSync(file) && readFileSync(file, 'utf8') === PRIVACY) continue;
    writeFileSync(file, PRIVACY);
    run('/usr/bin/codesign', ['--force', '--sign', '-', framework]);
  }
}

if (existsSync(STAMP) && readFileSync(STAMP, 'utf8') === VERSION) {
  declarePrivacy();
  process.stdout.write(`MobileVLCKit ${VERSION} is in place\n`);
} else {
  const work = mkdtempSync(path.join(tmpdir(), 'relay-vlc-'));
  try {
    run('/usr/bin/tar', ['xf', await archive(work), '-C', work, '--exclude', '*dSYM*', '--include', '*xcframework*', '--include', '*COPYING*']);
    const from = path.join(work, 'MobileVLCKit-binary'), args = ['-create-xcframework'];
    for (const [slice, name] of SLICES) {
      const framework = path.join(work, name, 'MobileVLCKit.framework');
      mkdirSync(path.dirname(framework));
      cpSync(path.join(from, 'MobileVLCKit.xcframework', slice, 'MobileVLCKit.framework'), framework, { recursive: true });
      // Every supported iPhone and Mac is arm64; Xcode signs the framework again when it embeds it.
      run('/usr/bin/lipo', [path.join(framework, 'MobileVLCKit'), '-thin', 'arm64', '-output', path.join(framework, 'MobileVLCKit')]);
      rmSync(path.join(framework, '_CodeSignature'), { recursive: true, force: true });
      run('/usr/bin/codesign', ['--force', '--sign', '-', framework]);
      args.push('-framework', framework);
    }
    rmSync(FRAMEWORK, { recursive: true, force: true });
    run('/usr/bin/xcodebuild', [...args, '-output', FRAMEWORK]);
    cpSync(path.join(from, 'COPYING.txt'), path.join(HOME, 'COPYING.txt'));
    declarePrivacy();
    writeFileSync(STAMP, VERSION);
    process.stdout.write(`MobileVLCKit ${VERSION} is ready\n`);
  } finally { rmSync(work, { recursive: true, force: true }); }
}
