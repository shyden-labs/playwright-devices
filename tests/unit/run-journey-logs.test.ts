import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

/**
 * shyden-labs/playwright-devices#55: round 43 (run 45571245564) lost the iPhone Duo's WebDriverAgent log
 * for the hang it failed on, because the next launch (the colour-tap probe) wrote to the same wda.log.
 * Each launch of WebDriverAgent and of the Safari debug proxy writes a log of its own, so a CI round
 * uploads every one.
 */
const script = readFileSync('research/devices/run-journey.zsh', 'utf8');
const redirects = (log: string) =>
  [...script.matchAll(/\s>(\S+)\s+2>&1/g)].map((match) => match[1] ?? '').filter((target) => target.split('/').at(-1)?.startsWith(log));

describe('run-journey.zsh logs', () => {
  it('writes each WebDriverAgent launch to a log named for that launch', () => {
    const targets = redirects('wda');
    expect(targets).toEqual(['$logs/wda-$stamp-$$.log']);
  });

  // The real iPhone's proxy is started by the packaged `start iphone` (shyden-labs/playwright-devices#54),
  // which names each launch's log itself (src/devices/cli/start.ts); the simulator's is started here.
  it('writes each Safari debug proxy launch on the simulator to a log named for that launch', () => {
    const targets = redirects('iwdp');
    expect(targets).toEqual(['$wda/logs-sim/iwdp-$stamp-$$.log']);
  });

  // shyden-labs/playwright-devices#38: on the iPhone 18 Pro (round 52654368548) Safari's tab gave no answer to the
  // inspector's first call within 15 s, and the proxy's log said only "Connected", then "Disconnected".
  it("starts the simulator's Safari debug proxy with its debug output, so its log shows each message", () => {
    const launches = script.split('\n').filter((line) => /^\s*ios_webkit_debug_proxy\s/.test(line));
    expect(launches).toHaveLength(1);
    expect(launches[0]).toMatch(/^\s*ios_webkit_debug_proxy -d /);
  });

  // The same round: a dialog and a stuck page fail alike, so the screen through the test's first minute tells them apart.
  it('keeps a simulator screenshot every 5 s through the first minute of the test, in the uploaded logs folder', () => {
    expect(script).toMatch(
      /for second in \{0\.\.60\.\.5\}; do\s+xcrun simctl io \$udid screenshot \$wda\/logs-sim\/screen-\$stamp-\$\$-\$\{second\}s\.png/,
    );
    expect(script).toMatch(/sleep 5\s+done >\$wda\/logs-sim\/screens-\$stamp-\$\$\.log 2>&1 &\s+pids\+=\$!/);
  });

  // Round 52688155148: the iPhone Duo kept no screenshot at all. The script runs under `set -e`, which the background
  // loop inherits, so its first failed screenshot ended it, and its error went to /dev/null.
  it('names a failed screenshot in its log and goes on to the next one', () => {
    expect(script).toMatch(
      /screen-\$stamp-\$\$-\$\{second\}s\.png \|\| print "run-journey: screenshot at \$\{second\} s failed, exit \$\?"/,
    );
  });
});
