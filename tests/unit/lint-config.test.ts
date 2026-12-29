import { describe, it, expect, vi } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The lint and format settings (shyden-labs/playwright-devices#244): the rules every Shyden Labs project shares,
 * from @shyden-labs/eslint-config (shyden-labs/repo-template#391), with only this repository's ignores added.
 * The package loads typescript-eslint, about half a second of CPU, over a unit file's budget, so it is stood
 * in here; CI's lint step runs the real one over the whole tree.
 */

const SHARED = { name: '@shyden-labs/eslint-config (stand-in)' };
const shyden = vi.fn(() => [SHARED]);
vi.mock('@shyden-labs/eslint-config', () => ({ default: shyden }));

const { default: config } = await import('../../eslint.config.js');
// Read at import, where the config calls the package: read inside a test, the list was measured empty.
const sharedCalls = [...shyden.mock.calls];
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
  prettier?: unknown;
  devDependencies: Record<string, string>;
};

describe('eslint.config.js', () => {
  it("takes the shared package's rules, its types read from this repository's own folder", () => {
    expect(sharedCalls).toEqual([[{ tsconfigRootDir: ROOT }]]);
  });

  it("adds only this repository's ignores to the shared rules, and nothing else", () => {
    expect(config).toEqual([{ ignores: ['coverage/', 'dist/', 'node_modules/', 'test-results/', '.superpowers/'] }, SHARED]);
  });
});

describe('the lint and format packages', () => {
  it('are the shared package at 0.6.0, which brings @eslint/js and typescript-eslint itself', () => {
    const lint = Object.keys(manifest.devDependencies).filter((name) => /eslint/.test(name) && name !== 'eslint');
    expect([lint, manifest.devDependencies['@shyden-labs/eslint-config']]).toEqual([['@shyden-labs/eslint-config'], '0.6.0']);
  });

  it("format to the shared package's settings, with no settings file of this repository's own", () => {
    expect([manifest.prettier, existsSync(join(ROOT, '.prettierrc.json'))]).toEqual(['@shyden-labs/eslint-config/prettier', false]);
  });
});
