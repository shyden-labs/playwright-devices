// MEASURING ONLY (shyden-labs/playwright-devices#224), never merged.
import { defineConfig } from '@playwright/test';
import { desktopProjects } from '../../src/desktop/browsers.ts';

export default defineConfig({
  testDir: '.',
  testMatch: ['select-keys.probe.ts'],
  retries: 0,
  reporter: [['list']],
  projects: desktopProjects(),
});
