#!/bin/zsh
# Runs the unchanged journey on a GitHub-hosted Android emulator over both Android routes
# (shyden-labs/playwright-devices#38). Called by android-emulator-runner once the emulator has booted.
#
#   run-android-emulator.zsh <serial>
set -uo pipefail

serial=${1:?usage: run-android-emulator.zsh <serial>}
repo=${0:A:h:h:h:h}
# Playwright's Android launch needs Chrome as the debug app (src/devices/android-chrome-start.ts).
adb -s $serial shell am set-debug-app --persistent com.android.chrome
# The emulator reaches this runner's loopback as 10.0.2.2; the runner has no Wi-Fi (research/devices/serve.ts).
export JOURNEY_HOST_ALIAS=10.0.2.2
# A fresh emulator's Chrome covers the page with a "Chrome notifications make things easier" prompt
# until notifications are allowed (devices-sim run 44882233599).
adb -s $serial shell pm grant com.android.chrome android.permission.POST_NOTIFICATIONS
zsh $repo/research/devices/ci/finish-chrome-first-run.zsh $serial
# Draws each touch on the screen, so a screenshot shows where a tap landed (shyden-labs/playwright-devices#38).
adb -s $serial shell settings put system show_touches 1
evidence=$repo/research/devices/evidence
# Android's own log for the whole run, with UTC times to set against the reports and the package update
# times: shyden-labs/playwright-devices#45 proved from it that Chrome died when Play services updated, and
# shyden-labs/playwright-devices#56 lost a page while Play updated (round 47541555359).
adb -s $serial logcat -c
adb -s $serial logcat -v UTC -v year -b main,system,events >$evidence/android-emulator-logcat.txt &
logcat=$!
# Every job the emulator has scheduled, Play Store's and Play services' among them, to find the ones that update (shyden-labs/playwright-devices#56).
adb -s $serial shell dumpsys jobscheduler >$evidence/android-emulator-play-jobs.txt
# No route starts while Google Play is still updating apps: Chrome died just after a Play services
# update twice (shyden-labs/playwright-devices#45).
zsh $repo/research/devices/ci/wait-for-play-updates.zsh $serial $evidence/android-emulator-play-updates.txt || exit 1
zsh $repo/research/devices/ci/wait-for-play-updates.zsh --list $serial >$evidence/android-emulator-packages-before-routes.txt
zsh $repo/research/devices/ci/measure-android-pickers.zsh $serial $evidence/android-emulator-pickers.txt
result=0
for route in android-playwright android-cdp; do
  DEVICE_SPEC=page-settings.probe.ts zsh $repo/research/devices/run-journey.zsh android $serial $route || result=1
done
# Any update that still landed during the routes (shyden-labs/playwright-devices#45). Name and update time
# only: run 45042398426's diff listed packages whose object hash changed when their process restarted.
zsh $repo/research/devices/ci/wait-for-play-updates.zsh --list $serial >$evidence/android-emulator-packages-after-routes.txt
diff $evidence/android-emulator-packages-before-routes.txt $evidence/android-emulator-packages-after-routes.txt >$evidence/android-emulator-packages-changed-during-routes.txt || true
kill $logcat
exit $result
