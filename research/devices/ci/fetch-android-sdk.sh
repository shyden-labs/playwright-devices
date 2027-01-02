#!/usr/bin/env bash
# Downloads the Android SDK packages named as arguments, before the emulator action would
# (shyden-labs/playwright-devices#52 AC2). Round 42 (run 45515452121) lost a job when Google's emulator download
# ended in "Premature EOF", and the action runs each sdkmanager install once. Shyden's download rule (2026-12-13):
# a failed download is tried again within its own step, a pause apart, each failure named, failing only at a
# stated limit. Each try has its own time limit, so a stalled download is named and tried again.
#
# Settings: FETCH_TRIES (default 3), FETCH_TRY_SECONDS (each try's limit, default 300),
# FETCH_PAUSE_SECONDS (between tries, default 20), SDKMANAGER (default the runner image's cmdline-tools one).
set -uo pipefail

tries=${FETCH_TRIES:-3}
limit=${FETCH_TRY_SECONDS:-300}
pause=${FETCH_PAUSE_SECONDS:-20}
sdkmanager=${SDKMANAGER:-${ANDROID_HOME:-/usr/local/lib/android/sdk}/cmdline-tools/latest/bin/sdkmanager}

last_error=''
for ((try = 1; try <= tries; try++)); do
  echo "sdkmanager --install $*: try $try of $tries"
  output=$(timeout "$limit" "$sdkmanager" --install "$@" 2>&1)
  status=$?
  printf '%s\n' "$output"
  if ((status == 0)); then
    exit 0
  fi
  if ((status == 124)); then
    last_error="stopped after its limit of $limit s"
    echo "::warning::sdkmanager --install, try $try of $tries, $last_error"
  else
    last_error=$(printf '%s\n' "$output" | grep -v '^[[:space:]]*$' | tail -1)
    echo "::warning::sdkmanager --install, try $try of $tries, failed (exit $status): $last_error"
  fi
  if ((try < tries)); then
    sleep "$pause"
  fi
done
echo "::error::sdkmanager --install $* failed all $tries tries; last error: $last_error"
exit 1
