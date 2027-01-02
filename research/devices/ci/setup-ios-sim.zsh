#!/bin/zsh
# Prepares a GitHub-hosted macOS runner for `run-journey.zsh ios-sim` (shyden-labs/playwright-devices#38):
# builds WebDriverAgent for any simulator the way the laptop's cached build was made, and loads
# the pf rule the run script requires. The runner is a fresh machine, so nothing here is undone.
#
#   setup-ios-sim.zsh
set -euo pipefail

repo=${0:A:h:h:h:h}
wda=$HOME/Library/Caches/playwright-devices/wda-sim
derived=$wda/derived-sim
# The version measured on the laptop (docs/research/2026-11-playwright-on-devices.md).
wda_version=14.1.1

# The built runner, if there is one: devices-sim.yml restores it from a cache, as the same build took 4 to 13 minutes of
# every job (shyden-labs/playwright-devices#38).
find_runner() { runner=($derived/Build/Products/*-iphonesimulator/WebDriverAgentRunner-Runner.app(N)); }

build_wda() {
  mkdir -p $wda
  (cd $wda && npm pack appium-webdriveragent@$wda_version --silent >/dev/null && tar -xzf appium-webdriveragent-$wda_version.tgz && mv package src)
  # The run script copies the journey's file into this bundle id's container.
  sed -i '' 's/PRODUCT_BUNDLE_IDENTIFIER = com.facebook.WebDriverAgentRunner;/PRODUCT_BUNDLE_IDENTIFIER = uk.co.shyden.WebDriverAgentRunner;/' \
    $wda/src/WebDriverAgent.xcodeproj/project.pbxproj
  grep -q 'uk.co.shyden.WebDriverAgentRunner;' $wda/src/WebDriverAgent.xcodeproj/project.pbxproj

  # For any simulator: asked for one by id, xcodebuild listed none for 14 minutes and failed (round 50501941368).
  # Ad-hoc signed: unsigned, the runner is refused at launch with "Application failed preflight checks"
  # (measured 2026-11-18, Xcode 27.2).
  xcodebuild build-for-testing -quiet -project $wda/src/WebDriverAgent.xcodeproj -scheme WebDriverAgentRunner \
    -destination 'generic/platform=iOS Simulator' -derivedDataPath $derived ARCHS=$(uname -m) \
    CODE_SIGN_IDENTITY=- CODE_SIGN_STYLE=Manual DEVELOPMENT_TEAM= PROVISIONING_PROFILE_SPECIFIER=

  # Safari's Files picker lists an app's Documents only when the app declares file sharing; Xcode
  # generates the Info.plist, so the keys go into the built app, which is signed again (2026-11-19, run 6-7).
  find_runner
  [[ -n ${runner[1]:-} ]] || { print -u2 "no WebDriverAgentRunner-Runner.app under $derived"; exit 1; }
  local app=${runner[1]}
  local entitlements=$(mktemp)
  # A runner built without entitlements has none to read; codesign then fails and the file stays empty.
  if ! codesign -d --entitlements - --xml $app >$entitlements 2>/dev/null; then : >$entitlements; fi
  /usr/libexec/PlistBuddy -c 'Add :UIFileSharingEnabled bool true' -c 'Add :LSSupportsOpeningDocumentsInPlace bool true' $app/Info.plist
  if [[ -s $entitlements ]]; then
    codesign -f -s - --entitlements $entitlements --preserve-metadata=identifier,flags $app
  else
    codesign -f -s - --preserve-metadata=identifier,flags $app
  fi
}

# The runner's resources every 30 s for the whole setup, not only the build: the setup was cancelled with no output
# twice (shyden-labs/playwright-devices#46), and the iPhone 18 Pro's runner was lost in it (shyden-labs/playwright-devices#293).
source ${0:A:h}/resources.zsh
sample_resources
trap 'kill $resources_pid 2>/dev/null' EXIT
# zsh runs no EXIT trap on a signal it does not trap: a step stopped on its limit left the sampler running.
trap 'exit 130' INT
trap 'exit 143' TERM

find_runner
if [[ -n ${runner[1]:-} ]]; then
  print "setup-ios-sim: WebDriverAgent $wda_version restored from the cache"
else
  build_wda
fi
codesign -v --strict ${runner[1]}

# The run script refuses to start ios_webkit_debug_proxy unless the pf rule that keeps its ports to
# this machine is installed as on the laptop: the rule file, loaded by its launchd job
# (mac-setup/, shyden-labs/playwright-devices#19).
sudo cp $repo/mac-setup/pf.shyden.conf /etc/pf.shyden.conf
sudo cp $repo/mac-setup/uk.co.shyden.pf.plist /Library/LaunchDaemons/uk.co.shyden.pf.plist
sudo launchctl bootstrap system /Library/LaunchDaemons/uk.co.shyden.pf.plist
for _ in {1..20}; do
  launchctl print system/uk.co.shyden.pf 2>/dev/null | grep -q 'last exit code = 0' && break
  sleep 1
done
launchctl print system/uk.co.shyden.pf | grep -q 'last exit code = 0' || { print -u2 'uk.co.shyden.pf did not load the pf rule within 20 s'; exit 1; }
sudo pfctl -sr | grep -q '9221:9322' || { print -u2 'pf did not load the 9221-9322 rule'; exit 1; }
