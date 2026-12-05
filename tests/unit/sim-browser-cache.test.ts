import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { withoutYamlComments, yamlBlock } from './source-text.ts';

/**
 * The simulator and emulator jobs install Chromium's headless shell before the journey
 * (shyden-labs/playwright-devices#38). Since shyden-labs/playwright-devices#68 the `page` fixture in
 * src/devices/phones.ts builds on Playwright's own `page`, and Playwright's fixtures name what they need
 * up front, so every phone test launches a desktop browser even though it drives the phone's.
 * Round 46856125106 failed 18 tests with "browserType.launch: Executable doesn't exist ...
 * chromium_headless_shell". The shell comes from GitHub's cache, keyed on the playwright-core version
 * in the lockfile (Shyden's rule of 2026-11-26), under its own key so desktop-e2e's full set of browsers
 * is never saved under the same name.
 */
const sim = withoutYamlComments(readFileSync('.github/workflows/devices-sim.yml', 'utf8'));
const jobs = yamlBlock(sim, 'jobs');

const cases = [
  { job: 'ios-sim', folder: '~/Library/Caches/ms-playwright' },
  { job: 'android-emulator', folder: '~/.cache/ms-playwright' },
] as const;

for (const { job: name, folder } of cases) {
  describe(`devices-sim.yml ${name}: Chromium's headless shell comes from the cache before the journey`, () => {
    const job = yamlBlock(jobs, name, '  ');
    const steps = job.split(/\n(?= {6}- )/).slice(1);
    const indexOf = (pattern: RegExp) => steps.findIndex((step) => pattern.test(step));
    const version = indexOf(/^ {6}- id: playwright$/m);
    const cache = indexOf(/^ {10}path: .*ms-playwright$/m);
    const install = indexOf(/run: node_modules\/\.bin\/playwright install --with-deps --only-shell chromium$/m);
    const journey = indexOf(/run-journey\.zsh|run-android-emulator\.zsh/);

    it('reads the playwright-core version from the lockfile, failing when it is missing', () => {
      expect(version).toBeGreaterThanOrEqual(0);
      expect(steps[version]).toContain(`packages['node_modules/playwright-core'].version`);
      expect(steps[version]).toContain('test -n "$version"');
      expect(steps[version]).toContain('echo "version=$version" >> "$GITHUB_OUTPUT"');
    });

    it(`restores ${folder}, keyed on that version under the shell's own name, the system and the architecture`, () => {
      expect(cache).toBeGreaterThanOrEqual(0);
      expect(steps[cache]).toMatch(/uses: actions\/cache@[0-9a-f]{40}$/m);
      expect(steps[cache]).toContain(`          path: ${folder}\n`);
      expect(steps[cache]).toMatch(
        /^ {10}key: playwright-shell-\$\{\{ steps\.playwright\.outputs\.version \}\}-\$\{\{ runner\.os \}\}-\$\{\{ runner\.arch \}\}$/m,
      );
      expect(steps[cache]).not.toMatch(/restore-keys/);
    });

    it('reads the version, restores, installs the shell, then runs the journey, in that order', () => {
      expect(install).toBeGreaterThanOrEqual(0);
      expect(journey).toBeGreaterThanOrEqual(0);
      expect(version).toBeLessThan(cache);
      expect(cache).toBeLessThan(install);
      expect(install).toBeLessThan(journey);
    });

    it('holds no secret, so nothing it restores reaches a token', () => {
      expect(job).not.toMatch(/secrets\./);
    });
  });
}
