import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const workflow = readFileSync('.github/workflows/devices-sim.yml', 'utf8');

/** Each `- ` step of a workflow, as its text. */
const stepsOf = (text: string) => text.split(/\n(?=\s+- (?:if|run|uses|name|id|env):)/).slice(1);

describe('devices-sim.yml', () => {
  it('runs a journey only after its setup succeeded, never after a cancelled or failed setup', () => {
    // shyden-labs/playwright-devices#46: round 14 (run 44995686112) ran two journeys on always() after the
    // iPad mini's setup was cancelled; one failed after 5.6 min as if the device were ready.
    const journeys = stepsOf(workflow).filter((step) => step.includes('run-journey.zsh'));
    expect(journeys.length).toBeGreaterThan(0);
    for (const step of journeys) {
      const condition = /\bif: (.*)/.exec(step)?.[1] ?? '';
      if (condition === '') continue;
      expect(condition, step).toMatch(/steps\.(setup|emulator)\.outcome == 'success'|^\$\{\{ success\(\) \}\}$|^success\(\)$/);
    }
  });
});

describe('devices-sim.yml simulators', () => {
  it('runs the iPhone simulators only, with no iPad, which hosted runners cannot boot reliably', () => {
    // Shyden, 2026-11-24 (shyden-labs/playwright-devices#38, comment 7126358945): the iPads leave CI. 5 of 22
    // iPad boots froze as SimRenderServer reached about 6.3 GB on the runner's 7 GB (shyden-labs/playwright-devices#46); the laptop's
    // simulator runs them instead.
    const devices = [...workflow.matchAll(/- \{ device: '([^']+)'/g)].map((match) => match[1]);
    expect(devices).toEqual(['iPhone 18 Pro', 'iPhone Duo']);
  });
});

describe('devices-sim.yml simulator boot', () => {
  it('fails a hung simulator boot at its own limit, naming it, rather than leaving it to a silent cancel', () => {
    // shyden-labs/playwright-devices#46: run 45054025779's iPad Pro boot took 9.1 min (others 1.5-3.6 min),
    // then GitHub cancelled the job with no reason.
    const boot = stepsOf(workflow).find((step) => step.includes('xcrun simctl bootstatus'));
    expect(boot).toBeDefined();
    const minutes = Number(/\btimeout-minutes: (\d+)/.exec(boot ?? '')?.[1]);
    expect(minutes).toBeGreaterThanOrEqual(4);
    expect(minutes).toBeLessThanOrEqual(6);
    expect(boot).toContain('memory_pressure');
  });
});

describe('devices-sim.yml emulator SDK', () => {
  it('restores the system image and emulator from a cache before the emulator action can download them', () => {
    // shyden-labs/playwright-devices#52: round 42 (run 45515452121) lost the pixel_tablet job 20 s in, before
    // the journey, when Google's emulator download ended in "Premature EOF". Shyden, 2026-11-25: cache the
    // downloads (AC2, amended 2026-12-30: a failed download is tried again, see the next test).
    const steps = stepsOf(workflow);
    const cacheAt = steps.findIndex((step) => /- id: sdk-cache\n\s+uses: actions\/cache\/restore@v\d/.test(step));
    const emulatorAt = steps.findIndex((step) => step.includes('reactivecircus/android-emulator-runner@'));
    expect(cacheAt).toBeGreaterThan(-1);
    expect(cacheAt).toBeLessThan(emulatorAt);
    const cache = steps[cacheAt];
    // Round 43 (run 45571245564): target "playstore" installs system-images;android-36;google_apis_playstore;x86_64
    // ("Found systemPath .../google_apis_playstore/x86_64/"), so a playstore/x86_64 path cached nothing.
    const image = '/usr/local/lib/android/sdk/system-images/android-36/google_apis_playstore/x86_64';
    expect(cache).toContain(image);
    expect(cache).not.toContain('/android-36/playstore/');
    expect(cache).toContain('/usr/local/lib/android/sdk/emulator');
    expect(cache).toMatch(/key: android-sdk-36-google_apis_playstore-x86_64-/);
    const evidence = steps.find((step) => step.includes('cache-hit=$CACHE_HIT'));
    expect(evidence).toContain(`${image}/package.xml`);
  });

  it('saves the downloaded SDK only from main, after the first boot installed it, so every pull request restores it', () => {
    // shyden-labs/playwright-devices#271: a cache saved on a pull request's ref serves no other pull request and only
    // fills the 10 GB store, evicting the copies main saved.
    const steps = stepsOf(workflow);
    const restore = steps.find((step) => /- id: sdk-cache\n/.test(step)) ?? '';
    const primeAt = steps.findIndex((step) => step.includes('- id: prime\n'));
    const saveAt = steps.findIndex(
      (step) => step.includes('actions/cache/save@') && step.includes('android-sdk-36-google_apis_playstore-x86_64-'),
    );
    expect(primeAt).toBeGreaterThan(-1);
    expect(saveAt).toBeGreaterThan(primeAt);
    const save = steps[saveAt] ?? '';
    expect(save).toContain(
      "if: steps.sdk-cache.outputs.cache-hit != 'true' && github.event_name == 'push' && github.ref == 'refs/heads/main'",
    );
    const pathsAndKey = (step: string) => /path: \|\n[\s\S]*?key: .+/.exec(step)?.[0];
    expect(pathsAndKey(save)).toBe(pathsAndKey(restore));
  });

  it('downloads what the cache lacks in a step of its own that tries a failed download again, before the emulator action', () => {
    // shyden-labs/playwright-devices#52 AC2 (amended 2026-12-30 to Shyden's download rule of 2026-12-13): the
    // action runs each sdkmanager install once, so the parts it would download are fetched first, with tries.
    const steps = stepsOf(workflow);
    const cacheAt = steps.findIndex((step) => step.includes('- id: sdk-cache'));
    const fetchAt = steps.findIndex((step) => step.includes('research/devices/ci/fetch-android-sdk.sh'));
    const emulatorAt = steps.findIndex((step) => step.includes('reactivecircus/android-emulator-runner@'));
    expect(fetchAt).toBeGreaterThan(cacheAt);
    expect(fetchAt).toBeLessThan(emulatorAt);
    const fetch = steps[fetchAt] ?? '';
    expect(fetch).toContain("if: steps.sdk-cache.outputs.cache-hit != 'true'");
    expect(fetch).toContain(
      "bash research/devices/ci/fetch-android-sdk.sh emulator 'system-images;android-36;google_apis_playstore;x86_64'",
    );
    // Three tries of at most 5 min each, 20 s apart (the script's defaults), fit inside the step's own limit.
    expect(Number(/\btimeout-minutes: (\d+)/.exec(fetch)?.[1])).toBeGreaterThanOrEqual(16);
  });
});

describe('devices-sim.yml triggers', () => {
  it('also runs on a push to main, with the same paths, so the emulator saved there serves every pull request', () => {
    // shyden-labs/playwright-devices#271: only a run on main can save a cache that every pull request restores.
    const on = /^on:\n((?: {2}.*\n|\n)+?)(?=\S)/m.exec(workflow)?.[1] ?? '';
    const blockOf = (event: string) => new RegExp(`\n {2}${event}:\n((?: {4}.+\n)+)`).exec(`\n${on}`)?.[1] ?? '';
    const pathsOf = (block: string) => [...block.matchAll(/ {6}- '(.+)'/g)].map((match) => match[1]);
    expect(blockOf('push')).toMatch(/^ {4}branches: \[main\]\n/);
    expect(pathsOf(blockOf('push'))).toEqual(pathsOf(blockOf('pull_request')));
    expect(pathsOf(blockOf('push'))).toHaveLength(4);
  });

  it('runs a round when the phone library changes, not only the research around it', () => {
    // The library moved from research/devices to src/devices (shyden-labs/playwright-devices#54); the paths stayed behind.
    const paths = /\n {4}paths:\n((?: {6}- .+\n)+)/.exec(workflow)?.[1] ?? '';
    expect([...paths.matchAll(/- '(.+)'/g)].map((match) => match[1])).toEqual([
      'src/devices/**',
      'research/devices/**',
      'playwright.devices.config.ts',
      '.github/workflows/devices-sim.yml',
    ]);
  });
});

describe('devices-sim.yml WebDriverAgent build', () => {
  // Rounds 47541555359 to 50498992788: 4 to 13 minutes a job to build the same WebDriverAgent, and one job cancelled at
  // its 40-minute limit with its journey passed (shyden-labs/playwright-devices#38).
  const steps = stepsOf(workflow);
  const at = (text: string) => steps.findIndex((step) => step.includes(text));
  const FOLDERS = ['~/Library/Caches/playwright-devices/wda-sim/src', '~/Library/Caches/playwright-devices/wda-sim/derived-sim'];

  it('restores the build before setting the simulator up, and saves a new one straight after, whatever the journey does', () => {
    expect(at('actions/cache/restore@')).toBeGreaterThan(-1);
    expect(at('actions/cache/restore@')).toBeLessThan(at('zsh research/devices/ci/setup-ios-sim.zsh'));
    expect(at('actions/cache/save@')).toBeGreaterThan(at('zsh research/devices/ci/setup-ios-sim.zsh'));
    expect(at('actions/cache/save@')).toBeLessThan(at('run-journey.zsh'));
    expect(steps[at('actions/cache/save@')]).toContain("if: steps.wda-cache.outputs.cache-hit != 'true'");
  });

  it.each(['actions/cache/restore@', 'actions/cache/save@'])('%s holds the build alone, never a round’s logs', (action) => {
    const step = steps[at(action)] ?? '';
    const paths = /path: \|\n((?: {12}.+\n)+)/.exec(step)?.[1]?.trim().split(/\n\s+/);
    expect(paths).toEqual(FOLDERS);
  });

  it('names the Xcode, and the script that pins the version and signs it, in the key', () => {
    const key = 'key: wda-sim-xcode-27.2-${{ runner.arch }}-${{ steps.wda-key.outputs.hash }}';
    expect(steps[at('actions/cache/restore@')]).toContain(key);
    expect(steps[at('actions/cache/save@')]).toContain(key);
  });

  it("hashes that script in a step of its own, as GitHub's hashFiles did not finish within its 120 s on a loaded runner", () => {
    // Rounds 51905479129 and 51908660317: the iPhone 18 Pro job failed at "hashFiles('research/devices/ci/setup-ios-sim.zsh')
    // couldn't finish within 120 seconds" before anything of ours ran (shyden-labs/playwright-devices#38).
    expect(workflow).not.toContain('hashFiles(');
    const hash = steps[at('- id: wda-key')] ?? '';
    expect(at('- id: wda-key')).toBeLessThan(at('actions/cache/restore@'));
    expect(hash).toContain('shasum -a 256 research/devices/ci/setup-ios-sim.zsh');
    expect(hash).toContain('>> "$GITHUB_OUTPUT"');
    expect(hash).toMatch(/timeout-minutes: \d+/);
  });

  it('hashes it before the simulator boots, while the runner is still idle', () => {
    // Round 51911189799: once the simulator had booted, shasum of that one script took 24 s on the Duo's runner and
    // ran past its minute on the Pro's (shyden-labs/playwright-devices#38: load 200 to 550 on 3 CPUs after boot).
    expect(at('- id: wda-key')).toBeLessThan(at('xcrun simctl boot'));
  });

  it('builds nothing when the build was restored', () => {
    const script = readFileSync('research/devices/ci/setup-ios-sim.zsh', 'utf8');
    expect(script).toMatch(/^if \[\[ -n \$\{runner\[1\]:-\} \]\]; then\n {2}print "[^"]*restored[^"]*"\nelse\n {2}build_wda\nfi$/m);
    expect(script.indexOf('xcodebuild build-for-testing')).toBeLessThan(script.indexOf('build_wda\nfi'));
  });
});

describe('devices-sim.yml step limits', () => {
  // Round 51808565551 (febf36e): the iPhone 18 Pro's journey ran on until the job's 40-minute limit, GitHub
  // cancelled the job, and a cancelled job keeps neither its log nor its evidence (HTTP 404, no artifact). A step
  // that reaches its own limit fails instead, so the always() evidence steps after it still run.
  const jobs = Object.fromEntries(
    workflow
      .split(/\n(?= {2}[a-z-]+:\n)/)
      .slice(1)
      .map((text) => [/^ {2}([a-z-]+):/.exec(text)?.[1] ?? '', text]),
  );
  const minutesOf = (text: string) => Number(/\btimeout-minutes: (\d+)/.exec(text)?.[1]);
  /** Steps that drive a device, and so can hang until the job's limit. */
  const driving = (text: string) =>
    stepsOf(text).filter((step) => step.includes('run-journey.zsh') || step.includes('reactivecircus/android-emulator-runner@'));

  it.each(['ios-sim', 'android-emulator'])('%s gives every step that drives a device its own limit', (job) => {
    const steps = driving(jobs[job] ?? '');
    expect(steps.length).toBeGreaterThan(0);
    for (const step of steps) expect(minutesOf(step), step).toBeGreaterThan(0);
  });

  it('gives the iPhone setup step its own limit, so a stalled WebDriverAgent build fails there and the evidence steps still run', () => {
    // Round 52637044141 (db8eaab): the iPhone 18 Pro's setup-ios-sim.zsh ran 58 minutes with no limit of its own, the
    // job was cancelled at its 62-minute limit and GitHub kept no log of it (shyden-labs/playwright-devices#38).
    // Setups that passed took 5 s (cache hit) to 7 min; a WebDriverAgent build takes 4 to 13 minutes.
    const setup = stepsOf(jobs['ios-sim'] ?? '').find((step) => step.includes('run: zsh research/devices/ci/setup-ios-sim.zsh'));
    expect(setup).toBeDefined();
    expect(minutesOf(setup ?? '')).toBeGreaterThanOrEqual(15);
    expect(minutesOf(setup ?? '')).toBeLessThanOrEqual(20);
  });

  it.each(['ios-sim', 'android-emulator'])(
    '%s leaves at least 8 minutes of its job limit for setup and the evidence, whatever every limited step uses',
    (job) => {
      const text = jobs[job] ?? '';
      const limited = stepsOf(text).reduce((sum, step) => sum + (minutesOf(step) || 0), 0);
      expect(limited).toBeLessThanOrEqual(minutesOf(text) - 8);
    },
  );
});

describe('devices-sim.yml journey evidence', () => {
  const minutesOf = (text: string) => Number(/\btimeout-minutes: (\d+)/.exec(text)?.[1]);
  // Round 51815627784 (30b4f0c): the iPhone 18 Pro journey failed in 6.4 min, then the probes overran their limits,
  // copying the evidence took 7 min, and the job was cancelled mid-upload: nothing of the journey was kept.
  const steps = stepsOf(workflow.split(/\n(?= {2}android-emulator:\n)/)[0] ?? '');
  const journey = steps.findIndex((step) => step.includes('run-journey.zsh') && !/PROBE:|DEVICE_SPEC:/.test(step));
  const upload = steps[journey + 2] ?? '';

  it('uploads the iPhone journey’s evidence straight after the journey, before any probe runs', () => {
    expect(journey).toBeGreaterThan(-1);
    expect(upload).toContain('actions/upload-artifact@');
    expect(upload).toMatch(/- if: always\(\)\n/);
    expect(upload).toContain('name: ios-sim-${{ matrix.device }}-journey');
  });

  it('gives every evidence upload of the iPhone job its own limit, so a hung upload leaves the rest of the job its time', () => {
    // Round 52383540334 (dc18076): the iPhone 18 Pro's journey upload started at 21:36:42 and never finished; the job
    // was cancelled at its 50-minute limit 18 minutes later, and nothing of the iPhone was kept.
    const uploads = steps.filter((step) => step.includes('actions/upload-artifact@'));
    expect(uploads.length).toBe(2);
    for (const step of uploads) expect(minutesOf(step), step).toBe(5);
  });

  it('gives the step that gathers the evidence its own limit, so a hung copy leaves the upload its time', () => {
    // Round 52394956351 (4d7f9cb): on the iPhone 18 Pro the copy into ci-evidence started at 22:46Z and never
    // finished, with only the job's limit above it; where it finished it took 1 to 2 s (rounds 52353855882,
    // 52376685885, 52394956351's Duo).
    const gather = steps.filter((step) => step.includes('mkdir -p ci-evidence'));
    expect(gather.length).toBe(1);
    expect(minutesOf(gather[0] ?? ''), gather[0]).toBe(2);
  });

  it('gives the iPhone journey room for the slowest start measured, plus the journey itself', () => {
    // Round 51823447624: on the Duo, bootstatus and addmedia took 11.7 min, WebDriverAgent 68 s, and the step's
    // 14-minute limit stopped the journey 33 s in (addmedia up to 12.5 min on shyden-labs/playwright-devices#38; the journey 1.8 min).
    expect(Number(/\btimeout-minutes: (\d+)/.exec(steps[journey] ?? '')?.[1])).toBeGreaterThanOrEqual(18);
  });

  it('keeps the journey step’s whole console in that evidence, failing the step when the journey fails', () => {
    // Round 51823447624: WebDriverAgent wrote nothing in 300 s, and what ran before it was only in the job log,
    // which a cancelled job loses.
    const step = steps[journey] ?? '';
    expect(step).toContain('shell: bash');
    expect(step).toContain(
      'run: zsh research/devices/run-journey.zsh ios-sim "$UDID" 2>&1 | tee "research/devices/evidence/ios-sim-$UDID-console.log"',
    );
  });

  it('saves the simulator’s own log of Safari, its web pages and crashes before that upload, within its own limit', () => {
    // Round 51828486102: the Duo journey lost Safari's page during the photo step, and nothing kept said why (the
    // Android job keeps logcat; the iPhone job kept no simulator log).
    const log = steps[journey + 1] ?? '';
    expect(log).toMatch(/- if: always\(\)\n/);
    expect(minutesOf(log)).toBeGreaterThan(0);
    expect(log).toContain('xcrun simctl spawn "$UDID" log show --last 25m --style compact');
    for (const process of ['MobileSafari', 'com.apple.WebKit.WebContent', 'webinspectord', 'ReportCrash'])
      expect(log).toContain(`process == "${process}"`);
    expect(log).toContain('> "research/devices/evidence/ios-sim-$UDID-simulator-log.txt"');
  });

  it.each([
    'research/devices/evidence/ios-sim-${{ steps.sim.outputs.udid }}-*',
    'test-results/',
    '~/Library/Caches/playwright-devices/wda-sim/logs-sim/',
    '~/Library/Logs/DiagnosticReports/',
  ])('keeps %s', (path) => {
    expect(upload).toContain(`            ${path}\n`);
  });
});

describe('devices-sim.yml saved emulator', () => {
  // Shyden, 2026-12-26 (shyden-labs/playwright-devices#56): the CI emulator is kept saved with Google Play's updates
  // already in, and refreshed when they change. Play updated itself mid-route and took Chrome down in rounds
  // 50513679630 and 51823447624; the 300-second quiet wait missed updates that came 13 to 14 minutes after boot.
  // The way to save one is android-emulator-runner's README, "AVD snapshot caching" (v2.38.0).
  const steps = stepsOf(workflow.split(/\n(?= {2}android-emulator:\n)/)[1] ?? '');
  const runnerAt = steps
    .map((step, index) => (step.includes('reactivecircus/android-emulator-runner@') ? index : -1))
    .filter((index) => index > -1);
  const [primeAt = -1, routesAt = -1] = runnerAt;
  // shyden-labs/playwright-devices#271 (Shyden, 2026-12-30, "Free: artifacts"): the two 7 to 8 GB copies outgrew the
  // 10 GB Actions cache, so each is kept as a workflow artifact instead, which the cache's limit does not count.
  const findAt = steps.findIndex((step) => step.includes('- id: avd-find\n'));
  const restoreAt = steps.findIndex((step) => /uses: actions\/download-artifact@v\d/.test(step));
  const saveAt = steps.findIndex((step) => /uses: actions\/upload-artifact@v\d/.test(step) && step.includes('.android/avd'));
  const NAME = 'avd-${{ matrix.profile }}';
  const job = workflow.split(/\n(?= {2}android-emulator:\n)/)[1]?.split(/\n(?= {2}[a-z-]+:\n)/)[0] ?? '';
  const pathsOf = (step: string) => /path: \|\n((?: {12}.+\n)+)/.exec(step)?.[1]?.trim().split(/\n\s+/);

  it('finds the newest saved emulator of its profile, from a run on main of this repository alone', () => {
    // A fork's pull request may name its branch main, but its run's head repository is the fork.
    expect(findAt).toBeGreaterThan(-1);
    const find = steps[findAt] ?? '';
    expect(find).toContain('gh api "repos/$GH_REPO/actions/artifacts?name=avd-$PROFILE&per_page=100"');
    expect(find).toContain('.workflow_run.head_branch == "main"');
    expect(find).toContain('.workflow_run.head_repository_id == .workflow_run.repository_id');
    expect(find).toContain('(.expired | not)');
    expect(find).toContain('sort_by(.created_at)');
    expect(find).toContain('>> "$GITHUB_OUTPUT"');
    expect(find).toContain('PROFILE: ${{ matrix.profile }}');
    expect(find).toContain('GH_TOKEN: ${{ github.token }}');
    expect(find).toContain('shell: bash');
  });

  it('downloads it before any emulator starts, only when one was found', () => {
    expect(restoreAt).toBeGreaterThan(findAt);
    expect(restoreAt).toBeLessThan(primeAt);
    const restore = steps[restoreAt] ?? '';
    expect(restore).toContain("if: steps.avd-find.outputs.run-id != ''");
    expect(restore).toContain(`name: ${NAME}\n`);
    expect(restore).toContain('run-id: ${{ steps.avd-find.outputs.run-id }}');
    expect(restore).toContain('github-token: ${{ github.token }}');
    expect(restore).toContain('path: ~/.android\n');
  });

  it('keeps no emulator in the Actions cache any more', () => {
    const cached = steps.filter((step) => /uses: actions\/cache(?:\/restore|\/save)?@v\d/.test(step));
    expect(cached.length).toBeGreaterThan(0);
    for (const step of cached) expect(step).not.toContain('.android');
  });

  it('may read the artifacts of other runs, and nothing more', () => {
    expect(job).toContain('\n    permissions:\n      contents: read\n      actions: read\n    steps:');
  });

  it('boots it first with snapshots kept, waiting for Play Store and Play services to update', () => {
    expect(runnerAt).toHaveLength(2);
    const prime = steps[primeAt] ?? '';
    expect(prime).toContain('id: prime');
    expect(prime).toContain('script: zsh research/devices/ci/prime-android-emulator.zsh emulator-5554');
    expect(prime).toContain('force-avd-creation: false');
    expect(prime).toContain('emulator-options: -no-window -gpu swiftshader_indirect -noaudio -no-boot-anim\n');
  });

  // shyden-labs/playwright-devices#271: a pull request's cache "cannot be restored by the base branch or other pull
  // requests targeting that base branch", while every run can restore the default branch's (GitHub's "Dependency
  // caching reference"). Saved from each pull request, two 6.8 GB copies per ref outgrew the 10 GB store and were
  // evicted; saved from main alone, one copy per profile serves every pull request.
  it('saves a new copy, under the restored paths, only from main and only when that boot found something to update', () => {
    expect(saveAt).toBeGreaterThan(primeAt);
    expect(saveAt).toBeLessThan(routesAt);
    const save = steps[saveAt] ?? '';
    expect(save).toContain("if: steps.prime.outputs.refresh == 'true' && github.event_name == 'push' && github.ref == 'refs/heads/main'");
    expect(pathsOf(save)).toEqual(['~/.android/avd/*', '~/.android/adb*']);
    expect(save).toContain(`name: ${NAME}\n`);
    // .android is a hidden folder, which upload-artifact leaves out unless told (its README, "Uploading hidden files").
    expect(save).toContain('include-hidden-files: true');
    expect(save).toContain('if-no-files-found: error');
    expect(save).toContain('retention-days: 90');
    // Level 1 is zlib's fastest; a disk image's empty blocks still shrink.
    expect(save).toContain('compression-level: 1');
  });

  it('runs the routes on the saved emulator, keeping nothing they change', () => {
    const routes = steps[routesAt] ?? '';
    expect(routes).toContain('script: zsh research/devices/ci/run-android-emulator.zsh emulator-5554');
    expect(routes).toContain('force-avd-creation: false');
    expect(routes).toContain('emulator-options: -no-snapshot-save -no-window -gpu swiftshader_indirect -noaudio -no-boot-anim\n');
  });
});

describe('devices-sim.yml call timing', () => {
  // shyden-labs/playwright-devices#55: round 51885507603's Duo paused 63 s with no log saying whether WebDriverAgent
  // or the page held it. Node's util.debuglog switch for the library's WebDriverAgent calls, and Playwright's own
  // DEBUG=pw:api for the page's, put each call's time in the journey's console.
  const steps = stepsOf(workflow.split(/\n(?= {2}android-emulator:\n)/)[0] ?? '');
  const journey = steps.find((step) => step.includes('run-journey.zsh') && !/PROBE:|DEVICE_SPEC:/.test(step)) ?? '';

  it('logs every WebDriverAgent call and page call of the iPhone journey, with times', () => {
    expect(journey).toMatch(/\n\s+NODE_DEBUG: playwright-devices\n/);
    expect(journey).toMatch(/\n\s+DEBUG: pw:api\n/);
  });
});

describe('devices-sim.yml emulator prime limit', () => {
  // shyden-labs/playwright-devices#241: the prime waits up to its own ceiling for Play's updates, then up to the quiet
  // wait's ceiling; a step limit below the two together would cancel the job in silence instead of failing it by name.
  const ceilingOf = (path: string) => Number(/^CEILING_S=(\d+)$/m.exec(readFileSync(path, 'utf8'))?.[1]);
  const prime = stepsOf(workflow).find((step) => step.includes('id: prime')) ?? '';
  const job = workflow.split(/\n(?= {2}android-emulator:\n)/)[1] ?? '';

  it("gives the prime step more time than its two waits' ceilings together, and the job more than its steps", () => {
    const waits = ceilingOf('research/devices/ci/prime-android-emulator.zsh') + ceilingOf('research/devices/ci/wait-for-play-updates.zsh');
    expect(waits).toBe(2400);
    const primeMinutes = Number(/\btimeout-minutes: (\d+)/.exec(prime)?.[1]);
    expect(primeMinutes * 60).toBeGreaterThan(waits);
    // The probe for the deferred update job (shyden-labs/playwright-devices#241 AC3) can run past the first ceiling:
    // route 1's wait, route 3's wait for hygiene and its own wait, then for Chrome and WebView each a page load and a
    // wait after the tap.
    const script = readFileSync('research/devices/ci/prime-android-emulator.zsh', 'utf8');
    const probeWait = Number(/^PROBE_WAIT_S=(\d+)$/m.exec(script)?.[1]);
    const hygieneWait = Number(/^PROBE_HYGIENE_S=(\d+)$/m.exec(script)?.[1]);
    expect(probeWait).toBe(120);
    expect(hygieneWait).toBe(60);
    expect(primeMinutes * 60).toBeGreaterThan(waits + 4 * probeWait + hygieneWait + 2 * 15);
    const stepMinutes = [...job.matchAll(/\n {8}timeout-minutes: (\d+)/g)].reduce((sum, match) => sum + Number(match[1]), 0);
    expect(Number(/\n {4}timeout-minutes: (\d+)/.exec(job)?.[1])).toBeGreaterThan(stepMinutes);
  });
});

describe('devices-sim.yml cache budget', () => {
  // shyden-labs/playwright-devices#271 AC1: GitHub's free Actions cache holds 10 GB per repository and evicts the least
  // recently used entries beyond that ("Dependency caching reference", usage limits and eviction policy). Each size
  // below is what actions/cache uploaded for exactly those paths ("Sent N of N"), in the round named.
  const STORE = 10_000_000_000;
  // The pull-request workflow's browsers (418 MB) and setup-node's caches, read with `gh cache list`, 2026-12-30.
  const OTHER_CACHES = 500_000_000;
  const MEASURED: Record<string, { paths: string[]; bytes: Record<string, number>; round: string }> = {
    'android-sdk-36-google_apis_playstore-x86_64-': {
      paths: ['/usr/local/lib/android/sdk/system-images/android-36/google_apis_playstore/x86_64', '/usr/local/lib/android/sdk/emulator'],
      bytes: { all: 2_268_800_750 },
      round: '52663311705',
    },
    'wda-sim-xcode-27.2-': {
      paths: ['~/Library/Caches/playwright-devices/wda-sim/src', '~/Library/Caches/playwright-devices/wda-sim/derived-sim'],
      bytes: { all: 45_110_015 },
      round: '50513679630',
    },
  };
  const pathsOf = (step: string) => /path: \|\n((?: {12}.+\n)+)/.exec(step)?.[1]?.trim().split(/\n\s+/);
  const saves = stepsOf(workflow).filter((step) => /uses: actions\/cache(?:\/save)?@v\d/.test(step));
  const prefixOf = (step: string) => /key: ([^$\n]+)/.exec(step)?.[1] ?? '';
  const profiles =
    /profile: \[([^\]]+)\]/
      .exec(workflow)?.[1]
      ?.split(',')
      .map((p) => p.trim().replace(/'/g, '')) ?? [];

  it('has a measured size for every cache it saves, taken with exactly the paths it saves', () => {
    expect(saves.length).toBeGreaterThan(0);
    for (const step of saves) {
      const measured = MEASURED[prefixOf(step)];
      expect(measured, prefixOf(step)).toBeDefined();
      expect(pathsOf(step)).toEqual(measured?.paths);
    }
  });

  it("keeps every cache it saves, together, under the repository's 10 GB, with room for the other workflows' caches", () => {
    const total = saves
      .map((step) => MEASURED[prefixOf(step)])
      .reduce((sum, measured) => {
        const bytes = measured?.bytes ?? {};
        const perProfile = profiles.every((profile) => profile in bytes);
        return sum + (perProfile ? profiles.reduce((s, profile) => s + (bytes[profile] ?? 0), 0) : (bytes.all ?? 0));
      }, 0);
    expect(total + OTHER_CACHES).toBeLessThan(STORE);
  });
});

describe('devices-sim.yml old emulator copies', () => {
  // shyden-labs/playwright-devices#271: each save on main is a new artifact, kept 90 days, so the copies before it would
  // stay stored; only the newest is ever downloaded.
  const jobOf = (name: string) => new RegExp(`\\n {2}${name}:\\n((?: {4}.*\\n|\\n)+)`).exec(workflow)?.[1] ?? '';
  const prune = jobOf('prune-saved-emulators');
  const profiles =
    /profile: \[([^\]]+)\]/
      .exec(workflow)?.[1]
      ?.split(',')
      .map((p) => p.trim().replace(/'/g, '')) ?? [];

  it('are deleted by a job of their own, only on main, once the emulator jobs have saved, whatever they ended with', () => {
    expect(prune).toMatch(/^ {4}needs: android-emulator\n/);
    expect(prune).toContain("    if: always() && github.event_name == 'push' && github.ref == 'refs/heads/main'\n");
  });

  it('is the only job that may delete artifacts, and it checks nothing out', () => {
    expect(prune).toContain('    permissions:\n      actions: write\n    steps:');
    expect(prune).not.toContain('actions/checkout@');
    expect(workflow.match(/actions: write/g)).toHaveLength(1);
  });

  it("keeps each profile's newest copy from main and deletes every other", () => {
    expect(profiles).toEqual(['pixel_9', 'pixel_tablet']);
    expect(prune).toContain(`for profile in ${profiles.join(' ')}; do`);
    expect(prune).toContain('gh api --paginate "repos/$GH_REPO/actions/artifacts?name=avd-$profile&per_page=100"');
    expect(prune).toContain('.workflow_run.head_branch == "main"');
    expect(prune).toContain('.workflow_run.head_repository_id == .workflow_run.repository_id');
    expect(prune).toContain('gh api -X DELETE "repos/$GH_REPO/actions/artifacts/$id"');
    expect(prune).toContain('GH_TOKEN: ${{ github.token }}');
    expect(prune).not.toContain('gh cache');
  });
});
