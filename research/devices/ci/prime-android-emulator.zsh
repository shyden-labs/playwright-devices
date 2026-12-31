#!/bin/zsh
# Brings Google Play's updates into the saved emulator before any route runs (shyden-labs/playwright-devices#56;
# Shyden, 2026-12-26: "Saved updated emulator": kept saved with Play's updates already in, refreshed when they change).
# Play Store and Play services update themselves unprompted, and Chrome died when they did mid-route (rounds
# 50513679630 and 51823447624). Play services came 13 to 14 minutes after boot in two of five kept rounds, after
# wait-for-play-updates.zsh's 300 quiet seconds had passed, so a quiet wait alone cannot bring them in.
#
# Called by android-emulator-runner on a boot that keeps its snapshot (devices-sim.yml, step "prime"). Waits until
# Play Store and Play services have each updated at least once (lastUpdateTime later than firstInstallTime), then
# until Play is quiet. Writes refresh=true to $GITHUB_OUTPUT when any package changed during this boot, so the
# workflow saves a new copy of the emulator; refresh=false when the saved one was already up to date.
#
#   prime-android-emulator.zsh <serial>
set -uo pipefail

serial=${1:?usage: prime-android-emulator.zsh <serial>}
repo=${0:A:h:h:h:h}
evidence=$repo/research/devices/evidence
mkdir -p $evidence
log=$evidence/android-emulator-prime.txt
PACKAGES=(com.android.vending com.google.android.gms)
# The latest Play services update measured came 13 min 40 s after boot (round 50498992788).
CEILING_S=1500
POLL_S=15
# How often Play Store's jobs run again while an announced update is behind (shyden-labs/playwright-devices#241).
PLAY_JOBS_EVERY_S=300
# A failed Play Store self-update download is tried again this many times in all, this far apart, then the prime fails
# naming it (round 52608066991: "SU: Self-update failed because of error code: 8 with HTTP: 0", next try about 5 h out;
# the download exception to the no-retry rule, 2026-12-13; shyden-labs/playwright-devices#241).
SELF_UPDATE_TRIES=3
SELF_UPDATE_PAUSE_S=30

# "<firstInstallTime> | <lastUpdateTime>" of the package's installed entry, the first that dumpsys prints.
times_of() {
  adb -s $serial shell dumpsys package $1 |
    awk '/firstInstallTime=/ && f == "" { sub(/^ *firstInstallTime=/, ""); f = $0 }
         /lastUpdateTime=/ && l == "" { sub(/^ *lastUpdateTime=/, ""); l = $0 }
         END { print f " | " l }'
}

# "versionName=<name> versionCode=<code>" of the package's installed entry (shyden-labs/playwright-devices#241 AC2).
version_of() {
  adb -s $serial shell dumpsys package $1 |
    awk '/versionName=/ && n == "" { sub(/^ *versionName=/, ""); n = $0 }
         /versionCode=/ && c == "" { sub(/^ *versionCode=/, ""); sub(/ .*/, ""); c = $0 }
         END { print "versionName=" n " versionCode=" c }'
}

# Play Store's, Play services' and the installer's log, saved however the script ends, to see what Play did on
# this boot (shyden-labs/playwright-devices#241 AC2: on a fresh boot neither updated in 1500 s).
save_play_log() {
  kill $play_log_pid 2>/dev/null
  kill $installs_log_pid 2>/dev/null
  adb -s $serial logcat -d -s Finsky Finsky-background GmsCore PackageInstaller >$evidence/android-emulator-prime-logcat.txt
  # Why a started job installed nothing (issuecomment-8214013321): the downloads, WebView's state and every job.
  adb -s $serial logcat -d -s DownloadManager PackageInstaller >$evidence/android-emulator-prime-downloads.txt
  adb -s $serial shell dumpsys package com.google.android.webview >$evidence/android-emulator-prime-webview.txt
  adb -s $serial shell dumpsys jobscheduler >$evidence/android-emulator-prime-jobs.txt
}

# The installed versionCode of a package, the first entry dumpsys prints.
version_code_of() {
  adb -s $serial shell dumpsys package $1 | awk '/versionCode=/ { sub(/^ *versionCode=/, ""); sub(/ .*/, ""); print; exit }'
}

# "<package> <installed> < <announced>" for each update Play announced and has not installed yet, the latest
# announcement per package (shyden-labs/playwright-devices#241 AC3): only the packages given, or every one when none is.
behind_announced() {
  local -a waited_on=("$@")
  local package code installed
  sed -n -E 's/.*UCtl: Package ([a-z0-9_.]+) .*available version changed from [0-9]+ to ([0-9]+).*/\1 \2/p' $play_log |
    awk '{ code[$1] = $2 } END { for (p in code) print p, code[p] }' |
    while read -r package code; do
      (( ${#waited_on} )) && (( ! ${waited_on[(Ie)$package]} )) && continue
      installed=$(version_code_of $package)
      if [[ ${installed:-0} -lt $code ]]; then print "$package ${installed:-none} < $code"; fi
    done
  return 0
}

# The packages not yet updated since they were installed.
# How many times Play Store's self-update has failed on this boot, from Play's whole buffer: the live log stops when adb
# drops the device, as it did at about +72 s in round 52608066991.
self_update_failures() {
  adb -s $serial logcat -d -s Finsky 2>/dev/null | grep -c 'SU: Self-update failed'
}

# Play's own line for its latest self-update failure.
last_self_update_failure() {
  adb -s $serial logcat -d -s Finsky 2>/dev/null | grep 'SU: Self-update failed' | tail -1 | sed -E 's/.*(SU: Self-update failed)/\1/'
}

# Play Store checked for its self-update soon after its process started in round 52608066991 (process 20:35:10, check
# 20:35:47), so it is started again to try once more. Whether a restart starts a new check is measured by the next
# fresh prime's log, not yet known.
restart_play_store() {
  adb -s $serial shell am force-stop com.android.vending
  adb -s $serial shell monkey -p com.android.vending -c android.intent.category.LAUNCHER 1 >/dev/null
}

not_updated() {
  local package times
  for package in $PACKAGES; do
    times=$(times_of $package)
    if [[ ${times% | *} == ${times#* | } ]]; then print $package; fi
  done
  return 0
}

# Play Store's log from the start, to a file: the phone's own buffer rolls over during a long wait.
play_log=$evidence/android-emulator-prime-finsky.txt
adb -s $serial logcat -s Finsky >$play_log &
play_log_pid=$!
# Android's own install log from the start: Play's log names no WebView install, in round 52430138301 where it never
# came nor in round 52343772156 where it did (shyden-labs/playwright-devices#241 AC3).
adb -s $serial logcat -s PackageManager PackageInstaller >$evidence/android-emulator-prime-installs.txt &
installs_log_pid=$!
trap save_play_log EXIT
before=$(zsh $repo/research/devices/ci/wait-for-play-updates.zsh --list $serial)
start=$SECONDS
print "waiting for ${PACKAGES[*]} to update: ceiling ${CEILING_S} s" >$log
typeset -A seen
for package in $PACKAGES; do
  seen[$package]=$(times_of $package)
  print "$package at start: $(times_of $package) $(version_of $package)" >>$log
done
handled=0
while waiting=$(not_updated); [[ -n $waiting ]]; do
  failures=$(self_update_failures)
  if (( failures > handled )); then
    handled=$failures
    if (( handled >= SELF_UPDATE_TRIES )); then
      print "Play Store's self-update download failed $handled times: $(last_self_update_failure)" | tee -a $log >&2
      exit 1
    fi
    print "Play Store's self-update download failed (try $handled of $SELF_UPDATE_TRIES): $(last_self_update_failure); trying again in $SELF_UPDATE_PAUSE_S s (+$(( SECONDS - start )) s)" >>$log
    sleep $SELF_UPDATE_PAUSE_S
    restart_play_store
  fi
  for package in $PACKAGES; do
    now=$(times_of $package)
    if [[ $now != ${seen[$package]} ]]; then
      seen[$package]=$now
      print "$package changed: $now $(version_of $package) (+$(( SECONDS - start )) s)" >>$log
    fi
  done
  if (( SECONDS - start >= CEILING_S )); then
    print "Not updated after ${CEILING_S} s: ${waiting//$'\n'/ }" | tee -a $log >&2
    exit 1
  fi
  sleep $POLL_S
done
for package in $PACKAGES; do print "$package updated: $(times_of $package) $(version_of $package) (+$(( SECONDS - start )) s)" >>$log; done

# Then the announced updates of the apps a route runs. Which others Play installs within the ceiling varies by round:
# Gboard never came in rounds 52343772156, 52353855882 and 52360619762, and YouTube, installed in those, never came in
# round 52367722212; Chrome, WebView, Play Store and Play services came in all four, on both emulators. Every other
# update still behind is named in the log; the quiet wait below still waits out any update Play makes meanwhile.
ANNOUNCED_WAITED_ON=(com.android.chrome com.google.android.webview com.android.vending com.google.android.gms)

# Play Store's restart after updating itself reschedules its work, some jobs only for an idle device, which an emulator in
# CI never becomes: in round 52376685885 WebView's announced update never installed in the 25 minutes after. So each of
# Play Store's scheduled jobs runs once now, by Android's own command for running a job at once (developer.android.com,
# "Test a job"), and the job list is kept (shyden-labs/playwright-devices#241 AC3).
run_play_jobs() {
  local id
  adb -s $serial shell dumpsys jobscheduler com.android.vending >$evidence/android-emulator-prime-play-jobs.txt
  for id in $(sed -n -E 's/.*JOB #u[0-9a-z]+\/([0-9]+): .*/\1/p' $evidence/android-emulator-prime-play-jobs.txt | sort -un); do
    print "ran Play Store job $id: $(adb -s $serial shell cmd jobscheduler run -f com.android.vending $id)" >>$log
  done
  return 0
}
# Probe for shyden-labs/playwright-devices#241 AC3 (issuecomment-8189011004): in round 52430138301 the restarted Play
# Store never ran its update batch again and set its auto-update job 1-1337 4.0 h out, and forced job runs did not get
# past Play's own due check. Once, only in that case, the prime measures three free routes and keeps what each did:
# (1) the emulator's clock moved past the deferral, then Play's jobs run; (3) the jobs run again once Play's hygiene
# pass has finished; (2) Play's page of the app behind, and its Update button pressed. None is relied on yet: the wait
# goes on as before.
PROBE_DEFERRAL_MS=3600000
PROBE_WAIT_S=120
# Route 3's ceiling on waiting for Play's hygiene pass to finish; it took 2 s in round 52545469453.
PROBE_HYGIENE_S=60
# Every kept round, passing ones too, has 1-1337 hours out within 30 s of boot (round 52449369948, where WebView came
# at 3 min 16 s), so the probe also waits until what is behind has not changed for this long. Assumed, not measured.
PROBE_STALL_S=480
probed=false

# The delay in ms of Play's latest scheduling of its auto-update job ("SCH: Scheduling phonesky job Id: 1-1337, CT: <ms>,
# Constraints: [{ L: <ms>, ..."): the first constraint's, since an early scheduling lists a second one, "{ L: 0, ... }".
auto_update_delay_ms() {
  sed -n -E 's/.*SCH: Scheduling phonesky job Id: 1-1337, CT: [0-9]+, Constraints: \[\{ L: ([0-9]+),.*/\1/p' $play_log | tail -1
}

# Play's install queue is idle when its latest IQ::HLD line names no download or install under way.
install_queue_idle() {
  ! grep 'IQ::HLD' $play_log | tail -1 | grep -qE 'DOWNLOAD_PENDING|DOWNLOADING|INSTALLING'
}

probe_versions() {
  print "com.android.chrome $(version_code_of com.android.chrome), com.google.android.webview $(version_code_of com.google.android.webview)"
}

probe_deferral() {
  local out=$evidence/android-emulator-prime-probe.txt
  local answer lines package bounds x1 y1 x2 y2 x y
  print "deferral: ${behind//$'\n'/; }; job 1-1337 delay $(auto_update_delay_ms) ms (+$(( SECONDS - start )) s)" >$out
  # Route 1: setting the clock needs SET_TIME, which adb's shell may not hold on a google_apis_playstore image.
  lines=$(wc -l <$play_log)
  answer=$(adb -s $serial shell cmd alarm set-time $(( $(adb -s $serial shell date +%s) * 1000 + $(auto_update_delay_ms) + 60000 )) 2>&1)
  print "route 1 set-time: exit $? ${answer}; clock now $(adb -s $serial shell date)" >>$out
  run_play_jobs
  sleep $PROBE_WAIT_S
  print "route 1 after ${PROBE_WAIT_S} s: $(tail -n +$(( lines + 1 )) $play_log | grep -c 'Job 1-1337 starting') x Job 1-1337 starting; $(probe_versions)" >>$out
  # Route 3: in round 52545469453 route 1's forced run of 1-1337 started Play's hygiene pass and did nothing, "SCH: Skip
  # running other jobs while hygiene is running"; hygiene ended 2 s later. So once hygiene has finished, the jobs run
  # again, the clock still past the deferral.
  local waited=0
  until tail -n +$(( lines + 1 )) $play_log | grep -q 'Hygiene job finished' || (( waited >= PROBE_HYGIENE_S )); do
    sleep 5
    (( waited += 5 ))
  done
  print "route 3 hygiene: $(tail -n +$(( lines + 1 )) $play_log | grep -c 'Hygiene job finished') x finished since route 1 (${waited} s waited)" >>$out
  lines=$(wc -l <$play_log)
  run_play_jobs
  sleep $PROBE_WAIT_S
  print "route 3 after ${PROBE_WAIT_S} s: $(tail -n +$(( lines + 1 )) $play_log | grep -c 'Job 1-1337 starting') x Job 1-1337 starting, $(tail -n +$(( lines + 1 )) $play_log | grep -c 'Skip running other jobs while hygiene') x skipped for hygiene; $(probe_versions)" >>$out
  # Route 2: Play may offer Update only with a Google account signed in, and these emulators have none.
  for package in $(behind_announced com.android.chrome com.google.android.webview | cut -d' ' -f1); do
    adb -s $serial shell am start -a android.intent.action.VIEW -d "market://details?id=$package" >>$out 2>&1
    sleep 15
    adb -s $serial shell uiautomator dump /sdcard/prime-probe.xml >>$out 2>&1
    adb -s $serial pull /sdcard/prime-probe.xml $evidence/android-emulator-prime-probe-$package.xml >/dev/null 2>&1
    bounds=$(sed -n -E 's/.*text="Update"[^>]*bounds="\[([0-9]+),([0-9]+)\]\[([0-9]+),([0-9]+)\]".*/\1 \2 \3 \4/p' \
      $evidence/android-emulator-prime-probe-$package.xml 2>/dev/null)
    if [[ -z $bounds ]]; then
      print "route 2 $package: no Update offered" >>$out
      continue
    fi
    read -r x1 y1 x2 y2 <<<$bounds
    x=$(( (x1 + x2) / 2 ))
    y=$(( (y1 + y2) / 2 ))
    print "route 2 $package: Update offered at $x,$y, pressed" >>$out
    adb -s $serial shell input tap $x $y
    sleep $PROBE_WAIT_S
    print "route 2 $package after ${PROBE_WAIT_S} s: $(probe_versions)" >>$out
  done
  adb -s $serial shell rm -f /sdcard/prime-probe.xml
  adb -s $serial shell input keyevent KEYCODE_HOME
  return 0
}

run_play_jobs
last_behind=
behind_changed=$SECONDS
jobs_run=$SECONDS
while behind=$(behind_announced $ANNOUNCED_WAITED_ON); [[ -n $behind ]]; do
  if [[ $behind != $last_behind ]]; then
    last_behind=$behind
    behind_changed=$SECONDS
  fi
  if (( SECONDS - jobs_run >= PLAY_JOBS_EVERY_S )); then
    run_play_jobs
    jobs_run=$SECONDS
  fi
  if [[ $probed == false && $behind == *(com.android.chrome|com.google.android.webview)* ]] && install_queue_idle &&
    (( SECONDS - behind_changed >= PROBE_STALL_S )) &&
    (( ${$(auto_update_delay_ms):-0} >= PROBE_DEFERRAL_MS )); then
    probe_deferral
    probed=true
  fi
  if (( SECONDS - start >= CEILING_S )); then
    print "Play's announced updates not installed after ${CEILING_S} s: ${behind//$'\n'/; }" | tee -a $log >&2
    exit 1
  fi
  sleep $POLL_S
done
[[ $probed == true ]] || print "probe: the deferral did not show" >>$log
print "the announced updates of ${ANNOUNCED_WAITED_ON[*]} installed (+$(( SECONDS - start )) s)" >>$log
print "not waited on, still behind: ${$(behind_announced)//$'\n'/; }" >>$log

zsh $repo/research/devices/ci/wait-for-play-updates.zsh $serial $evidence/android-emulator-prime-quiet.txt || exit 1

after=$(zsh $repo/research/devices/ci/wait-for-play-updates.zsh --list $serial)
if [[ $after == $before ]]; then
  refresh=false
  print "nothing changed: the saved emulator was up to date" >>$log
else
  refresh=true
  diff <(print -r -- $before) <(print -r -- $after) | grep '^>' | sed 's/^>/changed:/' >>$log
fi
print "refresh=$refresh" | tee -a $log >>${GITHUB_OUTPUT:?GITHUB_OUTPUT is not set: run inside a GitHub Actions step}
