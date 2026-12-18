import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * CI's one exact Node version is docker/node/Dockerfile's `FROM node:<major>.<minor>.<patch>`, which Dependabot
 * bumps. It must carry 26.15.0's security fixes, so it is never older than 26.15.1, the newest release when they
 * were taken (shyden-labs/playwright-devices#150). A newer version from Dependabot passes.
 */
const MINIMUM = [26, 15, 1] as const;

function pinned(dockerfile: string): number[] {
  const match = /^FROM node:(\d+)\.(\d+)\.(\d+)$/m.exec(dockerfile);
  if (match === null) throw new Error('docker/node/Dockerfile has no line FROM node:<major>.<minor>.<patch>');
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** Negative when `a` is older than `b`, zero when equal, positive when newer. */
function compare(a: readonly number[], b: readonly number[]): number {
  const index = a.findIndex((part, i) => part !== b[i]);
  return index === -1 ? 0 : (a[index] ?? 0) - (b[index] ?? 0);
}

describe("CI's Node pin", () => {
  it('names an exact version no older than 26.15.1, carrying 26.15.0 security fixes', () => {
    const version = pinned(readFileSync('docker/node/Dockerfile', 'utf8'));
    expect(compare(version, MINIMUM), `pinned ${version.join('.')}`).toBeGreaterThanOrEqual(0);
  });

  it('reads the version from the FROM line and compares it part by part', () => {
    expect(pinned('FROM node:26.15.1\nUSER node\n')).toEqual([26, 15, 1]);
    expect(() => pinned('FROM node:26\n')).toThrow('no line FROM node:<major>.<minor>.<patch>');
    expect(compare([26, 15, 1], MINIMUM)).toBe(0);
    expect(compare([26, 16, 0], MINIMUM)).toBeGreaterThan(0);
    expect(compare([27, 0, 0], MINIMUM)).toBeGreaterThan(0);
    expect(compare([26, 13, 1], MINIMUM)).toBeLessThan(0);
    expect(compare([26, 15, 0], MINIMUM)).toBeLessThan(0);
  });
});
