/**
 * A phone test's `context` and `browser` refuse by name instead of steering a desktop browser
 * (shyden-labs/playwright-devices#132, shyden-labs/playwright-devices#207), proven by the real Playwright
 * runner and Google Chrome on tests/fixtures/phone-context-run.
 */
import { spawnSync } from 'node:child_process';
import { expect, it } from 'vitest';

function runProject(project: string): { output: string; status: number | null } {
  const run = spawnSync(
    process.execPath,
    ['node_modules/@playwright/test/cli.js', 'test', '--config', 'tests/fixtures/phone-context-run/playwright.config.ts'].concat([
      '--project',
      project,
    ]),
    { encoding: 'utf8', env: { ...process.env, CI: '1' } },
  );
  return { output: `${run.stdout}${run.stderr}`, status: run.status };
}

it('fails each phone test that uses the context or the browser, naming the method', () => {
  const { output, status } = runProject('iphone');
  expect(output).toContain('not routed to the phone yet: context.addCookies');
  expect(output).toContain('not routed to the phone yet: browser.newPage');
  expect(output).toContain('not routed to the phone yet: context.newPage');
  expect(output).toContain('3 failed');
  expect(status).toBe(1);
}, 60_000);

it("leaves a desktop project Playwright's own context and browser", () => {
  const { output, status } = runProject('chrome');
  expect(output).toContain('3 passed');
  expect(status).toBe(0);
}, 60_000);
