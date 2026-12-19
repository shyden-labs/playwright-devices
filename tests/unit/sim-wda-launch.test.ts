import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * On the iPhone 18 Pro's CI runner xcodebuild listed no simulator at all, though simctl had booted one: it looked for
 * 14 minutes, then failed (round 50501941368, shyden-labs/playwright-devices#38). So the simulator's WebDriverAgent is
 * built for any simulator and launched by simctl, and xcodebuild never has to find one.
 */
const setup = readFileSync('research/devices/ci/setup-ios-sim.zsh', 'utf8');
const run = readFileSync('research/devices/run-journey.zsh', 'utf8');

describe("the simulator's WebDriverAgent", () => {
  it('is built for any simulator, naming none', () => {
    expect(setup).toContain("-destination 'generic/platform=iOS Simulator'");
    expect(setup).not.toMatch(/-destination id=/);
  });

  it('is installed and launched by simctl, its output in the log of that launch', () => {
    const install = run.indexOf('xcrun simctl install $udid $app');
    const launch = run.indexOf(
      'xcrun simctl launch --console --terminate-running-process $udid $runner_id >$logs/wda-$stamp-$$.log 2>&1 &',
    );
    expect(install).toBeGreaterThan(-1);
    expect(launch).toBeGreaterThan(install);
    expect(run).not.toContain('xcodebuild test-without-building');
  });

  it('is stopped when the run ends', () => {
    expect(run).toMatch(/cleanup\(\) \{[^}]*xcrun simctl terminate \$sim \$runner_id/);
  });
});
