import { test, expect, _electron as electron } from '@playwright/test';
import { createRequire } from 'node:module';
import path from 'node:path';
import { mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

// DVR bridge (desktop/dvr.cjs via relay:dvr): the renderer API, validation, and playback of a
// finished recording through app://relay/recording/<id> in a real <video> element.
const DESKTOP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'desktop');
const desktopRequire = createRequire(path.join(DESKTOP_DIR, 'package.json'));
const electronBinary: string = desktopRequire('electron');
const ffmpeg: string = existsSync('/opt/homebrew/bin/ffmpeg') ? '/opt/homebrew/bin/ffmpeg' : desktopRequire('ffmpeg-static');
const RECORDING_ID = 'r0123456789abcdef';

test('DVR: relayShell.dvr validates input, schedules timers and plays a finished recording', async () => {
  const userData = mkdtempSync(path.join(tmpdir(), 'relay-electron-dvr-'));
  const file = path.join(userData, 'Finished.mp4');
  execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=25:duration=2', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', '-movflags', '+faststart', file]);
  const finished = { id: RECORDING_ID, timerId: 'seed', title: 'Seeded', channelSid: '1', channelName: 'One', start: Date.now() - 3_600_000, end: Date.now() - 1_800_000, file, bytes: 1, status: 'completed', reason: '' };
  writeFileSync(path.join(userData, 'recordings.json'), JSON.stringify({ items: [finished] }));

  const app = await electron.launch({ executablePath: electronBinary, args: [DESKTOP_DIR], cwd: DESKTOP_DIR, env: { ...process.env, RELAY_USER_DATA: userData } });
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!(window as any).relayShell?.dvr);
    const api = await page.evaluate(() => Object.keys((window as any).relayShell.dvr).sort());
    expect(api).toEqual(['chooseFolder', 'folder', 'list', 'onChange', 'playbackUrl', 'remove', 'setQuota', 'setTimers', 'usage']);

    const results = await page.evaluate(async (id) => {
      const dvr = (window as any).relayShell.dvr;
      const errorOf = (p: Promise<unknown>) => p.then(() => 'ok', (e: Error) => e.message);
      const events: unknown[] = [];
      dvr.onChange((s: unknown) => events.push(s));
      const start = Date.now() + 86_400_000;
      const pushed = await dvr.setTimers([{ id: '101@' + start, kind: 'once', channelSid: '101', channelName: 'News', title: 'Late News', start, end: start + 1_800_000 }, { id: 'bad', channelSid: '../x' }]);
      // The renderer owns the schedule (shell/dvr-ui.js pushes __relayDvrTimers on every change).
      (window as any).__relayDvrTimers.add({ kind: 'once', channelSid: '101', channelName: 'News', title: 'Late News', start, end: start + 1_800_000 });
      for (let i = 0; i < 50 && !(await dvr.list()).items.some((x: any) => x.status === 'scheduled'); i++) await new Promise((r) => setTimeout(r, 100));
      return {
        accepted: pushed.accepted, rejected: pushed.rejected.length,
        statuses: (await dvr.list()).items.map((x: any) => x.status).sort(),
        badRemove: await errorOf(dvr.remove('../../etc/passwd')),
        badQuota: await errorOf(dvr.setQuota(-5)),
        quota: (await dvr.setQuota(20)).quotaBytes,
        usage: await dvr.usage(),
        folder: (await dvr.folder()).defaultFolder,
        events: events.length,
        url: dvr.playbackUrl(id),
        missing: (await fetch('app://relay/recording/rffffffffffffffff')).status,
        traversal: (await fetch('app://relay/recording/..%2F..%2Fetc%2Fpasswd')).status,
      };
    }, RECORDING_ID);
    expect(results.accepted).toBe(1);
    expect(results.rejected).toBe(1);
    expect(results.statuses).toEqual(['completed', 'scheduled']);
    expect(results.badRemove).toMatch(/Unknown recording/);
    expect(results.badQuota).toMatch(/storage limit/);
    expect(results.quota).toBe(20 * 1024 ** 3);
    expect(results.usage.quotaBytes).toBe(20 * 1024 ** 3);
    expect(results.folder).toMatch(/Relay TV Recordings$/);
    expect(results.events).toBeGreaterThan(0);
    expect(results.url).toBe(`app://relay/recording/${RECORDING_ID}`);
    expect(results.missing).toBe(404);
    expect([403, 404]).toContain(results.traversal); // never a file outside the recordings list

    // The existing player path: a <video> element plays the recording from the protocol route.
    const playback = await page.evaluate((url) => new Promise<{ duration: number; width: number }>((resolve, reject) => {
      const v = document.createElement('video');
      v.muted = true;
      v.onloadedmetadata = () => resolve({ duration: v.duration, width: v.videoWidth });
      v.onerror = () => reject(new Error('video error ' + (v.error && v.error.code)));
      v.src = url;
    }), results.url);
    expect(playback.width).toBe(160);
    expect(playback.duration).toBeGreaterThan(1.5);
  } finally {
    await app.close();
  }
});
