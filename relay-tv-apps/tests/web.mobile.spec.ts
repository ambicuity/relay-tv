import { test } from '@playwright/test';
import { collectErrors, waitForBoot } from './helpers';
import { mobileFlows } from './flows/mobile';
import { onboardingFlows } from './flows/onboarding';
import { profileFlows, settingsEntryFlow } from './flows/profiles';

test.describe('Relay TV mobile design — web bundle (Chromium, 412×915)', () => {
  for (const flow of [...mobileFlows, ...profileFlows, settingsEntryFlow('mobile'), ...onboardingFlows({ sheet: 'Add playlist', importedTitle: 'All Set', doneLabel: /^Open Playlist$/, mobile: true })]) {
    test(flow.name, async ({ page }) => {
      const errs = collectErrors(page);
      await page.goto('/mobile/index.html');
      await waitForBoot(page);
      await flow.run(page);
      errs.assertClean();
    });
  }
});
