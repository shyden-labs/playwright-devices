import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { leaks, parseGroups } from './dependabot-groups.ts';

/**
 * This repository's CI as repo-template v0.6.0 asks a library to take it (shyden-labs/playwright-devices#216, shyden-labs/playwright-devices#231,
 * shyden-labs/playwright-devices#254; the release's "Do this when you take it": https://github.com/shyden-labs/repo-template/releases/tag/v0.6.0).
 */
const read = (path: string) => readFileSync(path, 'utf8');
const TEMPLATE = '8665e77c45a3bfc2f1b252b4ee02211a27b6b36e # v0.6.0';
const WORKFLOWS = ['daily.yml', 'pull-request.yml', 'release-library.yml', 'smoke.yml'];

/** `text` as a regular expression that matches it literally (MDN's escapeRegExp). */
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

/** One `  - package-ecosystem:` entry of dependabot.yml, as its text. */
const ecosystem = (name: string) =>
  read('.github/dependabot.yml')
    .split(/\n(?= {2}- package-ecosystem:)/)
    .find((entry) => entry.startsWith(`  - package-ecosystem: '${name}'`)) ?? '';

/** One job of pull-request.yml, as its text. */
const job = (name: string) =>
  read('.github/workflows/pull-request.yml')
    .split(/\n(?= {2}[a-z-]+:\n)/)
    .find((text) => text.startsWith(`  ${name}:\n`)) ?? '';

describe('repo-template release', () => {
  it.each(WORKFLOWS)('%s calls every template workflow at v0.6.0', (file) => {
    const calls = [...read(`.github/workflows/${file}`).matchAll(/uses: shyden-labs\/repo-template\/\S+@(.+)/g)];
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) expect(call[1]).toBe(TEMPLATE);
  });
});

describe('dependabot.yml', () => {
  it.each([
    ['npm', '@shyden-labs/*'],
    ['github-actions', 'shyden-labs/*'],
  ])('lets our own %s releases skip the cooldown (shyden-labs/repo-template#413, shyden-labs/repo-template#426)', (name, pattern) => {
    expect(ecosystem(name)).toMatch(
      new RegExp(`cooldown:\\n {6}default-days: 7\\n(?: {6}#.*\\n)*? {6}exclude:\\n {8}- '${escapeRegExp(pattern)}'\\n`),
    );
  });

  it('moves every template workflow in one pull request, which no other group can take', () => {
    // parseGroups reads neither comments nor quotes, which the file keeps.
    const plain = read('.github/dependabot.yml')
      .replace(/^\s*#.*\n/gm, '')
      .replaceAll("'", '');
    const actions = parseGroups(plain).find((entry) => entry.ecosystem === 'github-actions');
    expect(actions?.groups.find((group) => group.name === 'repo-template')?.patterns).toEqual(['shyden-labs/repo-template*']);
    expect(actions && leaks(actions)).toEqual([]);
  });
});

describe('pull-request.yml', () => {
  it('stops the checks on older commits when a push arrives, but not on a title edit (shyden-labs/repo-template#432)', () => {
    expect(job('checks')).toContain(
      [
        '    concurrency:',
        '      group: checks-${{ github.event.pull_request.number }}',
        "      cancel-in-progress: ${{ github.event.action == 'synchronize' }}",
      ].join('\n'),
    );
  });

  it.each([
    ['browsers', 'test:browsers', 'chromium chrome firefox msedge', undefined],
    ['browsers-webkit', 'test:browsers:webkit', 'webkit', 'macos-26-intel'],
  ])('%s runs the desktop suite with cached browsers (shyden-labs/repo-template#379)', (name, script, browsers, runner) => {
    const text = job(name);
    expect(text).toContain(`uses: shyden-labs/repo-template/.github/workflows/browsers.yml@${TEMPLATE}`);
    expect(text).toContain(`      script: ${script}\n`);
    expect(text).toContain(`      browsers: ${browsers}\n`);
    if (runner) expect(text).toContain(`      runner: ${runner}\n`);
    else expect(text).not.toContain('runner:');
  });
});

describe('package.json', () => {
  const scripts = (JSON.parse(read('package.json')) as { scripts: Record<string, string> }).scripts;

  it.each([
    ['test:browsers', 'playwright test --project chromium --project chrome --project firefox --project msedge'],
    ['test:browsers:webkit', 'playwright test --project webkit'],
  ])('%s runs the desktop suite', (name, command) => {
    expect(scripts[name]).toBe(command);
  });
});

describe('playwright.config.ts', () => {
  it('is the desktop suite, under the name browsers.yml reads its channels from', () => {
    // Round 51869282621: browsers.yml failed with "No playwright.config.{ts,mts,js,mjs,cjs}"; the desktop suite was
    // playwright.desktop.config.ts.
    const config = read('playwright.config.ts');
    expect(config).toContain("testMatch: ['e2e/desktop/**/*.spec.ts', 'research/devices/journey.spec.ts']");
    expect(config).toContain('projects: desktopProjects()');
  });

  it('stops the whole suite at 15 minutes, inside browsers.yml limit, so its reports are kept', () => {
    // repo-template v0.6.0 (shyden-labs/repo-template#500): the real-browser step's limit is 17 minutes. Read as
    // text: importing the config loads Playwright, which passed a unit test's second on a busy machine
    // (shyden-labs/playwright-devices#261).
    expect(read('playwright.config.ts')).toMatch(/^ {2}globalTimeout: 15 \* 60 \* 1000,$/m);
  });
});

describe('smoke.yml', () => {
  it('checks the version Shyden approved as npm serves it (shyden-labs/repo-template#440)', () => {
    const smoke = read('.github/workflows/smoke.yml');
    expect(smoke).toMatch(/on:\n {2}workflow_dispatch:\n {4}inputs:\n {6}version:\n/);
    expect(smoke).toContain('permissions: {}');
    expect(smoke).toContain(`uses: shyden-labs/repo-template/.github/workflows/smoke-library.yml@${TEMPLATE}`);
    expect(smoke).toContain("package: '@shyden-labs/playwright-devices'");
    expect(smoke).toContain('version: ${{ inputs.version }}');
  });
});
