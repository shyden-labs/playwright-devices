/**
 * Restarts Safari before each iPhone test (shyden-labs/playwright-devices#252).
 */
import type { WdaClock } from './wda-client.ts';

/** The part of the WebDriverAgent client the restart uses. */
export interface RestartableWda {
  restartApp(bundleId: string): Promise<void>;
  close(): Promise<void>;
}

export interface SafariRestartOptions {
  connect?: (url: string) => Promise<RestartableWda>;
  fetchFn?: (url: string) => Promise<{ json(): Promise<unknown> }>;
  clock?: WdaClock;
}

export function restartSafari(wdaUrl: string, proxyUrl: string, options: SafariRestartOptions = {}): Promise<void> {
  return Promise.reject(new Error(`restartSafari(${wdaUrl}, ${proxyUrl}, ${Object.keys(options).join(', ')}) is not written yet`));
}
