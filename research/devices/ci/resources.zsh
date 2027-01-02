#!/bin/zsh
# Samples the runner's resources (shyden-labs/playwright-devices#293): the iPhone 18 Pro simulator's runner was starved in
# round 53259302026 (a bare `mkdir` step timed out at 2 min) and lost in round 53252158940, while the iPhone Duo's was not.
# Sourced by setup-ios-sim.zsh and run-journey.zsh, which print a line every 30 s to standard error for the step's console.
#
#   source resources.zsh; sample_resources; ...; kill $resources_pid

# One line: memory pressure, load average, swap in use, free disk, the simulator's state as simctl lists it (empty once
# the device is gone), and the five processes using most CPU (%) and memory (RSS, KB).
resources_line() {
  print "resources: $(memory_pressure -Q | tail -1); load $(sysctl -n vm.loadavg); sim: $(xcrun simctl list devices | grep -F "${UDID:-none}" | tr -s ' '); swap used $(sysctl -n vm.swapusage | awk '{print $6}'); $(df -h / | awk 'NR==2 {print $4 " free on /"}'); cpu: $(ps -Aco pcpu=,comm= -r | head -5 | tr -s ' ' | paste -sd , -); mem: $(ps -Aco rss=,comm= -m | head -5 | tr -s ' ' | paste -sd , -)"
}

# Prints a line every 30 s in the background; the caller stops it with `kill $resources_pid`.
sample_resources() {
  ( while :; do resources_line >&2; sleep 30; done ) &
  resources_pid=$!
}
