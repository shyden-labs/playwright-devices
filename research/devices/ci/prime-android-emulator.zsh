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
  adb -s $serial logcat -d -s Finsky Finsky-background GmsCore PackageInstaller >$evidence/android-emulator-prime-logcat.txt
}

# Puts back the input method the prime let go of, so the saved copy types as before (shyden-labs/playwright-devices#241).
restore_keyboard() {
  [[ -n $keyboard ]] || return 0
  adb -s $serial shell ime enable $keyboard >/dev/null
  adb -s $serial shell ime set $keyboard >/dev/null
  print "input method back: $(adb -s $serial shell settings get secure default_input_method)" >>$log
  keyboard=
}

# The installed versionCode of a package, the first entry dumpsys prints.
version_code_of() {
  adb -s $serial shell dumpsys package $1 | awk '/versionCode=/ { sub(/^ *versionCode=/, ""); sub(/ .*/, ""); print; exit }'
}

# "<package> <installed> < <announced>" for each update Play announced and has not installed yet, the latest
# announcement per package (shyden-labs/playwright-devices#241 AC3).
behind_announced() {
  local package code installed
  sed -n -E 's/.*UCtl: Package ([a-z0-9_.]+) .*available version changed from [0-9]+ to ([0-9]+).*/\1 \2/p' $play_log |
    awk '{ code[$1] = $2 } END { for (p in code) print p, code[p] }' |
    while read -r package code; do
      installed=$(version_code_of $package)
      if [[ ${installed:-0} -lt $code ]]; then print "$package ${installed:-none} < $code"; fi
    done
  return 0
}

# The packages not yet updated since they were installed.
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
keyboard=
trap 'restore_keyboard; save_play_log' EXIT
before=$(zsh $repo/research/devices/ci/wait-for-play-updates.zsh --list $serial)
start=$SECONDS
print "waiting for ${PACKAGES[*]} to update: ceiling ${CEILING_S} s" >$log
typeset -A seen
for package in $PACKAGES; do
  seen[$package]=$(times_of $package)
  print "$package at start: $(times_of $package) $(version_of $package)" >>$log
done
while waiting=$(not_updated); [[ -n $waiting ]]; do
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

# Then every update Play announced, Chrome's among them: installed about 6 min after boot in round 52314748189.
# Play does not update an app in the foreground, and the input method in use is bound the whole boot: Gboard alone
# never installed in round 52343772156. So the keyboard is let go of until the announced updates are in.
keyboard=$(adb -s $serial shell settings get secure default_input_method)
print "input method: $keyboard; all: $(adb -s $serial shell ime list -a -s | tr '\n' ' ')" >>$log
adb -s $serial shell ime disable $keyboard >>$log
# Round 52353855882: disabled, Gboard still never installed; its process may keep running, so it is stopped too.
print "keyboard process before stop: $(adb -s $serial shell pidof ${keyboard%%/*})" >>$log
adb -s $serial shell am force-stop ${keyboard%%/*}
print "keyboard process after stop: $(adb -s $serial shell pidof ${keyboard%%/*})" >>$log
while behind=$(behind_announced); [[ -n $behind ]]; do
  if (( SECONDS - start >= CEILING_S )); then
    print "Play's announced updates not installed after ${CEILING_S} s: ${behind//$'\n'/; }" | tee -a $log >&2
    exit 1
  fi
  sleep $POLL_S
done
print "every announced update installed (+$(( SECONDS - start )) s)" >>$log
restore_keyboard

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
