import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';

/**
 * A device's CI job fails when a journey or a probe it runs fails, the same on every platform (issue
 * shyden-labs/playwright-devices#102; Shyden 2026-11-29 chose "fail the job" by AskUserQuestion). The iOS job
 * runs each in its own workflow step, which fails the job; the Android script runs them in a loop, so no line
 * that runs one may swallow its exit.
 */
const CI = 'research/devices/ci';
const scripts = readdirSync(CI)
  .filter((f) => f.endsWith('.zsh'))
  .sort();

/** Lines that run a journey or probe and then throw its exit away. */
export const swallowedRuns = (text: string): string[] =>
  text
    .split('\n')
    .filter((line) => !line.trim().startsWith('#'))
    .filter((line) => line.includes('run-journey.zsh') && /\|\|\s*(true|:)\s*$/.test(line.trim()));

describe('the device CI scripts', () => {
  it.each(scripts)('%s fails when a journey or probe it runs fails', (file) => {
    expect(swallowedRuns(readFileSync(`${CI}/${file}`, 'utf8'))).toEqual([]);
  });

  it('refuses a planted run whose exit is swallowed, and allows one that records it', () => {
    expect(swallowedRuns('  zsh run-journey.zsh android $s $r || true\n')).toHaveLength(1);
    expect(swallowedRuns('  zsh run-journey.zsh android $s $r || :\n')).toHaveLength(1);
    expect(swallowedRuns('  zsh run-journey.zsh android $s $r || result=1\n')).toEqual([]);
    expect(swallowedRuns('# zsh run-journey.zsh android || true\n')).toEqual([]);
  });
});
