import { defineConfig } from '@playwright/test';

// A run whose output is piped, as on CI, for shyden-labs/playwright-devices#247: the list reporter
// beside the started lines, as the project's own configs have them.
export default defineConfig({
  testDir: '.',
  testMatch: 'started.spec.ts',
  workers: 1,
  retries: 0,
  reporter: [['list'], ['../../../src/one-suite/started-lines.ts']],
});
