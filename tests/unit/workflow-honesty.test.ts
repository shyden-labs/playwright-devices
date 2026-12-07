import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { withoutPinnedShas, withoutYamlComments } from './source-text.ts';
import { scanWithoutVerdict, swallowed, tokenGated } from './workflow-honesty.ts';

/**
 * A check is green only if it ran and passed (Shyden 2026-10-18: "don't pass
 * if it doesn't run"; issue shyden-labs/repo-template#27). No workflow swallows a failure, no step runs
 * only when the SonarCloud token is missing, and a scan is always followed by
 * the step that reads its verdict. Each form is planted below and watched red.
 */

const WORKFLOWS = '.github/workflows';
const files = readdirSync(WORKFLOWS)
  .filter((f) => /\.ya?ml$/.test(f))
  .sort();
const read = (f: string) => readFileSync(`${WORKFLOWS}/${f}`, 'utf8');

/**
 * Fork pull requests get no secrets, so no workflow naming an environment runs
 * on pull_request_target (global rule, Shyden 2026-11-13; moved here from the
 * removed deploy-dev test, shyden-labs/playwright-devices#9).
 */
const environmentOnPullRequestTarget = (text: string) =>
  withoutYamlComments(text).includes('pull_request_target') && /^\s+environment:/m.test(withoutYamlComments(text));

describe('every workflow', () => {
  it.each(files)('%s names no environment if it runs on pull_request_target', (file) => {
    expect(environmentOnPullRequestTarget(read(file))).toBe(false);
  });

  it('refuses a planted environment on pull_request_target, and nothing on a plain pull_request', () => {
    const job = '    environment: dev\n';
    expect(environmentOnPullRequestTarget(`on:\n  pull_request_target:\njobs:\n  a:\n${job}`)).toBe(true);
    expect(environmentOnPullRequestTarget(`on:\n  pull_request:\njobs:\n  a:\n${job}`)).toBe(false);
    expect(environmentOnPullRequestTarget(`# pull_request_target\non:\n  pull_request:\njobs:\n  a:\n${job}`)).toBe(false);
  });

  it('is judged', () => {
    expect(files).toEqual(['check-release-cut.yml', 'ci.yml', 'devices-sim.yml', 'publish.yml', 'sonarcloud.yml']);
  });

  it.each(files)('%s swallows no failure and gates no step on the token', (file) => {
    expect([...swallowed(file, read(file)), ...tokenGated(file, read(file))]).toEqual([]);
  });
});

describe('sonarcloud.yml', () => {
  it('fails first when the token is missing, naming the key and where it is set', () => {
    expect(withoutPinnedShas(withoutYamlComments(read('sonarcloud.yml')))).toContain(
      [
        '      - name: The SonarCloud token is set',
        '        env:',
        '          SONAR_TOKEN: ${{ secrets.SONAR_TOKEN }}',
        '        run: |',
        '          if [ -z "$SONAR_TOKEN" ]; then',
        '            echo "::error title=SONAR_TOKEN is missing::Set SONAR_TOKEN as an Actions secret, and as a Dependabot secret for Dependabot pull requests (docs/sonarcloud.md)."',
        '            exit 1',
        '          fi',
        '      - uses: actions/checkout@<sha>',
      ].join('\n'),
    );
  });

  it('scans, then reads the verdict of that scan', () => {
    const text = read('sonarcloud.yml');
    expect({ scans: text.includes('SonarSource/sonarqube-scan-action@'), problems: scanWithoutVerdict('sonarcloud.yml', text) }).toEqual({
      scans: true,
      problems: [],
    });
  });

  // Issue shyden-labs/repo-template#164: without these, the scanner judged tests/ and the config files as
  // uncovered source, failing the coverage gate of a fully covered pull request. This project runs SonarCloud's
  // new analysis scope, which ignores sonar.tests with a warning, so tests stay out by exclusion alone
  // (shyden-labs/playwright-devices#13). The e2e specs are tests too (shyden-labs/playwright-devices#17).
  it('keeps tests out of the scan and judges coverage only on what the unit suite measures', () => {
    const text = read('sonarcloud.yml');
    expect({
      ignoredSetting: text.includes('sonar.tests'),
      block: text.includes(
        [
          '            -Dsonar.javascript.lcov.reportPaths=coverage/lcov.info',
          '            -Dsonar.exclusions=tests/**,e2e/**',
          '            -Dsonar.coverage.exclusions=eslint.config.js,vitest.unit.config.ts',
        ].join('\n'),
      ),
    }).toEqual({ ignoredSetting: false, block: true });
  });
});

describe('the checks', () => {
  it.each([
    ['|| true on a test command', '      - run: npm run test:coverage || true'],
    ['|| exit 0 on a scan', '        run: sonar-scanner || exit 0'],
    ['|| : on a step', '        run: npm test || :'],
    ['continue-on-error', '        continue-on-error: true'],
  ])('names %s', (_kind, line) => {
    expect(swallowed('w.yml', `steps:\n${line}\n`)).toEqual([`w.yml:2 swallows a failure: ${line.trim()}`]);
  });

  it('reads a comment naming || true as nothing', () => {
    expect(swallowed('w.yml', 'steps:\n  # never write || true here\n')).toEqual([]);
  });

  it('names a step that runs only on an empty token', () => {
    expect(tokenGated('w.yml', "steps:\n      - if: env.SONAR_TOKEN == ''\n        run: echo skipped\n")).toEqual([
      "w.yml:2 gates a step on the token: - if: env.SONAR_TOKEN == ''",
    ]);
  });

  it('names a scan with no verdict step after it', () => {
    expect(scanWithoutVerdict('w.yml', 'steps:\n      - uses: SonarSource/sonarqube-scan-action@abc\n')).toEqual([
      'w.yml scans, but no step after it runs scripts/sonar-verdict.ts',
    ]);
  });

  it('names a verdict step that comes before the scan', () => {
    expect(
      scanWithoutVerdict(
        'w.yml',
        'steps:\n      - run: node scripts/sonar-verdict.ts x\n      - uses: SonarSource/sonarqube-scan-action@abc\n',
      ),
    ).toEqual(['w.yml scans, but no step after it runs scripts/sonar-verdict.ts']);
  });

  it('passes a workflow that does not scan', () => {
    expect(scanWithoutVerdict('w.yml', 'steps:\n      - run: npm ci\n')).toEqual([]);
  });
});

/** Each `- ` step of a workflow, as its text. */
const stepsOf = (text: string) => text.split(/\n(?=\s+- (?:if|run|uses|name|id|env):)/).slice(1);

describe('devices-sim.yml', () => {
  it('runs a journey only after its setup succeeded, never after a cancelled or failed setup', () => {
    // shyden-labs/playwright-devices#46: round 14 (run 44995686112) ran two journeys on always() after the
    // iPad mini's setup was cancelled; one failed after 5.6 min as if the device were ready.
    const journeys = stepsOf(read('devices-sim.yml')).filter((step) => step.includes('run-journey.zsh'));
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
    const devices = [...read('devices-sim.yml').matchAll(/- \{ device: '([^']+)'/g)].map((match) => match[1]);
    expect(devices).toEqual(['iPhone 18 Pro', 'iPhone Duo']);
  });
});

describe('devices-sim.yml simulator boot', () => {
  it('fails a hung simulator boot at its own limit, naming it, rather than leaving it to a silent cancel', () => {
    // shyden-labs/playwright-devices#46: run 45054025779's iPad Pro boot took 9.1 min (others 1.5-3.6 min),
    // then GitHub cancelled the job with no reason.
    const boot = stepsOf(read('devices-sim.yml')).find((step) => step.includes('xcrun simctl bootstatus'));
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
    // downloads; with no cache, a failed download fails fast (the action runs each sdkmanager install once).
    const steps = stepsOf(read('devices-sim.yml'));
    const cacheAt = steps.findIndex((step) => /- id: sdk-cache\n\s+uses: actions\/cache@[0-9a-f]{40} # v\d/.test(step));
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
});
