/**
 * A test that hangs is stopped by its CI step's time limit, and a stopped run writes no report, so the
 * log must already name the test and the step it hung on (shyden-labs/playwright-devices#247).
 * Playwright's list reporter prints neither off a terminal, so this reporter writes a line as each
 * begins.
 */
import { readFileSync } from 'node:fs';
import type { TestCase, TestResult, TestStep } from '@playwright/test/reporter';
import { describe, expect, it, vi } from 'vitest';
import desktopConfig from '../../playwright.config.ts';
import devicesConfig from '../../playwright.devices.config.ts';
import { StartedLines } from '../../src/one-suite/started-lines.ts';

const result = {} as TestResult;

function aTest(path: readonly string[]): TestCase {
  return { titlePath: () => [...path] } as unknown as TestCase;
}

function aStep(category: string, path: readonly string[]): TestStep {
  return { category, titlePath: () => [...path] } as unknown as TestStep;
}

function reporter(): { written: string[]; lines: StartedLines } {
  const written: string[] = [];
  return { written, lines: new StartedLines({ write: (line) => written.push(line) }) };
}

const JOURNEY = aTest(['', 'iphone', 'journey.spec.ts', 'the journey']);

describe('the started-lines reporter (shyden-labs/playwright-devices#247 AC1)', () => {
  it('writes a line naming each test as it begins, project and file included', () => {
    const { written, lines } = reporter();
    lines.onTestBegin(JOURNEY);
    expect(written).toEqual(['started: iphone › journey.spec.ts › the journey\n']);
  });

  it("writes a line naming each of the test's own steps as it begins, under its test", () => {
    const { written, lines } = reporter();
    lines.onStepBegin(JOURNEY, result, aStep('test.step', ['Settings', 'pick English']));
    expect(written).toEqual(['started step: iphone › journey.spec.ts › the journey › Settings › pick English\n']);
  });

  it.each(['pw:api', 'expect', 'hook', 'fixture', 'test.attach'])(
    'writes nothing for a %s step, only for the test’s own steps',
    (category) => {
      const { written, lines } = reporter();
      lines.onStepBegin(JOURNEY, result, aStep(category, ['click']));
      expect(written).toEqual([]);
    },
  );

  it('writes to standard output unless told otherwise', () => {
    const written = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      new StartedLines().onTestBegin(JOURNEY);
      expect(written).toHaveBeenCalledExactlyOnceWith('started: iphone › journey.spec.ts › the journey\n');
    } finally {
      written.mockRestore();
    }
  });

  it('says it prints to standard output, so Playwright keeps its own list reporter too', () => {
    expect(reporter().lines.printsToStdio()).toBe(true);
  });
});

describe('every Playwright config of this project runs it (shyden-labs/playwright-devices#247 AC2)', () => {
  it.each([
    ['desktop', desktopConfig],
    ['devices', devicesConfig],
  ])('the %s config', (_name, config) => {
    expect(config.reporter).toContainEqual(['./src/one-suite/started-lines.ts']);
  });
});

describe('the README (shyden-labs/playwright-devices#247 AC3)', () => {
  it('adds it in one config line', () => {
    expect(readFileSync('README.md', 'utf8')).toContain("reporter: [['list'], ['@shyden-labs/playwright-devices/started-lines']]");
  });
});
