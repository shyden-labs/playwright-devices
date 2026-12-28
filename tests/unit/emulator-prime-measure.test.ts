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
    const trap = script.indexOf("trap 'restore_keyboard; save_play_log' EXIT");
    expect(trap).toBeGreaterThanOrEqual(0);
    expect(trap).toBeLessThan(loop);
    expect(script).toContain(
      'adb -s $serial logcat -d -s Finsky Finsky-background GmsCore PackageInstaller >$evidence/android-emulator-prime-logcat.txt',
    );
  });
});

/**
 * shyden-labs/playwright-devices#241 AC3: the wait ends on a condition a fresh boot reaches. Play states each update
 * it will make ("UCtl: Package <name> ... available version changed from <old> to <code>", round 52338661410), and
 * installed Chrome's about 6 minutes after boot in round 52314748189; so the prime waits for every update Play
 * announced, which also brings Chrome current, as shyden-labs/playwright-devices#56's ruling asks.
 */
describe('prime-android-emulator.zsh waits for every update Play announced', () => {
  const finsky = script.indexOf('adb -s $serial logcat -s Finsky >$play_log &');
  const announcedWait = script.indexOf('while behind=$(behind_announced); [[ -n $behind ]]; do');

  it("records Play Store's log to a file from the start, since the phone's own buffer rolls over", () => {
    expect(finsky).toBeGreaterThanOrEqual(0);
    expect(finsky).toBeLessThan(loop);
    expect(script).toMatch(/save_play_log\(\) \{[^}]*kill \$play_log_pid/);
  });

  it("reads each announced update's package and versionCode from Play Store's log, the latest per package", () => {
    expect(script).toContain('UCtl: Package ([a-z0-9_.]+) .*available version changed from [0-9]+ to ([0-9]+)');
  });

  it('waits, after Play Store and Play services, until each announced package is installed at that version or later', () => {
    expect(announcedWait).toBeGreaterThan(loop);
    expect(announcedWait).toBeLessThan(script.indexOf('wait-for-play-updates.zsh $serial $evidence/android-emulator-prime-quiet.txt'));
    expect(script).toMatch(/behind_announced\(\) \{[\s\S]*?version_code_of \$package[\s\S]*?-lt \$code/);
  });

  it('fails at the ceiling naming each package with its installed and announced versionCode', () => {
    const body = script.slice(announcedWait, script.indexOf('done', announcedWait));
    expect(body).toContain('if (( SECONDS - start >= CEILING_S )); then');
    expect(body).toContain("print \"Play's announced updates not installed after ${CEILING_S} s: ${behind//$'\\n'/; }\" | tee -a $log >&2");
  });
});

/**
 * shyden-labs/playwright-devices#241 AC3, round 52343772156: 23 of 24 announced updates installed on each emulator,
 * but Gboard, the input method in use the whole boot, never did. Google Play's default constraint is that an app is
 * not updated while in the foreground (https://developers.google.com/android/management/control-app-updates), so
 * the prime lets go of the keyboard while Play installs its announced updates and puts it back before the copy is
 * saved, pass or fail.
 */
describe('prime-android-emulator.zsh lets go of the keyboard while Play installs its announced updates', () => {
  const announced = script.indexOf('while behind=$(behind_announced)');

  it('records the input method in use and every input method before the wait for announced updates', () => {
    const record = script.indexOf("print \"input method: $keyboard; all: $(adb -s $serial shell ime list -a -s | tr '\\n' ' ')\" >>$log");
    expect(record).toBeGreaterThanOrEqual(0);
    expect(record).toBeLessThan(announced);
    expect(script).toContain('keyboard=$(adb -s $serial shell settings get secure default_input_method)');
  });

  it('disables the input method in use before the wait for announced updates', () => {
    const release = script.indexOf('adb -s $serial shell ime disable $keyboard');
    expect(release).toBeGreaterThanOrEqual(0);
    expect(release).toBeLessThan(announced);
  });

  // Round 52353855882 (93c1074): with the keyboard disabled, Gboard still never installed on either emulator, and
  // Play's install queue never took it. A disabled input method's process can keep running, so the prime also stops
  // it, and records whether it runs before and after, so the next round shows whether that was the hold.
  it('stops the keyboard package after disabling it, recording its process before and after, before the wait', () => {
    const disable = script.indexOf('adb -s $serial shell ime disable $keyboard');
    const before = script.indexOf('print "keyboard process before stop: $(adb -s $serial shell pidof ${keyboard%%/*})" >>$log');
    const stop = script.indexOf('adb -s $serial shell am force-stop ${keyboard%%/*}');
    const after = script.indexOf('print "keyboard process after stop: $(adb -s $serial shell pidof ${keyboard%%/*})" >>$log');
    expect(before).toBeGreaterThan(disable);
    expect(stop).toBeGreaterThan(before);
    expect(after).toBeGreaterThan(stop);
    expect(after).toBeLessThan(announced);
  });

  it('enables and sets the same input method again when the script ends, pass or fail', () => {
    const restore = script.match(/restore_keyboard\(\) \{([^}]*)\}/);
    expect(restore?.[1]).toContain('adb -s $serial shell ime enable $keyboard');
    expect(restore?.[1]).toContain('adb -s $serial shell ime set $keyboard');
    expect(script).toContain("trap 'restore_keyboard; save_play_log' EXIT");
    expect(script.indexOf("trap 'restore_keyboard; save_play_log' EXIT")).toBeLessThan(
      script.indexOf('adb -s $serial shell ime disable $keyboard'),
    );
  });

  it('puts the keyboard back before Play is checked for quiet and the copy is judged', () => {
    const back = script.indexOf('restore_keyboard\n', announced);
    expect(back).toBeGreaterThan(announced);
    expect(back).toBeLessThan(script.indexOf('wait-for-play-updates.zsh $serial'));
  });
});
