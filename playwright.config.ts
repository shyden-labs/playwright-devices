import { defineConfig } from '@playwright/test';
import { desktopProjects } from './src/desktop/browsers.ts';

// The README's sample and the phones' journey, run by the browsers and browsers-webkit jobs on every desktop browser
// (shyden-labs/playwright-devices#17; shyden-labs/playwright-devices#68: one spec on phones and desktop alike): no retries, and the JSON report and assertion counts the
// one-suite checks read (shyden-labs/playwright-devices#16).
export default defineConfig({
  testDir: '.',
  testMatch: ['e2e/desktop/**/*.spec.ts', 'research/devices/journey.spec.ts'],
  forbidOnly: true,
  retries: 0,
  // The whole suite stops itself inside browsers.yml's 17-minute step limit, so its reports are kept
  // (repo-template v0.6.0, shyden-labs/repo-template#500).
  globalTimeout: 15 * 60 * 1000,
  reporter: [
    ['list'],
    ['./src/one-suite/started-lines.ts'],
    ['json', { outputFile: 'test-results/desktop-report.json' }],
    ['./src/one-suite/assertion-counter.ts', { outputFile: 'test-results/desktop-assertions.json', unnamedTarget: 'desktop' }],
  ],
  projects: desktopProjects(),
});
