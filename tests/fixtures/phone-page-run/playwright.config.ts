/**
 * A phone run with no desktop browser installed (shyden-labs/playwright-devices#157), started by
 * tests/integration/phone-page-launches-no-browser.test.ts with PLAYWRIGHT_BROWSERS_PATH set to an empty folder.
 */
import { defineConfig } from '@playwright/test';
import { phoneProjects } from '../../../src/devices/phones.ts';

export default defineConfig({
  testDir: '.',
  testMatch: 'phone-page.spec.ts',
  reporter: 'line',
  projects: phoneProjects(['iphone']),
});
