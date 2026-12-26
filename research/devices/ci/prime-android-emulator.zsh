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

# The packages not yet updated since they were installed.
not_updated() {
  local package times
  for package in $PACKAGES; do
    times=$(times_of $package)
    if [[ ${times% | *} == ${times#* | } ]]; then print $package; fi
  done
  return 0
}

before=$(zsh $repo/research/devices/ci/wait-for-play-updates.zsh --list $serial)
start=$SECONDS
print "waiting for ${PACKAGES[*]} to update: ceiling ${CEILING_S} s" >$log
for package in $PACKAGES; do print "$package at start: $(times_of $package)" >>$log; done
while waiting=$(not_updated); [[ -n $waiting ]]; do
  if (( SECONDS - start >= CEILING_S )); then
    print "Not updated after ${CEILING_S} s: ${waiting//$'\n'/ }" | tee -a $log >&2
    exit 1
  fi
  sleep $POLL_S
done
for package in $PACKAGES; do print "$package updated: $(times_of $package) (+$(( SECONDS - start )) s)" >>$log; done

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
