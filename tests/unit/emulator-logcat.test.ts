import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { withoutYamlComments, yamlBlock } from './source-text.ts';

/**
 * The emulator job keeps Android's log for the whole run (shyden-labs/playwright-devices#56). Round
 * 47541555359 lost the pixel_tablet's page during the android-cdp colour-tap probe while Play Store and
 * Play services updated themselves; shyden-labs/playwright-devices#45 proved the same cause only from
 * logcat (Chrome's `am_proc_died` seconds after `installPackageLI`). Each round now keeps it.
 */
const script = readFileSync('research/devices/ci/run-android-emulator.zsh', 'utf8')
  .split('\n')
  .filter((line) => !line.trimStart().startsWith('#'))
  .join('\n');
const sim = withoutYamlComments(readFileSync('.github/workflows/devices-sim.yml', 'utf8'));
const job = yamlBlock(yamlBlock(sim, 'jobs'), 'android-emulator', '  ');
const LOG = 'android-emulator-logcat.txt';

describe('run-android-emulator.zsh keeps the emulator log for every route', () => {
  const clear = script.indexOf('adb -s $serial logcat -c\n');
  const start = script.indexOf(`adb -s $serial logcat -v UTC -v year -b main,system,events >$evidence/${LOG} &\n`);
  const firstRoute = script.indexOf('run-journey.zsh');
  const stop = script.indexOf('kill $logcat');
  const exit = script.lastIndexOf('exit $result');

  it('clears the old log, then records main, system and events with UTC times from before the first route', () => {
    expect(clear).toBeGreaterThanOrEqual(0);
    expect(start).toBeGreaterThan(clear);
    expect(start).toBeLessThan(firstRoute);
    expect(script).toContain('logcat=$!\n');
  });

  it('stops the recording after every route and before the job ends', () => {
    expect(stop).toBeGreaterThan(script.lastIndexOf('run-journey.zsh'));
    expect(stop).toBeLessThan(exit);
  });

  it('uploads the log with the rest of the evidence', () => {
    expect(job).toContain(`            research/devices/evidence/${LOG}\n`);
  });
});
