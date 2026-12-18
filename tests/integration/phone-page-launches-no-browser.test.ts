/**
 * A phone project's `page` launches no desktop browser (shyden-labs/playwright-devices#157): the real
 * Playwright runner runs tests/fixtures/phone-page-run on project `iphone` with an empty browsers folder,
 * so any browser launch fails with "Executable doesn't exist".
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it } from 'vitest';

const noBrowsers = mkdtempSync(join(tmpdir(), 'no-browsers-'));
afterAll(() => {
  rmSync(noBrowsers, { recursive: true, force: true });
});

it('runs a phone test with no desktop browser installed', () => {
  const run = spawnSync(
    process.execPath,
    ['node_modules/@playwright/test/cli.js', 'test', '--config', 'tests/fixtures/phone-page-run/playwright.config.ts'],
    { encoding: 'utf8', env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: noBrowsers, CI: '1' } },
  );
  const output = `${run.stdout}${run.stderr}`;
  expect(output).not.toContain("Executable doesn't exist");
  expect(output).toContain('1 passed');
  expect(run.status).toBe(0);
}, 60_000);
