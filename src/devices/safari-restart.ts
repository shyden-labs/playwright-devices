/**
 * Restarts Safari before each iPhone test (shyden-labs/playwright-devices#252).
 *
 * After 5 to 13 tests in one Safari process, WebDriverAgent's tap on a text field went from about 1.1 s to 2.7 s and
 * stayed there for the rest of the run (real iPhone Air, iOS 27.3, 2026-12-28 and 2026-12-29); only a Safari restart
 * cleared it, and a restart every 4th test was not enough. A restart before every test kept all 30 taps within
 * 1151-1223 ms, cost 2194 ms on average (ending 1070 ms, launching 1120 ms, the proxy listing the tab 4 ms), and the
 * 30-test run took 359.6 s against 363.6 s without it (shyden-labs/playwright-devices#252 issuecomment-8178508886).
 * Each test starting from a fresh browser is also what Playwright's own test isolation and Appium's app relaunch do.
 */
import { realClock } from './clock.ts';
import { connectWda, type WdaClock } from './wda-client.ts';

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

const SAFARI = 'com.apple.mobilesafari';

/** The proxy listed the new tab 4 ms after the launch at most, over 30 restarts; a launch that shows none fails. */
const TAB_CEILING_MS = 10_000;

/** How often the proxy is asked again while it lists no tab. */
const POLL_MS = 100;

/** Ends Safari and launches it again through WebDriverAgent at `wdaUrl`, then waits for the proxy at `proxyUrl` to list its tab. */
export async function restartSafari(
  wdaUrl: string,
  proxyUrl: string,
  { connect = (url) => connectWda({ url }), fetchFn = fetch, clock = realClock }: SafariRestartOptions = {},
): Promise<void> {
  const wda = await connect(wdaUrl);
  try {
    await wda.restartApp(SAFARI);
  } finally {
    await wda.close();
  }
  const deadline = clock.now() + TAB_CEILING_MS;
  // Each look waits for the one before: a recursive wait, not a loop.
  const look = async (): Promise<void> => {
    const tabs = (await (await fetchFn(`${proxyUrl}/json`)).json()) as unknown[];
    if (tabs.length > 0) return;
    if (clock.now() >= deadline) {
      throw new Error(`the debug proxy at ${proxyUrl} listed no Safari tab within ${TAB_CEILING_MS} ms of restarting Safari`);
    }
    await clock.sleep(POLL_MS);
    await look();
  };
  await look();
}
