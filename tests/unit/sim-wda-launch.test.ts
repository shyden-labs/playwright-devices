import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * On the iPhone 18 Pro's CI runner xcodebuild, asked to build for one simulator by its id, listed none at all, though
 * simctl had booted it: it looked for 14 minutes, then failed (round 50501941368, shyden-labs/playwright-devices#38).
 * So the simulator's WebDriverAgent is built for any simulator, and only its launch names one.
 */
const setup = readFileSync('research/devices/ci/setup-ios-sim.zsh', 'utf8');
const run = readFileSync('research/devices/run-journey.zsh', 'utf8');

describe("the simulator's WebDriverAgent", () => {
  it('is built for any simulator, naming none', () => {
    expect(setup).toContain("-destination 'generic/platform=iOS Simulator'");
    expect(setup).not.toMatch(/-destination id=/);
  });

  // Launched by simctl it got no UI-testing session: four of the five launches that ended in rounds 50513679630 and
  // 50513728420 said "Failed to background test runner within 30.0s", one of them 16 minutes after the boot.
  it('is launched by xcodebuild from the built test run file, its output in the log of that launch', () => {
    expect(run).toContain('local testrun=($derived/Build/Products/*.xctestrun(N))');
    expect(run).toContain('(( $#testrun == 1 )) || die "expected one .xctestrun under $derived/Build/Products, found $#testrun"');
    expect(run).toMatch(
      /xcodebuild test-without-building -xctestrun \$testrun\[1\] -destination id=\$udid \\\n\s+>\$logs\/wda-\$stamp-\$\$\.log 2>&1 &/,
    );
    expect(run).not.toContain('simctl launch');
  });

  // Four launches that died at once were each waited for 300 s (round 50506447537).
  it('fails the run at once, with its log, when it stops before it answers', () => {
    expect(run).toContain(`wait_for http://127.0.0.1:8100/status '"ready"' 300 WebDriverAgent $wda_pid $wda_log`);
    expect(run).toMatch(
      /if \[\[ -n \$pid \]\] && ! kill -0 \$pid 2>\/dev\/null; then\n\s+head -20 \$log >&2\n\s+die "\$what stopped before it answered/,
    );
  });

  it('is stopped when the run ends', () => {
    expect(run).toContain('pids+=$wda_pid');
    expect(run).toMatch(/cleanup\(\) \{\n\s+for pid in \$pids; do kill \$pid/);
  });
});
