import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * Every update entry names the prefix of its pull requests' titles. Without it Dependabot guesses one from the
 * repository's recent commits: shyden-labs/playwright-devices#152 and shyden-labs/playwright-devices#153 came as a
 * bare "Bump ...", failed `checks / pr-title` and could not merge (shyden-labs/playwright-devices#184).
 */
const entries = readFileSync(new URL('../../.github/dependabot.yml', import.meta.url), 'utf8')
  .split(/^ {2}- package-ecosystem: /m)
  .slice(1);

describe("the titles of Dependabot's pull requests", () => {
  it('reads every update entry', () => {
    expect(entries.map((entry) => entry.split('\n')[0])).toEqual(["'npm'", "'github-actions'", "'docker'"]);
  });

  it.each(entries.map((entry) => [entry.split('\n')[0], entry]))('carry the chore prefix and a scope: %s', (_name, entry) => {
    expect(entry).toMatch(/^ {4}commit-message:\n {6}prefix: 'chore'\n {6}include: 'scope'$/m);
  });
});
