/**
 * A Playwright reporter writing a line as each test and each of its own `test.step`s begins
 * (shyden-labs/playwright-devices#247). A test that hangs is stopped by its CI step's time limit, a
 * stopped run writes no report, and Playwright's list reporter prints neither line when its output is
 * not a terminal, as on CI (measured: pull-request run 52426075443, a piped run with list on printed
 * none), so these lines are what name the test and step that hung. Ported from Yawelo Idle's
 * (shyden-labs/yawelo-idle#1484).
 *
 *   reporter: [['list'], ['@shyden-labs/playwright-devices/started-lines']]
 */
import type { Reporter, TestCase, TestResult, TestStep } from '@playwright/test/reporter';

export interface StartedLinesOptions {
  /** Where each line goes; standard output unless a test stands one in. */
  readonly write?: (line: string) => void;
}

/** The test's project, file and titles, the empty root title left out. */
function named(test: TestCase): string {
  return test.titlePath().filter(Boolean).join(' › ');
}

export class StartedLines implements Reporter {
  private readonly write: (line: string) => void;

  constructor(options: StartedLinesOptions = {}) {
    this.write =
      options.write ??
      ((line) => {
        process.stdout.write(line);
      });
  }

  onTestBegin(test: TestCase): void {
    this.write(`started: ${named(test)}\n`);
  }

  /** Only the test's own steps: Playwright's API calls, expects, hooks and fixtures would bury them. */
  onStepBegin(test: TestCase, _result: TestResult, step: TestStep): void {
    if (step.category !== 'test.step') return;
    this.write(`started step: ${named(test)} › ${step.titlePath().join(' › ')}\n`);
  }

  /** It writes to standard output, so Playwright keeps a terminal reporter such as list beside it. */
  printsToStdio(): boolean {
    return true;
  }
}

export default StartedLines;
