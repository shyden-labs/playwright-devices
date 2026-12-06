import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { withoutYamlComments, yamlBlock } from './source-text.ts';

/**
 * The smoke test after every publish (shyden-labs/playwright-devices#114; Shyden's rule of 2026-11-30:
 * "the smoke test happens after the deploy is completed to ensure that it is healthy"). For this package
 * the deploy is `npm publish`, so the `smoke` job installs the exact version just published, from the
 * registry, in an empty folder, and checks what a project uses: each export, each command, and a
 * manifest with no install script.
 */
const workflow = withoutYamlComments(readFileSync('.github/workflows/publish.yml', 'utf8'));
const jobs = yamlBlock(workflow, 'jobs');
const smoke = yamlBlock(jobs, 'smoke', '  ');
const steps = smoke.split(/\n(?= {6}- )/).slice(1);
const named = (name: string) => {
  const step = steps.find((each) => each.startsWith(`      - name: ${name}\n`));
  expect(step, `a step named "${name}"`).toBeDefined();
  return step ?? '';
};

const ENTRIES = {
  '@shyden-labs/playwright-devices': ['checkOneSuite', 'fromRepo', 'repoFolder', 'testsByTarget'],
  '@shyden-labs/playwright-devices/assertion-counter': ['AssertionCounter'],
  '@shyden-labs/playwright-devices/desktop': ['DESKTOP_BROWSERS', 'desktopGroup', 'desktopProjects'],
  '@shyden-labs/playwright-devices/phones': [
    'DEFAULT_PHONE_FILES',
    'PHONE_PROJECTS',
    'expect',
    'lanBaseURL',
    'phoneGroup',
    'phoneProjects',
    'test',
  ],
} as const;

describe('publish.yml smoke job', () => {
  it('runs only after publish succeeds, reading the repository and nothing else', () => {
    expect(jobs.split('\n').filter((line) => /^ {2}\S/.test(line))).toEqual(['  build:', '  publish:', '  smoke:']);
    expect(smoke).toMatch(/^ {4}needs: publish$/m);
    expect(yamlBlock(smoke, 'permissions', '    ')).toBe('    permissions:\n      contents: read');
    expect(smoke).not.toMatch(/environment:|secrets\.|id-token/);
  });

  it('checks out only the Node pin, and runs on that Node', () => {
    const checkout = steps.find((step) => step.includes('uses: actions/checkout@')) ?? '';
    expect(checkout).toMatch(/^ {10}sparse-checkout: docker\/node\/Dockerfile$/m);
    expect(steps.join('\n')).toContain(`version=$(sed -nE 's/^FROM node:([0-9]+\\.[0-9]+\\.[0-9]+)$/\\1/p' docker/node/Dockerfile)`);
    expect(steps.find((step) => step.includes('uses: actions/setup-node@'))).toMatch(
      /node-version: \$\{\{ steps\.node\.outputs\.version \}\}/,
    );
  });

  it('takes the version from the release tag', () => {
    expect(smoke).toMatch(/^ {6}TAG: \$\{\{ github\.event\.release\.tag_name \}\}$/m);
    expect(smoke).toContain('version=${TAG#v}');
  });

  it('waits for that exact version on npm up to a stated ceiling, failing with the version and the wait', () => {
    const wait = named('The published version is on npm');
    expect(wait).toContain('npm view "$PACKAGE@$version" version');
    expect(wait).toMatch(/CEILING_S=\d+/);
    expect(wait).toContain('::error::$PACKAGE@$version was not on the registry after ${CEILING_S} s');
  });

  it('installs that exact version, never a tag, in an empty folder outside the checkout', () => {
    const install = named('Install the published version in an empty folder');
    expect(install).toContain('mkdir "$RUNNER_TEMP/smoke"');
    expect(install).not.toMatch(/@latest|@next/);
  });

  // SonarCloud githubactions:S6505 and S8543 on PR shyden-labs/playwright-devices#139: no install script
  // runs, and the install comes from a lockfile. The exact version is pinned in the manifest, a lockfile
  // is resolved from it without running anything, and `npm ci` installs from that lockfile.
  it('pins the exact version, resolves a lockfile without scripts, then installs from it with npm ci', () => {
    const install = named('Install the published version in an empty folder');
    const steps = [
      'npm pkg set "dependencies.$PACKAGE=$version"',
      'npm install --package-lock-only --ignore-scripts',
      'npm ci --ignore-scripts',
    ];
    const at = steps.map((step) => install.indexOf(step));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect(at).toEqual([...at].sort((x, y) => x - y));
    expect(install).not.toContain('npm install "$PACKAGE@$version"');
  });

  for (const [entry, exports] of Object.entries(ENTRIES)) {
    it(`imports ${entry} and finds ${exports.join(', ')}`, () => {
      const step = named(`Import ${entry}`);
      expect(step).toContain(`import('${entry}')`);
      expect(step).toContain(`[${exports.map((name) => `'${name}'`).join(', ')}]`);
      expect(step).toContain('working-directory: ${{ runner.temp }}/smoke');
    });
  }

  it('runs each command with no arguments and reads its usage line and exit code', () => {
    const playwrightDevices = named('The playwright-devices command answers');
    expect(playwrightDevices).toContain('npx --no-install playwright-devices');
    expect(playwrightDevices).toContain('usage: playwright-devices');
    expect(playwrightDevices).toContain('test "$code" = 2');
    const oneSuite = named('The one-suite command answers');
    expect(oneSuite).toContain('npx --no-install one-suite');
    expect(oneSuite).toContain('usage: one-suite');
    expect(oneSuite).toContain('test "$code" = 1');
  });

  it('fails when the installed manifest still has a prepare script', () => {
    const manifest = named('The installed manifest has no prepare script');
    expect(manifest).toContain('node_modules/@shyden-labs/playwright-devices/package.json');
    expect(manifest).toContain('scripts?.prepare');
  });
});

describe('the name "smoke"', () => {
  it('belongs to the post-publish job alone: no other workflow, script, test or package.json script uses it', () => {
    const files = [
      ...readdirSync('.github/workflows').map((name) => `.github/workflows/${name}`),
      ...readdirSync('scripts').map((name) => `scripts/${name}`),
      ...readdirSync('tests/unit').map((name) => `tests/unit/${name}`),
    ].filter(
      // The job itself, the two tests of publish.yml that name it, and its exemption from the two install
      // guards with their tests (Shyden's ruling 2026-12-06, shyden-labs/playwright-devices#114).
      (file) =>
        ![
          '.github/workflows/publish.yml',
          'tests/unit/publish-smoke.test.ts',
          'tests/unit/publish-workflow.test.ts',
          'tests/unit/post-publish-smoke-exemption.ts',
          'tests/unit/post-publish-smoke-exemption.test.ts',
          'tests/unit/npm-ci.test.ts',
          'tests/unit/install-script-approvals.test.ts',
        ].includes(file),
    );
    const named = files.filter((file) => /smoke/i.test(file) || /smoke/i.test(readFileSync(file, 'utf8')));
    expect(named).toEqual([]);
    const scripts = Object.keys((JSON.parse(readFileSync('package.json', 'utf8')) as { scripts: Record<string, string> }).scripts);
    expect(scripts.filter((name) => /smoke/i.test(name))).toEqual([]);
    const outside = workflow.replace(smoke, '');
    expect(outside).not.toMatch(/smoke/i);
  });
});
