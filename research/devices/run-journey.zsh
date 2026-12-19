#!/bin/zsh
# Runs the unchanged journey on one device and keeps its output as evidence
# (shyden-labs/playwright-devices#7).
#
#   run-journey.zsh iphone  <udid>                 real iPhone or iPad over USB
#   run-journey.zsh ios-sim <udid>                 booted iOS Simulator
#   run-journey.zsh android <serial> <route>       phone or emulator; route android-cdp or android-playwright
#   PROBE=<script.ts> run-journey.zsh …            the same device side, a measurement script instead of the journey
#   DEVICE_SPEC=<file.ts> run-journey.zsh …        a probe spec on the journey's own fixture, kept as <target>-<spec>-<date>-<time>
#
# Claim first: the USB phones through ~/.claude/locks/usb-devices (a simulator run too: its
# inspector proxy attaches every iPhone on USB), a simulator or
# emulator through ~/.claude/scripts/sim-use.zsh. This script starts the device
# side (WebDriverAgent, ios_webkit_debug_proxy, Chrome's DevTools forward),
# runs the journey, stops everything it started, and copies the report into
# research/devices/evidence/<target>-<date>-<time>.{txt,json}.
set -euo pipefail

repo=${0:A:h:h:h}
# The simulator's own WebDriverAgent build; the default folder, wda, is the packaged iPhone build's alone
# (`playwright-devices setup iphone`), so no project needs PLAYWRIGHT_DEVICES_WDA_DIR (shyden-labs/playwright-devices#126).
wda=$HOME/Library/Caches/playwright-devices/wda-sim
runner_id=uk.co.shyden.WebDriverAgentRunner.xctrunner
fixtures=$repo/src/devices/phone-files
evidence=$repo/research/devices/evidence
stamp=$(date +%F-%H%M)
pids=()
# The simulator WebDriverAgent was launched on, if one was.
sim=

die() { print -u2 "run-journey: $*"; exit 2; }

cleanup() {
  [[ -z $sim ]] || xcrun simctl terminate $sim $runner_id 2>/dev/null || true
  for pid in $pids; do kill $pid 2>/dev/null || true; done
}
trap cleanup EXIT

# Waits for `url` to answer with a body matching `pattern`, failing at `ceiling` seconds naming `what`. Given its process
# and log, it fails at once when that process stops first: four dead launches were each waited for 300 s (round 50506447537).
wait_for() {
  local url=$1 pattern=$2 ceiling=$3 what=$4 pid=${5:-} log=${6:-} start=$SECONDS
  until curl -sf --max-time 2 $url 2>/dev/null | grep -q -- $pattern; do
    if [[ -n $pid ]] && ! kill -0 $pid 2>/dev/null; then
      head -20 $log >&2
      die "$what stopped before it answered at $url, after $(( SECONDS - start )) s; its log is above"
    fi
    (( SECONDS - start >= ceiling )) && die "$what did not answer at $url within ${ceiling} s"
    sleep 1
  done
  print "run-journey: $what answered after $(( SECONDS - start )) s"
}

# Prints each Safari tab the simulator's proxy lists: round 50496926315 found two where a run opens one, and
# nothing said which (shyden-labs/playwright-devices#38).
print_tabs() {
  print "run-journey: Safari's tabs $1:"
  curl -sf --max-time 5 http://127.0.0.1:9222/json | grep -E '"(title|url)"' || print '  none'
}

# ios_webkit_debug_proxy listens on every address and has no option to stop that;
# the pf rule in mac-setup/ (shyden-labs/playwright-devices#19)
# keeps its ports to this Mac. Refuse to start it unless that rule was loaded.
require_pf_rule() {
  grep -q 'port 9221:9322' /etc/pf.shyden.conf 2>/dev/null ||
    die "/etc/pf.shyden.conf does not block ports 9221-9322; install mac-setup/ first"
  launchctl print system/uk.co.shyden.pf 2>/dev/null | grep -q 'last exit code = 0' ||
    die "the pf rule's launchd job (uk.co.shyden.pf) has not loaded it; install mac-setup/ first"
}

# Starts WebDriverAgent on a simulator with the cached build in `derived`, logging to `logs`. By simctl, as Appium starts
# an installed one: xcodebuild took up to 14 minutes to find the simulator, or found none (round 50501941368).
# It is handed Xcode's own XCTest, as xcodebuild does: without it dyld found no XCTest.framework (round 50506447537).
start_wda() {
  local udid=$1 derived=$2 logs=$3
  mkdir -p $logs
  local app=$derived/Build/Products/Debug-iphonesimulator/WebDriverAgentRunner-Runner.app
  [[ -d $app ]] || die "no WebDriverAgent build at $app"
  xcrun simctl install $udid $app
  sim=$udid
  local platform=$(xcode-select -p)/Platforms/iPhoneSimulator.platform/Developer
  SIMCTL_CHILD_DYLD_FRAMEWORK_PATH=$platform/Library/Frameworks SIMCTL_CHILD_DYLD_LIBRARY_PATH=$platform/usr/lib \
    xcrun simctl launch --console --terminate-running-process $udid $runner_id >$logs/wda-$stamp-$$.log 2>&1 &
  wda_pid=$! wda_log=$logs/wda-$stamp-$$.log
  pids+=$wda_pid
}

target=${1:-}
case $target in
  iphone)
    udid=${2:-}; [[ -n $udid ]] || die "usage: run-journey.zsh iphone <udid>"
    route=ios-webkit label=iphone-$udid project=iphone
    # The packaged command starts and stops the iPhone's side (shyden-labs/playwright-devices#54).
    launcher=(node $repo/src/devices/cli/main.ts start iphone $udid --)
    ;;
  ios-sim)
    udid=${2:-}; [[ -n $udid ]] || die "usage: run-journey.zsh ios-sim <udid>"
    route=ios-webkit label=ios-sim-$udid project=iphone launcher=()
    xcrun simctl bootstatus $udid -b >/dev/null
    xcrun simctl addmedia $udid $fixtures/device-journey.png
    start_wda $udid $wda/derived-sim $wda/logs-sim
    wait_for http://127.0.0.1:8100/status '"ready"' 300 WebDriverAgent $wda_pid $wda_log
    socket=$(xcrun simctl getenv $udid RWI_LISTEN_SOCKET)
    require_pf_rule
    # The proxy also attaches every iPhone on USB, and cannot name the simulator (it reads only hex
    # device ids): so hold the phones' claim for a simulator run too, put each USB iPhone on a port
    # from 9300, and leave 9222 to the simulator.
    config=null:9221 port=9300
    for phone in $(idevice_id -l); do config+=,$phone:$port; (( port += 1 )); done
    ios_webkit_debug_proxy -c $config,:9222 -s unix:$socket >$wda/logs-sim/iwdp-$stamp-$$.log 2>&1 &
    pids+=$!
    sleep 2
    print_tabs 'before its page is opened'
    # Safari must show a web page for the proxy to list a tab; with one listed already, opening this would add a second,
    # which every test refuses (round 50501941368).
    if ! curl -sf --max-time 5 http://127.0.0.1:9222/json | grep -q webSocketDebuggerUrl; then
      xcrun simctl openurl $udid http://127.0.0.1:9/
    fi
    # A cold inspector and Safari took 51 s to register at 4-5 GB swap (evidence/ios-simulator-inspector-cold-start-2026-11-19.txt).
    wait_for http://127.0.0.1:9222/json webSocketDebuggerUrl 150 'ios_webkit_debug_proxy (a Safari tab)'
    print_tabs 'once its page is open'
    # What `playwright-devices start iphone` would set; the fixture puts the document into the simulator's runner.
    export PLAYWRIGHT_DEVICES_TARGET=iphone IOS_UDID=$udid IOS_RUNNER_ID=$runner_id IOS_SIMULATOR=1
    ;;
  android)
    serial=${2:-} route=${3:-}
    [[ -n $serial && ( $route == android-cdp || $route == android-playwright ) ]] ||
      die "usage: run-journey.zsh android <serial> <android-cdp|android-playwright>"
    label=$route-$serial project=$route
    # The packaged command checks the phone; the fixture starts and stops Chrome itself.
    launcher=(node $repo/src/devices/cli/main.ts start android $serial --)
    ;;
  *) die "usage: run-journey.zsh iphone <udid> | ios-sim <udid> | android <serial> <route>" ;;
esac

# PROBE=<script.ts> runs a measurement against the same device side instead of the journey.
if [[ -n ${PROBE:-} ]]; then
  print "run-journey: probing $label with $PROBE"
  (cd $repo && DEVICE_ROUTE=$route $launcher node $PROBE)
  exit $?
fi

[[ -n ${DEVICE_SPEC:-} ]] && label=$label-${DEVICE_SPEC:t:r:r}
out=$evidence/$label-$stamp.txt
print "run-journey: $label, route $route, output $out"
set +e
# tee ignores Ctrl-C, so the run's teardown (which removes what it put on the phone) can still write its output
# (shyden-labs/playwright-devices#73).
(cd $repo && JOURNEY_REPORT=$route $launcher npx playwright test --config playwright.devices.config.ts --project $project) 2>&1 | (trap '' INT; tee $out)
result=${pipestatus[1]}
set -e
cp $repo/test-results/devices/$route.json $evidence/$label-$stamp.json
# A failed run's device screenshot, if Playwright wrote it as a file.
for shot in $repo/test-results/**/*.png(N); do cp $shot $evidence/$label-$stamp-${shot:t}; done
print "run-journey: $label exit=$result" | tee -a $out
exit $result
