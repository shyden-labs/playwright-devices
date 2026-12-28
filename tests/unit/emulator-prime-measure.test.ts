import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

/**
 * shyden-labs/playwright-devices#241 AC2: on a fresh emulator, Play Store and Play services did not update in
 * 1500 s (round 52314748189), and the log held only their install times. To see what Play does on a fresh boot,
 * the prime script records each package's version at the start and the end, the moment each update lands, and
 * Play's own log, whether the wait passes or fails.
 */
const script = readFileSync('research/devices/ci/prime-android-emulator.zsh', 'utf8')
  .split('\n')
  .filter((line) => !line.trimStart().startsWith('#'))
  .join('\n');
const loop = script.indexOf('while waiting=$(not_updated)');

describe('prime-android-emulator.zsh measures what Play does on the boot it primes', () => {
  it("records each package's versionName and versionCode before the wait starts", () => {
    const start = script.indexOf('at start: $(times_of $package) $(version_of $package)');
    expect(start).toBeGreaterThanOrEqual(0);
    expect(start).toBeLessThan(loop);
    expect(script).toMatch(/version_of\(\) \{\s+adb -s \$serial shell dumpsys package \$1 \|\s+awk '[^']*versionName=[^']*versionCode=/);
  });

  it('records the moment each package updates, with the seconds since the wait began', () => {
    const body = script.slice(loop, script.indexOf('done', loop));
    expect(body).toContain('print "$package changed: $now $(version_of $package) (+$(( SECONDS - start )) s)" >>$log');
  });

  it("saves Play Store's and Play services' log when the script ends, pass or fail", () => {
    const trap = script.indexOf('trap save_play_log EXIT');
    expect(trap).toBeGreaterThanOrEqual(0);
    expect(trap).toBeLessThan(loop);
    expect(script).toContain(
      'adb -s $serial logcat -d -s Finsky Finsky-background GmsCore PackageInstaller >$evidence/android-emulator-prime-logcat.txt',
    );
  });
});
