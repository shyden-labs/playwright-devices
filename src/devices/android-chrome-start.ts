/**
 * Chrome's start on the Android phone for the journey's two routes (shyden-labs/playwright-devices#7, shyden-labs/playwright-devices#33).
 *
 * Measured 2026-11-20 on the OnePlus (research/devices/evidence/android-stale-command-line-2026-11-20.txt,
 * android-cdp-cold-start-readiness-2026-11-20.txt): Playwright writes Chrome's flags to a command-line
 * file and removes it only after a launch that worked, and a file left behind renames Chrome's DevTools
 * socket, so the CDP route finds no `chrome_devtools_remote`; Chrome reads that file only as the debug
 * app, so the Playwright route needs Chrome set as one; and once `/json/version` names the browser, a
 * connection is accepted at once (20 of 20 cold starts).
 */
import type { Adb } from './finger-scroll.ts';
import type { WdaClock } from './wda-client.ts';
import { realClock } from './clock.ts';

const CHROME = 'com.android.chrome';
export const COMMAND_LINE = '/data/local/tmp/chrome-command-line';
/** Playwright's Android launch flags that skip Chrome's first-run screen; the leading `_` stands for the program name. */
const FIRST_RUN_FLAGS = '_ --disable-fre --no-default-browser-check --no-first-run';
/** The socket appeared 452-528 ms after `am start` in 20 cold starts; 30 s leaves room for a busy phone. */
const READY_CEILING_MS = 30_000;
const POLL_MS = 250;
/** One look at the endpoint may not hang the wait. */
const LOOK_CEILING_MS = 2_000;

export interface ChromeStartOptions {
  adb: Adb;
  fetchFn?: typeof fetch;
  clock?: WdaClock;
  /** The Mac's port forwarded to Chrome's DevTools socket. */
  port: number;
  ceilingMs?: number;
}

export interface StartedChrome {
  /** How long after the start the endpoint named the browser. */
  readyAfterMs: number;
  /** Removes the forward, stops Chrome and removes any command-line file. */
  stop: () => Promise<void>;
}

async function look(fetchFn: typeof fetch, url: string): Promise<{ ready: boolean; seen: string }> {
  try {
    const body = await (await fetchFn(url, { signal: AbortSignal.timeout(LOOK_CEILING_MS) })).text();
    return { ready: body.includes('"Browser"'), seen: body === '' ? 'an empty answer' : body.slice(0, 200) };
  } catch (error) {
    const cause = (error as { cause?: { code?: string } }).cause?.code;
    return { ready: false, seen: cause ?? (error as Error).message };
  }
}

/**
 * What the phone shows when Chrome's endpoint never names the browser: the DevTools sockets open, Chrome's
 * pid, any command-line file (which renames the socket) and the app on screen. On the pixel_tablet emulator
 * (run 45067365988) the endpoint answered UND_ERR_SOCKET for 30 s twice, with nothing saying why.
 */
async function phoneState(adb: Adb): Promise<string> {
  // pidof, grep and ls exit non-zero when nothing is there, and adb then rejects (run 45353878042): that
  // answer means none, and must not replace the endpoint's failure.
  const lookUp = (args: string[]) => adb(args).catch(() => '');
  const sockets = (await lookUp(['shell', 'grep', '-a', 'devtools', '/proc/net/unix']))
    .split('\n')
    .map((line) => line.trim().replace(/^.*\s/, ''))
    .filter((name) => name !== '');
  const pid = (await lookUp(['shell', 'pidof', CHROME])).trim();
  const commandLine = (await lookUp(['shell', 'ls', COMMAND_LINE])).trim();
  const screen = (await lookUp(['shell', 'dumpsys', 'activity', 'activities']))
    .split('\n')
    .find((line) => line.includes('topResumedActivity'));
  return [
    `devtools sockets: ${sockets.join(', ') || 'none'};`,
    `Chrome pid: ${pid || 'none'};`,
    `command line file: ${commandLine || 'none'};`,
    `on screen: ${screen?.trim() ?? 'unknown'}`,
  ].join(' ');
}

/** Starts Chrome cold, with only the first-run flags in its command-line file, and waits until its DevTools endpoint names the browser. */
export async function startChromeCold({
  adb,
  fetchFn = fetch,
  clock = realClock,
  port,
  ceilingMs = READY_CEILING_MS,
}: ChromeStartOptions): Promise<StartedChrome> {
  await adb(['shell', 'am', 'force-stop', CHROME]);
  // Replaces a leftover file (Playwright's renames the socket) with Playwright's own first-run flags and no
  // socket name: a fresh emulator's Chrome otherwise sat on its first-run screen, which opens no DevTools
  // socket (shyden-labs/playwright-devices#47). Chrome reads the file only as the debug app.
  await adb(['shell', `echo "${FIRST_RUN_FLAGS}" > ${COMMAND_LINE}`]);
  // Chrome opens its DevTools socket only once it runs in the foreground.
  await adb(['shell', 'am', 'start', '-n', `${CHROME}/com.google.android.apps.chrome.Main`, '-d', 'http://127.0.0.1:9/']);
  await adb(['forward', `tcp:${port}`, 'localabstract:chrome_devtools_remote']);
  const stop = async () => {
    await adb(['forward', '--remove', `tcp:${port}`]);
    await stopChromeAfterPlaywright(adb);
  };
  const url = `http://127.0.0.1:${port}/json/version`;
  const started = clock.now();
  // Each look waits for the one before: a recursive wait, not a loop.
  const attempt = async (): Promise<StartedChrome> => {
    const { ready, seen } = await look(fetchFn, url);
    const waited = clock.now() - started;
    if (ready) return { readyAfterMs: waited, stop };
    await refuseFirstRunScreen(adb);
    if (waited >= ceilingMs) {
      throw new Error(
        `Chrome's DevTools endpoint ${url} did not name a browser within ${ceilingMs} ms; it last answered: ${seen}. The phone showed: ${await phoneState(adb)}`,
      );
    }
    await clock.sleep(POLL_MS);
    return attempt();
  };
  return attempt();
}

/** Chrome's first-run screen: while it shows, Chrome opens no DevTools socket. */
const FIRST_RUN_ACTIVITY = 'org.chromium.chrome.browser.firstrun.FirstRunActivity';

/**
 * Fails at once when the phone shows Chrome's first-run screen: it opens no
 * DevTools socket, so waiting out the ceiling would only end in UND_ERR_SOCKET
 * (CI run 45727815519, pixel_9, 2026-11-26; shyden-labs/playwright-devices#47).
 */
async function refuseFirstRunScreen(adb: Adb): Promise<void> {
  const top = (await adb(['shell', 'dumpsys', 'activity', 'activities'])).split('\n').find((line) => line.includes('topResumedActivity='));
  if (top?.includes(FIRST_RUN_ACTIVITY)) {
    throw new Error(
      `Chrome shows its first-run screen (${FIRST_RUN_ACTIVITY}), which opens no DevTools socket: open Chrome on the phone once and finish its first run, then run again`,
    );
  }
}

/** Stops Chrome and removes the command-line file Playwright leaves behind when a launch does not finish. */
export async function stopChromeAfterPlaywright(adb: Adb): Promise<void> {
  await adb(['shell', 'am', 'force-stop', CHROME]);
  await adb(['shell', 'rm', '-f', COMMAND_LINE]);
}

/** The driver apps Playwright's Android support installs on the phone and leaves there after it closes. */
export const PLAYWRIGHT_DRIVER = 'com.microsoft.playwright.androiddriver';
export const PLAYWRIGHT_DRIVER_APPS = [PLAYWRIGHT_DRIVER, `${PLAYWRIGHT_DRIVER}.test`];

/** Uninstalls the driver apps Playwright's Android support left on the phone, only those it lists. */
export async function removePlaywrightDriver(adb: Adb): Promise<void> {
  const listed = new Set(
    (await adb(['shell', 'pm', 'list', 'packages', PLAYWRIGHT_DRIVER])).split('\n').map((line) => line.trim().replace(/^package:/, '')),
  );
  for (const app of PLAYWRIGHT_DRIVER_APPS.filter((name) => listed.has(name))) {
    await adb(['shell', 'pm', 'uninstall', app]);
  }
}

/** Refuses at once when Chrome is not the debug app: Playwright's Android launch would hang. */
export async function requireChromeDebugApp(adb: Adb): Promise<void> {
  const found = (await adb(['shell', 'settings', 'get', 'global', 'debug_app'])).trim();
  if (found === CHROME) return;
  throw new Error(
    `Chrome is not the debug app (debug_app is "${found}"), so Playwright's launch would wait for a socket Chrome never opens: run adb shell am set-debug-app --persistent ${CHROME}`,
  );
}
