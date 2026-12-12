import { test } from '@playwright/test';
import { collectErrors, waitForBoot } from './helpers';
import { desktopFlows } from './flows/desktop';
import { onboardingFlows } from './flows/onboarding';
import { profileFlows, settingsEntryFlow } from './flows/profiles';

test.describe('Relay TV desktop design — web bundle (Chromium)', () => {
  for (const flow of [...desktopFlows, ...profileFlows, settingsEntryFlow('desktop'), ...onboardingFlows({ sheet: 'Sheet', importedTitle: 'Playlist Added', doneLabel: /^Done$/, mobile: false })]) {
    test(flow.name, async ({ page }) => {
      const errs = collectErrors(page);
      await page.goto('/desktop/index.html');
      await waitForBoot(page);
      await flow.run(page);
      errs.assertClean();
    });
  }
});
