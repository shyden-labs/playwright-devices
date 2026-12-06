import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { withoutYamlComments, yamlBlock } from './source-text.ts';

/**
 * Shyden's ruling (2026-12-06, shyden-labs/playwright-devices#56): Google Play's updates are checked
 * for and applied before testing starts. Play offers no command to update now, so the jobs Play Store
 * and Play services schedule on the CI emulator are recorded first, to find the ones that update.
 */
const script = readFileSync('research/devices/ci/run-android-emulator.zsh', 'utf8')
  .split('\n')
  .filter((line) => !line.trimStart().startsWith('#'))
  .join('\n');
const sim = withoutYamlComments(readFileSync('.github/workflows/devices-sim.yml', 'utf8'));
const job = yamlBlock(yamlBlock(sim, 'jobs'), 'android-emulator', '  ');
const JOBS = 'android-emulator-play-jobs.txt';

describe('run-android-emulator.zsh records the jobs Google Play schedules', () => {
  const record = script.indexOf(`adb -s $serial shell dumpsys jobscheduler >$evidence/${JOBS}\n`);
  const wait = script.indexOf('wait-for-play-updates.zsh $serial');

  it("records every scheduled job, Play Store's and Play services' among them, before waiting for Play's updates", () => {
    expect(record).toBeGreaterThanOrEqual(0);
    expect(record).toBeLessThan(wait);
  });

  it('uploads the record with the rest of the evidence', () => {
    expect(job).toContain(`            research/devices/evidence/${JOBS}\n`);
  });
});
