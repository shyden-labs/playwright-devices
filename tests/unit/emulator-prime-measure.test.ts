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

/**
 * shyden-labs/playwright-devices#241 AC3: the wait ends on a condition a fresh boot reaches. Play states each update
 * it will make ("UCtl: Package <name> ... available version changed from <old> to <code>", round 52338661410), and
 * installed Chrome's about 6 minutes after boot in round 52314748189; so the prime waits for every update Play
 * announced, which also brings Chrome current, as shyden-labs/playwright-devices#56's ruling asks.
 */
describe('prime-android-emulator.zsh waits for every update Play announced', () => {
  const finsky = script.indexOf('adb -s $serial logcat -s Finsky >$play_log &');
  const announcedWait = script.indexOf('while behind=$(behind_announced $ANNOUNCED_WAITED_ON); [[ -n $behind ]]; do');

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
 * shyden-labs/playwright-devices#241 AC3: which announced updates Play installs in 25 minutes varies by round. Gboard
 * never came in rounds 52343772156, 52353855882 and 52360619762; with Gboard left out, round 52367722212 failed on
 * YouTube instead (1545868784 < 1561325216 on both emulators), which those three rounds had installed. Chrome, WebView,
 * Play Store and Play services reached their announced versions in all four rounds, on both emulators, and they are
 * what a route runs. So the wait is for those four alone; every other update still behind is named in the log.
 */
describe('prime-android-emulator.zsh waits for the announced updates of the apps a route runs', () => {
  const announced = script.indexOf('while behind=$(behind_announced $ANNOUNCED_WAITED_ON); [[ -n $behind ]]; do');

  it('names Chrome, WebView, Play Store and Play services as the packages it waits on', () => {
    expect(script).toContain(
      'ANNOUNCED_WAITED_ON=(com.android.chrome com.google.android.webview com.android.vending com.google.android.gms)',
    );
    expect(announced).toBeGreaterThan(loop);
  });

  it('checks only the packages it is given, and every announced package when given none', () => {
    expect(script).toMatch(/behind_announced\(\) \{\s+local -a waited_on=\("\$@"\)/);
    expect(script).toContain('(( ${#waited_on} )) && (( ! ${waited_on[(Ie)$package]} )) && continue');
  });

  it('names every other announced update still behind, once the four are in', () => {
    const named = script.indexOf('print "not waited on, still behind: ${$(behind_announced)//$\'\\n\'/; }" >>$log');
    expect(named).toBeGreaterThan(announced);
    expect(named).toBeLessThan(script.indexOf('wait-for-play-updates.zsh $serial'));
  });

  it('no longer reads, disables, stops or restores the keyboard', () => {
    expect(script).not.toContain('default_input_method');
    expect(script).not.toContain('ime disable');
    expect(script).not.toContain('am force-stop');
    expect(script).not.toContain('restore_keyboard');
  });
});
