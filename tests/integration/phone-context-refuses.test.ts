/**
 * A phone test's `context` refuses by name instead of steering a desktop browser (shyden-labs/playwright-devices#132),
 * proven by the real Playwright runner and Google Chrome on tests/fixtures/phone-context-run.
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

it('fails a phone test that sets a cookie on its context, naming the method', () => {
  const { output, status } = runProject('iphone');
  expect(output).toContain('not routed to the phone yet: context.addCookies');
  expect(status).toBe(1);
}, 60_000);

it("leaves a desktop project Playwright's own context", () => {
  const { output, status } = runProject('chrome');
  expect(output).toContain('1 passed');
  expect(status).toBe(0);
}, 60_000);
