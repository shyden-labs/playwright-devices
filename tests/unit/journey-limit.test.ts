/**
 * The journey's test limit is sized from its measured length (shyden-labs/playwright-devices#289).
 * The slowest passing iPhone Duo simulator journey took 4.9 minutes (round 52935411891) and two of six
 * rounds failed on the old 5-minute limit. A limit of twice the slowest measured pass leaves the
 * load-dependent steps (the photo picker varied 22 to 50 s) room without hiding a hang.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import devicesConfig from '../../playwright.devices.config.ts';

const SLOWEST_MEASURED_PASS_MS = 4.9 * 60_000;

describe('the journey test limit (shyden-labs/playwright-devices#289 AC2)', () => {
  it('is at least twice the slowest measured passing simulator journey', () => {
    expect(devicesConfig.timeout).toBeGreaterThanOrEqual(2 * SLOWEST_MEASURED_PASS_MS);
  });

  it("stays inside the simulator journey step's own limit, so a hang is still named by Playwright", () => {
    const workflow = readFileSync('.github/workflows/devices-sim.yml', 'utf8');
    const journeyStep = workflow
      .split(/\n(?=\s+- (?:if|run|uses|name|id|env):)/)
      .find((step) => step.includes('run-journey.zsh ios-sim "$UDID" 2>&1 | tee'));
    const stepMinutes = Number(/timeout-minutes: (\d+)/.exec(journeyStep ?? '')?.[1]);
    expect(stepMinutes).toBeGreaterThan(0);
    expect(devicesConfig.timeout).toBeLessThan(stepMinutes * 60_000);
  });
});
