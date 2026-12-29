/**
 * With its output piped, as on CI, a Playwright run prints a line as each test and each of its steps
 * starts (shyden-labs/playwright-devices#247 AC1), proven by the real runner on
 * tests/fixtures/started-lines-run.
 */
import { spawnSync } from 'node:child_process';
import { expect, it } from 'vitest';

it('prints a started line before each test and each of its steps, in the order they run', () => {
  const run = spawnSync(
    process.execPath,
    ['node_modules/@playwright/test/cli.js', 'test', '--config', 'tests/fixtures/started-lines-run/playwright.config.ts'],
    { encoding: 'utf8', env: { ...process.env, CI: '1' }, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  const report = `status ${String(run.status)}, signal ${String(run.signal)}, error ${String(run.error)}\n--- stdout ---\n${run.stdout}\n--- stderr ---\n${run.stderr}`;
  expect(run.status, report).toBe(0);
  const started = run.stdout.split('\n').filter((line) => line.startsWith('started'));
  expect(started, report).toEqual([
    'started: started.spec.ts › a test with steps',
    'started step: started.spec.ts › a test with steps › the first step',
    'started step: started.spec.ts › a test with steps › the first step › a step inside it',
    'started step: started.spec.ts › a test with steps › the second step',
    'started: started.spec.ts › a test without steps',
  ]);
  expect(run.stdout, report).toContain('2 passed');
}, 60_000);
