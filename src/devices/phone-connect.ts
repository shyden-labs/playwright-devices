/**
 * Connects the route a phone project names (shyden-labs/playwright-devices#54):
 * the iPhone's Safari through ios_webkit_debug_proxy and WebDriverAgent, or
 * Chrome on Android over CDP or through Playwright's own Android support.
 * `playwright-devices start` has already started the device side; every
 * outside effect comes in through `ConnectEffects`, so the logic is tested
 * without a phone.
 */
import { parse } from 'node:path';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { androidSession, iosSession, type DeviceSession, type IosDevice } from './device-session.ts';
import type { Adb } from './finger-scroll.ts';
import type { SafariTabs } from './ios-tabs.ts';
import { routeOfProject, targetOfProject, type PhoneProject } from './phone-projects.ts';

/** The files the native pickers offer: absolute paths on this Mac. */
export interface PhoneFiles {
  document: string;
  photo: string;
}

/** The part of Playwright's Android device the connection uses. */
export interface AndroidPhone {
  serial(): string;
  launchBrowser(): Promise<BrowserContext>;
  close(): Promise<void>;
}

/** Everything the connection does outside this process. */
export interface ConnectEffects {
  /** Ends Safari and launches it again through WebDriverAgent at `wdaUrl`, then waits for the proxy at `proxyUrl` to list its tab (shyden-labs/playwright-devices#252). */
  restartSafari(wdaUrl: string, proxyUrl: string): Promise<void>;
  /** Waits until Safari has answered everything an earlier connection asked (shyden-labs/playwright-devices#188). */
  awaitLateAnswers(url: string): Promise<void>;
  webkitOverCDP(url: string): Promise<Browser>;
  /** Safari's tabs as the debug proxy at `url` lists them, each driven by a connection of its own. */
  safariTabs(url: string): SafariTabs;
  chromiumOverCDP(url: string): Promise<Browser>;
  androidDevices(): Promise<AndroidPhone[]>;
  connectWda(url: string): Promise<IosDevice>;
  adbFor(serial: string): Adb;
  /** Puts `file` in the WebDriverAgent runner's Documents, where Safari's Files picker lists it. */
  copyToIphone(udid: string, runnerId: string, file: string): Promise<void>;
  /** The same for an iOS Simulator, which devicectl cannot reach. */
  copyToSimulator(udid: string, runnerId: string, file: string): Promise<void>;
  /** Removes what `copyToSimulator` put there: a simulator's runner is not uninstalled when the run ends. */
  removeFromSimulator(udid: string, runnerId: string, file: string): Promise<void>;
  startChrome(adb: Adb, port: number): Promise<{ stop: () => Promise<void> }>;
  requireChromeDebugApp(adb: Adb): Promise<void>;
  stopChromeAfterPlaywright(adb: Adb): Promise<void>;
  /** Uninstalls the driver apps Playwright's Android support leaves on the phone. */
  removePlaywrightDriver(adb: Adb): Promise<void>;
  /** Appends one line to a file on this Mac. */
  appendLine(file: string, line: string): Promise<void>;
  /** Answers what removes the screen dumps' folder when the run ends. */
  dumpCacheRemover(adb: Adb): Promise<() => Promise<void>>;
  /** Whether something on this Mac accepts a connection at 127.0.0.1:`port`, where adb reverse sends the phone. */
  answersOnLoopback(port: number): Promise<boolean>;
}

export interface Connection {
  session: DeviceSession;
  disconnect: () => Promise<void>;
}

const DEFAULTS = {
  IWDP_URL: 'http://127.0.0.1:9222',
  WDA_URL: 'http://127.0.0.1:8100',
  IOS_FILE_FOLDER: 'WebDriverAgentRunner-Runner',
  ANDROID_CDP_PORT: '9230',
};

function required(env: NodeJS.ProcessEnv, name: string, target: string): string {
  const value = env[name];
  if (value === undefined || value === '') throw new Error(`${name} is not set; \`playwright-devices start ${target}\` sets it`);
  return value;
}

/** Safari's one tab at the start of a test: a tab an earlier test left open would be touched in its place. */
async function onlyTab(browser: Browser): Promise<Page> {
  const pages = browser.contexts().flatMap((context) => context.pages());
  const [tab] = pages;
  if (pages.length === 1 && tab !== undefined) return tab;
  await browser.close();
  throw new Error(`Safari must have exactly one tab open; it has ${pages.length}`);
}

/** Runs `first`, then `last` whatever happened, and reports `first`'s failure. */
async function thenAlways(first: () => Promise<void>, last: () => Promise<void>): Promise<void> {
  try {
    await first();
  } finally {
    await last();
  }
}

async function connectIphone(env: NodeJS.ProcessEnv, baseURL: string, files: PhoneFiles, effects: ConnectEffects): Promise<Connection> {
  const udid = required(env, 'IOS_UDID', 'iphone');
  const runnerId = required(env, 'IOS_RUNNER_ID', 'iphone');
  const simulator = env.IOS_SIMULATOR === '1';
  if (simulator) await effects.copyToSimulator(udid, runnerId, files.document);
  else await effects.copyToIphone(udid, runnerId, files.document);
  const proxy = env.IWDP_URL ?? DEFAULTS.IWDP_URL;
  const wdaUrl = env.WDA_URL ?? DEFAULTS.WDA_URL;
  await effects.restartSafari(wdaUrl, proxy);
  await effects.awaitLateAnswers(proxy);
  const browser = await effects.webkitOverCDP(proxy);
  const page = await onlyTab(browser);
  const safari = effects.safariTabs(proxy);
  const [tab] = await safari.list();
  if (tab === undefined) throw new Error(`the debug proxy at ${proxy} lists no Safari tab`);
  const wda = await effects.connectWda(wdaUrl);
  const file = { folder: env.IOS_FILE_FOLDER ?? DEFAULTS.IOS_FILE_FOLDER, label: parse(files.document).name };
  // On a real iPhone, `start` uninstalls the runner and its Documents with it; a simulator's copy is removed here (shyden-labs/playwright-devices#73).
  const removeDocument = simulator ? () => effects.removeFromSimulator(udid, runnerId, files.document) : () => Promise.resolve();
  return {
    session: iosSession({ page, tab, safari, wda, baseURL, file }),
    disconnect: () => thenAlways(() => browser.close(), removeDocument),
  };
}

/** Lists each staged file in the cleanup list `start` names, if it named one (shyden-labs/playwright-devices#73). */
function cleanupRecorder(env: NodeJS.ProcessEnv, effects: ConnectEffects): (path: string) => Promise<void> {
  const list = env.PLAYWRIGHT_DEVICES_CLEANUP_LIST;
  return list === undefined || list === '' ? () => Promise.resolve() : (path) => effects.appendLine(list, path);
}

/**
 * Chrome on Android refuses a page from the Mac's LAN address (net::ERR_LOCAL_NETWORK_PERMISSION_MISSING): only a
 * secure context may ask for local network access, and every DevTools grant is refused for the LAN origin, measured
 * on Chrome 159 (shyden-labs/playwright-devices#169). So the Android routes open the project's pages at
 * `http://localhost:<port>` through `adb reverse`, the standard way a phone reaches a dev server on the computer,
 * which also makes the page a secure context. adb reverse reaches this Mac's loopback, so a server listening only
 * on the LAN address is refused by name first. `remove` takes the reverse away at disconnect.
 */
function portOf(url: URL): string {
  if (url.port !== '') return url.port;
  return url.protocol === 'https:' ? '443' : '80';
}

/**
 * Whether `hostname` is a private IPv4 address (10/8, 172.16/12, 192.168/16, 169.254/16), the LAN addresses Chrome's
 * local network check guards. Any other base URL, such as a made-up origin a project serves through page.route, is
 * left as it is (shyden-labs/playwright-devices#169).
 */
function isPrivateLan(hostname: string): boolean {
  const octets = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(hostname);
  if (octets === null) return false;
  const [a, b] = [Number(octets[1]), Number(octets[2])];
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
}

/** Refuses, before anything touches the phone, a project server on the LAN that adb reverse cannot reach on this Mac. */
async function requireLoopbackServer(baseURL: string, effects: ConnectEffects): Promise<void> {
  if (!isPrivateLan(new URL(baseURL).hostname)) return;
  const port = portOf(new URL(baseURL));
  if (!(await effects.answersOnLoopback(Number(port)))) {
    throw new Error(
      `the project's server does not answer on localhost:${port} on this Mac, where adb reverse sends the phone: listen on every address (0.0.0.0), not only the LAN address`,
    );
  }
}

async function reverseToLocalhost(adb: Adb, baseURL: string): Promise<{ baseURL: string; remove: () => Promise<void> }> {
  const url = new URL(baseURL);
  if (!isPrivateLan(url.hostname)) return { baseURL, remove: () => Promise.resolve() };
  const port = portOf(url);
  await adb(['reverse', `tcp:${port}`, `tcp:${port}`]);
  url.hostname = 'localhost';
  return {
    baseURL: url.href,
    remove: async () => {
      await adb(['reverse', '--remove', `tcp:${port}`]);
    },
  };
}

async function connectAndroidCdp(env: NodeJS.ProcessEnv, baseURL: string, files: PhoneFiles, effects: ConnectEffects): Promise<Connection> {
  const adb = effects.adbFor(required(env, 'ANDROID_SERIAL', 'android'));
  await requireLoopbackServer(baseURL, effects);
  const port = Number(env.ANDROID_CDP_PORT ?? DEFAULTS.ANDROID_CDP_PORT);
  const removeDumpCache = await effects.dumpCacheRemover(adb);
  const chrome = await effects.startChrome(adb, port);
  const browser = await effects.chromiumOverCDP(`http://127.0.0.1:${port}`);
  const [context] = browser.contexts();
  if (context === undefined) throw new Error('Chrome on the phone offered no browser context');
  const page = await context.newPage();
  const local = await reverseToLocalhost(adb, baseURL);
  return {
    session: await androidSession({ page, adb, baseURL: local.baseURL, files, recordStaged: cleanupRecorder(env, effects) }),
    disconnect: () =>
      thenAlways(
        () =>
          thenAlways(
            async () => {
              await page.close();
              await browser.close();
            },
            () => chrome.stop(),
          ),
        () => thenAlways(local.remove, removeDumpCache),
      ),
  };
}

async function connectAndroidPlaywright(
  env: NodeJS.ProcessEnv,
  baseURL: string,
  files: PhoneFiles,
  effects: ConnectEffects,
): Promise<Connection> {
  const serial = required(env, 'ANDROID_SERIAL', 'android');
  const adb = effects.adbFor(serial);
  await requireLoopbackServer(baseURL, effects);
  const removeDumpCache = await effects.dumpCacheRemover(adb);
  await effects.requireChromeDebugApp(adb);
  const device = (await effects.androidDevices()).find((found) => found.serial() === serial);
  if (device === undefined) throw new Error(`Playwright lists no Android device ${serial}`);
  const context = await device.launchBrowser();
  const page = await context.newPage();
  const local = await reverseToLocalhost(adb, baseURL);
  return {
    session: await androidSession({ page, adb, baseURL: local.baseURL, files, recordStaged: cleanupRecorder(env, effects) }),
    disconnect: () =>
      thenAlways(
        async () => {
          await context.close();
          await device.close();
        },
        () =>
          thenAlways(
            () => effects.stopChromeAfterPlaywright(adb),
            () =>
              thenAlways(
                () => effects.removePlaywrightDriver(adb),
                () => thenAlways(local.remove, removeDumpCache),
              ),
          ),
      ),
  };
}

/**
 * Connects the phone `project` names. Refuses, before touching anything, a run
 * that `playwright-devices start` did not start for that project's device.
 */
export async function connectPhone(
  project: string,
  env: NodeJS.ProcessEnv,
  baseURL: string,
  files: PhoneFiles,
  effects: ConnectEffects,
): Promise<Connection> {
  const route = routeOfProject(project);
  const needed = targetOfProject(project as PhoneProject);
  const started = env.PLAYWRIGHT_DEVICES_TARGET;
  if (started !== needed) {
    const why = started === undefined || started === '' ? 'this run was not started by it' : `this run was started for ${started}`;
    throw new Error(`project ${project} needs \`playwright-devices start ${needed}\`; ${why}`);
  }
  switch (route) {
    case 'ios-webkit':
      return connectIphone(env, baseURL, files, effects);
    case 'android-cdp':
      return connectAndroidCdp(env, baseURL, files, effects);
    case 'android-playwright':
      return connectAndroidPlaywright(env, baseURL, files, effects);
  }
}
