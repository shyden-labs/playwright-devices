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
    expect(run).toContain('wda_pid=$! wda_log=$logs/wda-$stamp-$$.log');
    expect(install).toBeGreaterThan(-1);
    expect(launch).toBeGreaterThan(install);
    expect(run).not.toContain('xcodebuild test-without-building');
  });

  // xcodebuild hands a test app Xcode's own XCTest; launched by simctl without it, dyld found no
  // XCTest.framework and the app never started (round 50506447537). The same two paths as Xcode's .xctestrun file.
  it("is handed Xcode's own test frameworks and libraries", () => {
    expect(run).toContain('local platform=$(xcode-select -p)/Platforms/iPhoneSimulator.platform/Developer');
    expect(run).toMatch(
      /SIMCTL_CHILD_DYLD_FRAMEWORK_PATH=\$platform\/Library\/Frameworks SIMCTL_CHILD_DYLD_LIBRARY_PATH=\$platform\/usr\/lib \\\n\s+xcrun simctl launch /,
    );
  });

  // Four launches that died at once were each waited for 300 s (round 50506447537).
  it('fails the run at once, with its log, when it stops before it answers', () => {
    expect(run).toContain(`wait_for http://127.0.0.1:8100/status '"ready"' 300 WebDriverAgent $wda_pid $wda_log`);
    expect(run).toMatch(
      /if \[\[ -n \$pid \]\] && ! kill -0 \$pid 2>\/dev\/null; then\n\s+head -20 \$log >&2\n\s+die "\$what stopped before it answered/,
    );
  });

  it('is stopped when the run ends', () => {
    expect(run).toMatch(/cleanup\(\) \{[^}]*xcrun simctl terminate \$sim \$runner_id/);
  });
});
