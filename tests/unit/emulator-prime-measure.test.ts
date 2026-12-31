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

  /**
   * shyden-labs/playwright-devices#241, issuecomment-8214013321: on the tablet's stall Play started job 1-1337 and
   * nothing installed, with no reason logged, and the saved logcat held only Play's tags. So the end of the script
   * also keeps the download and installer lines, WebView's package state and every scheduled job.
   */
  it("saves the download manager's lines, WebView's package state and every scheduled job when the script ends", () => {
    const body = /save_play_log\(\) \{([^}]*)\}/.exec(script)?.[1] ?? '';
    expect(body).toContain('adb -s $serial logcat -d -s DownloadManager PackageInstaller >$evidence/android-emulator-prime-downloads.txt');
    expect(body).toContain('adb -s $serial shell dumpsys package com.google.android.webview >$evidence/android-emulator-prime-webview.txt');
    expect(body).toContain('adb -s $serial shell dumpsys jobscheduler >$evidence/android-emulator-prime-jobs.txt');
  });

  /**
   * Round 52430138301: Play's log names no WebView install, in a round where WebView never came and in round
   * 52343772156, where it did. Android logs each install under its own tags, so the prime keeps those from the start.
   */
  it("records Android's own install log from the start, and stops it when the script ends", () => {
    const capture = script.indexOf(
      'adb -s $serial logcat -s PackageManager PackageInstaller >$evidence/android-emulator-prime-installs.txt &',
    );
    expect(capture).toBeGreaterThanOrEqual(0);
    expect(capture).toBeLessThan(loop);
    expect(script.slice(capture)).toMatch(/^[^\n]*\n\s*installs_log_pid=\$!/);
    expect(script).toMatch(/save_play_log\(\) \{[^}]*kill \$installs_log_pid 2>\/dev\/null/);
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
    // Play Store alone is stopped and started again, to retry its failed self-update (round 52608066991).
    expect(script).not.toMatch(/am force-stop (?!com\.android\.vending$)/m);
    expect(script).not.toContain('restore_keyboard');
  });
});

/**
 * shyden-labs/playwright-devices#241 AC3: in round 52376685885 (pixel_tablet) Play Store updated itself at +116 s, and
 * the new Play process rescheduled its work, several jobs only for an idle device (IDLE_REQUIRED), which an emulator in
 * CI never becomes; WebView's announced update (694313738 < 815410708) never installed in the 25 minutes left. Before
 * the wait on the announced updates, the prime runs each of Play Store's scheduled jobs once with Android's own command
 * for running a job now (`cmd jobscheduler run -f`, developer.android.com, "Test a job"), and keeps the job list.
 */
describe("prime-android-emulator.zsh runs Play Store's scheduled jobs before it waits on the announced updates", () => {
  const announced = script.indexOf('while behind=$(behind_announced $ANNOUNCED_WAITED_ON); [[ -n $behind ]]; do');
  const runs = script.indexOf('run_play_jobs\n');

  it("saves Play Store's scheduled jobs, as JobScheduler lists them, to the evidence", () => {
    expect(script).toContain(
      'adb -s $serial shell dumpsys jobscheduler com.android.vending >$evidence/android-emulator-prime-play-jobs.txt',
    );
  });

  it('runs each listed job once, with its id and what the command answered in the log', () => {
    expect(script).toContain(
      "for id in $(sed -n -E 's/.*JOB #u[0-9a-z]+\\/([0-9]+): .*/\\1/p' $evidence/android-emulator-prime-play-jobs.txt | sort -un); do",
    );
    expect(script).toContain(
      'print "ran Play Store job $id: $(adb -s $serial shell cmd jobscheduler run -f com.android.vending $id)" >>$log',
    );
  });

  it('does so after Play Store and Play services have updated, and before the wait on the announced updates', () => {
    expect(runs).toBeGreaterThan(loop);
    expect(runs).toBeLessThan(announced);
  });

  // Round 52383540334: the one run at 21:03:30 came after Play scheduled its 24-app update and ran the idle-only inner
  // jobs (24-77777777, 44-1027) on both emulators, yet pixel_9's WebView never installed in the 1500 s left
  // (shyden-labs/playwright-devices#241). So the jobs run again every 5 minutes while an announced update is behind;
  // each run saves the job list afresh, so the evidence holds the list as it stood at the last run.
  it('runs them again every 5 minutes while an announced update is still behind', () => {
    const body = script.slice(announced, script.indexOf('\ndone\n', announced));
    expect(script).toContain('PLAY_JOBS_EVERY_S=300');
    expect(script).toContain('jobs_run=$SECONDS\nwhile behind=');
    expect(body).toContain('if (( SECONDS - jobs_run >= PLAY_JOBS_EVERY_S )); then\n    run_play_jobs\n    jobs_run=$SECONDS\n  fi');
  });
});

/**
 * shyden-labs/playwright-devices#241 AC3 (issuecomment-8189011004, Shyden's ruling "Free fresh prime"): in round
 * 52430138301 the restarted Play Store never ran its update batch again and set its auto-update job `1-1337` 4.0 h out
 * ("SCH: Scheduling phonesky job Id: 1-1337 ... L: 14399997"), and forced job runs did not get past Play's own due
 * check. Two free routes are unmeasured: (1) move the emulator's clock past the deferral, then run the jobs; (2) open
 * Play's page for the app behind and press Update. The prime measures both, once, only in that failing case, and keeps
 * what each did.
 */
describe('prime-android-emulator.zsh probes the two free routes when Play defers its update job', () => {
  const announced = script.indexOf('while behind=$(behind_announced $ANNOUNCED_WAITED_ON); [[ -n $behind ]]; do');
  const body = script.slice(announced, script.indexOf('\ndone\n', announced));
  const probe = script.slice(script.indexOf('probe_deferral() {'), script.indexOf('\n}\n', script.indexOf('probe_deferral() {')));

  it("reads the delay of Play's latest scheduling of job 1-1337 from Play Store's log", () => {
    // The first constraint's L is the delay: an early scheduling lists a second constraint, "{ L: 0, ... }".
    expect(script).toContain(
      "sed -n -E 's/.*SCH: Scheduling phonesky job Id: 1-1337, CT: [0-9]+, Constraints: \\[\\{ L: ([0-9]+),.*/\\1/p' $play_log | tail -1",
    );
  });

  it("calls Play's install queue idle when its latest IQ::HLD line is in no active state", () => {
    expect(script).toMatch(
      /install_queue_idle\(\) \{\s+! grep 'IQ::HLD' \$play_log \| tail -1 \| grep -qE 'DOWNLOAD_PENDING\|DOWNLOADING\|INSTALLING'/,
    );
  });

  // Every kept round, passing ones too, has 1-1337 hours out within 30 s of boot (round 52449369948: 41444142 ms at
  // +3 s, WebView in at 3 min 16 s), so the delay alone does not single out the failing case: the probe also waits
  // until what is behind has not changed for 480 s.
  it('probes once, inside the wait, only while Chrome or WebView is behind, the queue is idle and the job is an hour or more out', () => {
    expect(script).toContain('PROBE_DEFERRAL_MS=3600000');
    expect(script.indexOf('probed=false')).toBeLessThan(announced);
    expect(body).toContain(
      'if [[ $probed == false && $behind == *(com.android.chrome|com.google.android.webview)* ]] && install_queue_idle &&\n' +
        '    (( SECONDS - behind_changed >= PROBE_STALL_S )) &&\n' +
        '    (( ${$(auto_update_delay_ms):-0} >= PROBE_DEFERRAL_MS )); then\n    probe_deferral\n    probed=true\n  fi',
    );
  });

  it('only once what is behind has stood still for 480 s, timed from its last change', () => {
    expect(script).toContain('PROBE_STALL_S=480');
    expect(script).toContain('last_behind=\nbehind_changed=$SECONDS\njobs_run=$SECONDS\nwhile behind=');
    expect(body).toContain('if [[ $behind != $last_behind ]]; then\n    last_behind=$behind\n    behind_changed=$SECONDS\n  fi');
  });

  it('keeps what it measured in its own evidence file, starting with the case it saw', () => {
    expect(probe).toContain('local out=$evidence/android-emulator-prime-probe.txt');
    expect(probe).toContain(
      'print "deferral: ${behind//$\'\\n\'/; }; job 1-1337 delay $(auto_update_delay_ms) ms (+$(( SECONDS - start )) s)" >$out',
    );
  });

  it("route 1: sets the emulator's clock past the deferral, keeping the command's answer and exit code, then runs Play's jobs", () => {
    expect(probe).toContain(
      'answer=$(adb -s $serial shell cmd alarm set-time $(( $(adb -s $serial shell date +%s) * 1000 + $(auto_update_delay_ms) + 60000 )) 2>&1)',
    );
    expect(probe).toContain('print "route 1 set-time: exit $? ${answer}; clock now $(adb -s $serial shell date)" >>$out');
    expect(probe.indexOf('run_play_jobs')).toBeGreaterThan(probe.indexOf('set-time'));
  });

  it('route 1: counts the "Job 1-1337 starting" lines Play logs after the probe began, and each package version after', () => {
    expect(probe).toContain('lines=$(wc -l <$play_log)');
    expect(probe).toContain(
      'print "route 1 after ${PROBE_WAIT_S} s: $(tail -n +$(( lines + 1 )) $play_log | grep -c \'Job 1-1337 starting\') x Job 1-1337 starting; $(probe_versions)" >>$out',
    );
  });

  // Round 52545469453 (pixel_9): route 1's forced run of 1-1337 started Play's hygiene pass and finished in 846 ms
  // having done nothing, "SCH: Skip running other jobs while hygiene is running"; hygiene ended 2 s later
  // ("Hygiene job finished uninstalling splits"). So the jobs run again once hygiene has finished, the clock still past.
  it('route 3: waits up to 60 s for hygiene to finish after route 1, saying how long, then runs the jobs again', () => {
    expect(script).toContain('PROBE_HYGIENE_S=60');
    const route3 = probe.slice(probe.indexOf('local waited=0'), probe.indexOf('for package in'));
    expect(route3).toContain(
      "until tail -n +$(( lines + 1 )) $play_log | grep -q 'Hygiene job finished' || (( waited >= PROBE_HYGIENE_S )); do\n    sleep 5\n    (( waited += 5 ))\n  done",
    );
    expect(route3).toContain(
      'print "route 3 hygiene: $(tail -n +$(( lines + 1 )) $play_log | grep -c \'Hygiene job finished\') x finished since route 1 (${waited} s waited)" >>$out',
    );
    expect(route3.indexOf('run_play_jobs')).toBeGreaterThan(route3.indexOf('route 3 hygiene'));
    expect(probe.indexOf('local waited=0')).toBeGreaterThan(probe.indexOf('route 1 after'));
  });

  it('route 3: counts the job starts and hygiene skips since its own jobs ran, and each package version after', () => {
    const route3 = probe.slice(probe.indexOf('local waited=0'), probe.indexOf('for package in'));
    expect(route3.indexOf('lines=$(wc -l <$play_log)')).toBeLessThan(route3.indexOf('run_play_jobs'));
    expect(route3).toContain(
      "print \"route 3 after ${PROBE_WAIT_S} s: $(tail -n +$(( lines + 1 )) $play_log | grep -c 'Job 1-1337 starting') x Job 1-1337 starting, $(tail -n +$(( lines + 1 )) $play_log | grep -c 'Skip running other jobs while hygiene') x skipped for hygiene; $(probe_versions)\" >>$out",
    );
  });

  it("route 2: opens Play's page of each of Chrome and WebView still behind, and keeps the screen Play showed", () => {
    expect(probe).toContain('adb -s $serial shell am start -a android.intent.action.VIEW -d "market://details?id=$package"');
    expect(probe).toContain('adb -s $serial shell uiautomator dump /sdcard/prime-probe.xml');
    expect(probe).toContain('adb -s $serial pull /sdcard/prime-probe.xml $evidence/android-emulator-prime-probe-$package.xml');
  });

  it('route 2: presses Update with a real tap at its centre when Play offers it, and says when it does not', () => {
    expect(probe).toContain('adb -s $serial shell input tap $x $y');
    expect(probe).toContain('print "route 2 $package: no Update offered" >>$out');
    expect(probe).toContain('print "route 2 $package after ${PROBE_WAIT_S} s: $(probe_versions)" >>$out');
  });

  it('removes what it put on the emulator and leaves Play for the home screen', () => {
    expect(probe).toContain('adb -s $serial shell rm -f /sdcard/prime-probe.xml');
    expect(probe).toContain('adb -s $serial shell input keyevent KEYCODE_HOME');
  });

  it('says in the log when the deferral did not show, so a round without it is told apart', () => {
    const after = script.slice(script.indexOf('\ndone\n', announced));
    expect(after).toContain('[[ $probed == true ]] || print "probe: the deferral did not show" >>$log');
  });
});

/**
 * shyden-labs/playwright-devices#241 AC3, round 52608066991 (pixel_9, fresh prime): Play Store's self-update download
 * failed ("SU: Self-update failed because of error code: 8 with HTTP: 0", 20:37:28), Play set its next try about 5 h
 * out, and the prime waited its whole 1500 s for an update that never came. A failed download is tried again within its
 * own step, a pause apart, each failure named, failing at a stated limit (the download exception, 2026-12-13).
 */
describe('prime-android-emulator.zsh tries a failed Play Store self-update again, then fails naming it', () => {
  const body = script.slice(loop, script.indexOf('\ndone', loop));

  it('states its limit and its pause', () => {
    expect(script).toMatch(/^SELF_UPDATE_TRIES=3$/m);
    expect(script).toMatch(/^SELF_UPDATE_PAUSE_S=30$/m);
  });

  it("counts failures from Play's whole buffer, since the live log stops when adb drops the device", () => {
    expect(script).toMatch(
      /self_update_failures\(\) \{\s+adb -s \$serial logcat -d -s Finsky 2>\/dev\/null \| grep -c 'SU: Self-update failed'/,
    );
  });

  it('names each new failure with its try, the seconds since the wait began and Play’s own line, before the pause', () => {
    const named = body.indexOf(
      'print "Play Store\'s self-update download failed (try $handled of $SELF_UPDATE_TRIES): $(last_self_update_failure); trying again in $SELF_UPDATE_PAUSE_S s (+$(( SECONDS - start )) s)" >>$log',
    );
    expect(named).toBeGreaterThanOrEqual(0);
    expect(body.indexOf('sleep $SELF_UPDATE_PAUSE_S')).toBeGreaterThan(named);
    expect(body.indexOf('restart_play_store')).toBeGreaterThan(body.indexOf('sleep $SELF_UPDATE_PAUSE_S'));
  });

  it('fails at the limit naming how many times and Play’s own line, without waiting out the ceiling', () => {
    const limit = body.indexOf('if (( handled >= SELF_UPDATE_TRIES )); then');
    expect(limit).toBeGreaterThanOrEqual(0);
    expect(body.slice(limit)).toMatch(
      /^[^\n]*\n\s*print "Play Store's self-update download failed \$handled times: \$\(last_self_update_failure\)" \| tee -a \$log >&2\n\s*exit 1/,
    );
    expect(limit).toBeLessThan(body.indexOf('if (( SECONDS - start >= CEILING_S )); then'));
  });

  it('has Play Store start again, which is when it checked for its self-update on this boot', () => {
    expect(script).toMatch(
      /restart_play_store\(\) \{\s+adb -s \$serial shell am force-stop com\.android\.vending\s+adb -s \$serial shell monkey -p com\.android\.vending -c android\.intent\.category\.LAUNCHER 1 >\/dev\/null/,
    );
  });
});
