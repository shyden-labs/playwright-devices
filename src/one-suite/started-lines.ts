/**
 * Stub until shyden-labs/playwright-devices#247's code lands: its tests run red against it first.
 */
import type { Reporter } from '@playwright/test/reporter';

export interface StartedLinesOptions {
  /** Where each line goes; standard output unless a test stands one in. */
  readonly write?: (line: string) => void;
}

export class StartedLines implements Reporter {
  readonly options: StartedLinesOptions;

  constructor(options: StartedLinesOptions = {}) {
    this.options = options;
  }

  readonly onTestBegin: NonNullable<Reporter['onTestBegin']> = () => undefined;

  readonly onStepBegin: NonNullable<Reporter['onStepBegin']> = () => undefined;

  readonly printsToStdio: NonNullable<Reporter['printsToStdio']> = () => false;
}

export default StartedLines;
