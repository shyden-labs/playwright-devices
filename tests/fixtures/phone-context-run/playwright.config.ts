/**
 * One spec's `context` on a phone project and on a desktop project (shyden-labs/playwright-devices#132), started by
 * tests/integration/phone-context-refuses.test.ts. Google Chrome is the browser CI's runner already has.
 */
import { defineConfig } from '@playwright/test';
import { phoneProjects } from '../../../src/devices/phones.ts';

export default defineConfig({
  testDir: '.',
  testMatch: 'phone-context.spec.ts',
  reporter: 'line',
  use: { channel: 'chrome' },
  projects: [...phoneProjects(['iphone']), { name: 'chrome' }],
});
