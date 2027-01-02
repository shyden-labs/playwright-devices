/**
 * `playwright-devices start iphone|android <id> -- <command...>`
 * (shyden-labs/playwright-devices#54): starts the phone's side, runs the
 * project's command against it, and stops everything it started, pass, fail
 * or Ctrl-C. Every wait has a ceiling and fails naming what it waited for.
 */
import { COMMAND_LINE, PLAYWRIGHT_DRIVER, PLAYWRIGHT_DRIVER_APPS } from '../android-chrome-start.ts';
import { DUMP_CACHE, indexCommand } from '../android-native.ts';
import type { Spawned, Spawner } from './spawner.ts';

export interface StartOptions {
  target: 'iphone' | 'android';
  /** The iPhone's UDID or the Android phone's adb serial. */
  id: string;
  command: string[];
  /** Where each started process logs, one file per launch. */
  logDir: string;
  /** Names this run's logs: its date, time and process id. */
  stamp: string;
  /** Where `playwright-devices setup iphone` built WebDriverAgent. */
  wdaDir: string;
  env: NodeJS.ProcessEnv;
  /** Aborted on Ctrl-C or SIGTERM. */
  signal: AbortSignal;
}

const WDA = 'http://127.0.0.1:8100';
const IWDP = 'http://127.0.0.1:9222';
const WDA_CEILING_S = 180;
const IWDP_CEILING_S = 30;
const POLL_MS = 1_000;
/** A healthy device list took 0.5 s; with no disk image, devicectl hung for over 3 minutes (2026-11-18, shyden-labs/playwright-devices#27). */
const DEVICECTL_CEILING_MS = 30_000;
/** Safari's tab menu and its confirmation showed within about a second of the tap (iPhone Air, 2026-11-29). */
const MENU_CEILING_S = 5;
const SAFARI = 'com.apple.mobilesafari';
/**
 * WebDriverAgent relaunches Safari for its session, then waits up to 10 s for it to settle: measured 2026-11-29,
 * 2.5 s and 1.4 s, and once past the 2 s request ceiling (shyden-labs/playwright-devices#76). Every other answer about
 * Safari waits for snapshots of its page: about 1.7 s a lookup with 1,500 lines (2026-12-19, shyden-labs/playwright-devices#201).
 */
const SAFARI_CEILING_MS = 20_000;
/** The long-pressed tab button's menu always offers "New Tab"; it shows the menu is up. */
const TAB_MENU = "label == 'New Tab' AND type == 'XCUIElementTypeButton'";
/** With two tabs "Close Both Tabs", with more "Close All N Tabs"; the confirmation repeats the label. */
const CLOSE_ALL = "(label BEGINSWITH 'Close All' OR label == 'Close Both Tabs') AND type == 'XCUIElementTypeButton'";
/** What the menu offers in its place with one tab, closing it unasked (real iPhone Air, 2026-12-19, shyden-labs/playwright-devices#158). */
const CLOSE_ONE = "label == 'Close This Tab' AND type == 'XCUIElementTypeButton'";
// A tab card on Safari's tab overview: a touch on it leaves the overview (shyden-labs/playwright-devices#251).
const TAB_CARD = "name BEGINSWITH 'TabOverviewItemView'";
// The small address a scrolled page shows in place of the toolbar: a tap on it brings the toolbar back.
const SMALL_ADDRESS = 'name == "TabBarItemTitle" AND type == "XCUIElementTypeOther"';
const TAB_BUTTON_BACK = "name == 'TabOverviewButton'";
/** The exit code a shell gives a command stopped by Ctrl-C. */
const INTERRUPTED = 130;
/**
 * How long a test command may take to finish its teardown after Ctrl-C. The teardown removes what the run put on
 * the phone and needs the phone's side running (shyden-labs/playwright-devices#73).
 */
const TEARDOWN_CEILING_S = 60;
/** The exit code for a phone side that could not start. */
const NOT_STARTED = 2;

/** A start step that failed, with the line that says why. */
class NotStarted extends Error {}

class Interrupted extends Error {}

/** The line in WebDriverAgent's log that says why it stopped. */
function failureLine(log: string): string | undefined {
  return log
    .split('\n')
    .map((line) => line.trim())
    .find((line) => /Underlying Error|encountered an error/.test(line));
}

async function checkPorts(spawner: Spawner): Promise<void> {
  const listings = await Promise.all(
    [8100, 9222].map(async (port) => ({ port, ...(await spawner.run('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN'])) })),
  );
  for (const { port, stdout } of listings) {
    const holder = stdout.split('\n').slice(1).find(Boolean);
    if (holder !== undefined) throw new NotStarted(`port ${port} is already held: ${holder}`);
  }
}

/** ios_webkit_debug_proxy listens on every address; the pf rule in mac-setup/ keeps its ports to this Mac (shyden-labs/playwright-devices#19). */
async function checkPortRule(spawner: Spawner): Promise<void> {
  const conf = await spawner.readFile('/etc/pf.shyden.conf').catch(() => '');
  if (!conf.includes('port 9221:9322'))
    throw new NotStarted('/etc/pf.shyden.conf does not block ports 9221-9322; install mac-setup/ first');
  const { stdout } = await spawner.run('launchctl', ['print', 'system/uk.co.shyden.pf']);
  if (!stdout.includes('last exit code = 0')) {
    throw new NotStarted("the port rule's launchd job (uk.co.shyden.pf) has not loaded it; install mac-setup/ first");
  }
}

interface ListedDevice {
  hardwareProperties?: { udid?: string };
  connectionProperties?: { tunnelState?: string };
  deviceProperties?: { ddiServicesAvailable?: boolean };
}

/**
 * Refuses an iPhone measured to hang whatever drives it: connected, with no developer disk image, as an iOS update
 * leaves it (shyden-labs/playwright-devices#27). With its tunnel down the list cannot tell whether the image is there.
 */
async function checkIphone(spawner: Spawner, udid: string, listFile: string): Promise<void> {
  const { code, stderr } = await spawner.run('xcrun', ['devicectl', 'list', 'devices', '--json-output', listFile], DEVICECTL_CEILING_MS);
  if (code !== 0) throw new NotStarted(`could not read the state of the iPhone ${udid}: ${stderr.trim()}`);
  let iphone: ListedDevice | undefined;
  try {
    const { devices } = (JSON.parse(await spawner.readFile(listFile)) as { result: { devices: ListedDevice[] } }).result;
    iphone = devices.find((device) => device.hardwareProperties?.udid === udid);
  } catch {
    throw new NotStarted(`devicectl wrote no device list to ${listFile}, so the state of the iPhone ${udid} is unknown`);
  }
  if (iphone === undefined) {
    throw new NotStarted(`devicectl does not list the iPhone ${udid}: plug it in, unlock it and tap Trust if it asks, then run again`);
  }
  if (iphone.connectionProperties?.tunnelState === 'connected' && iphone.deviceProperties?.ddiServicesAvailable === false) {
    throw new NotStarted(
      `the iPhone ${udid} has no developer disk image mounted (devicectl: connected, ddiServicesAvailable false), so nothing can drive it: ` +
        "unlock the phone and open Xcode's Devices and Simulators window until it shows the phone ready, then run again",
    );
  }
}

async function runnerId(spawner: Spawner, wdaDir: string): Promise<string> {
  try {
    const { bundle } = JSON.parse(await spawner.readFile(`${wdaDir}/setup.json`)) as { bundle: string };
    return `${bundle}.xctrunner`;
  } catch {
    throw new NotStarted(`no WebDriverAgent build in ${wdaDir}; run \`playwright-devices setup iphone\` first`);
  }
}

/** A run of the phone side: what it started, stopped in reverse at the end. */
function session(options: StartOptions, spawner: Spawner) {
  const started: Spawned[] = [];
  // The runner xcodebuild installs on the iPhone, once it may have: removed when the run ends, and the copied file with it (shyden-labs/playwright-devices#73).
  let installedRunner: string | undefined;
  let iphoneReady = false;
  const log = (name: string) => `${options.logDir}/${name}-${options.stamp}.log`;

  /** Uninstalls the runner, saying so when the phone refuses: a run leaves no app on the phone. */
  async function removeRunner(runner: string): Promise<void> {
    const { code, stderr } = await spawner.run(
      'xcrun',
      ['devicectl', 'device', 'uninstall', 'app', '--device', options.id, runner],
      DEVICECTL_CEILING_MS,
    );
    if (code !== 0)
      spawner.print(`playwright-devices: could not remove the WebDriverAgent runner ${runner} from ${options.id}: ${stderr.trim()}`);
  }

  function spawn(command: string, args: string[], name: string): Spawned {
    const process = spawner.spawn(command, args, { logFile: log(name) });
    started.push(process);
    return process;
  }

  /** Waits for `url` to answer with `pattern`, failing at `ceilingS` naming `what`; `stopped` fails it sooner. */
  /** Asks `url` every second until its answer holds `pattern`, and answers that body. */
  async function waitFor(url: string, pattern: string, ceilingS: number, what: string, stopped?: () => Promise<void>): Promise<string> {
    const deadline = spawner.now() + ceilingS * 1_000;
    // Each look waits for the one before: a recursive wait, not a loop.
    const look = async (): Promise<string> => {
      if (options.signal.aborted) throw new Interrupted();
      await stopped?.();
      const body = await spawner.request('GET', url);
      if (body?.includes(pattern) === true) return body;
      if (spawner.now() >= deadline) throw new NotStarted(`${what} did not answer at ${url} within ${ceilingS} s`);
      await spawner.sleep(POLL_MS);
      return look();
    };
    return look();
  }

  /**
   * The element a WebDriverAgent lookup found, or undefined when it found none. Any other error fails naming it: a
   * refused predicate read as a miss hid the tab card from every start (shyden-labs/playwright-devices#267).
   */
  async function element(session: string, using: string, value: string): Promise<string | undefined> {
    const answer = await spawner.request('POST', `${session}/element`, { using, value }, SAFARI_CEILING_MS);
    if (answer === null) return undefined;
    const found = (JSON.parse(answer) as { value?: { ELEMENT?: string; error?: string; message: string } }).value;
    if (found?.error !== undefined && found.error !== 'no such element') {
      throw new NotStarted(`WebDriverAgent refused the lookup for ${value} (${found.error}: ${found.message})`);
    }
    return found?.ELEMENT;
  }

  /** Looks for an element every second until it shows, failing at the ceiling with `failure`. */
  async function shown(session: string, value: string, failure: string): Promise<string> {
    const deadline = spawner.now() + MENU_CEILING_S * 1_000;
    // Each look waits for the one before: a recursive wait, not a loop.
    const look = async (): Promise<string> => {
      const found = await element(session, 'predicate string', value);
      if (found !== undefined) return found;
      if (spawner.now() >= deadline) throw new NotStarted(failure);
      await spawner.sleep(POLL_MS);
      return look();
    };
    return look();
  }

  /** Touches the middle of an element with one finger: on Safari's tab overview a click on it does nothing. */
  async function touch(session: string, id: string): Promise<void> {
    const answer = await spawner.request('GET', `${session}/element/${id}/rect`, undefined, SAFARI_CEILING_MS);
    if (answer === null) throw new NotStarted(`WebDriverAgent gave no position for Safari's tab card (${id}), so it cannot be touched`);
    const rect = (JSON.parse(answer) as { value: { x: number; y: number; width: number; height: number } }).value;
    const x = Math.round(rect.x + rect.width / 2);
    const y = Math.round(rect.y + rect.height / 2);
    const finger = {
      type: 'pointer',
      id: 'finger',
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x, y },
        { type: 'pointerDown' },
        { type: 'pause', duration: 80 },
        { type: 'pointerUp' },
      ],
    };
    await spawner.request('POST', `${session}/actions`, { actions: [finger] }, SAFARI_CEILING_MS);
  }

  /**
   * Brings back the tab button a run left hidden: Safari on its tab overview leaves it on a touch of the tab card, and a
   * scrolled page shows its toolbar again on a tap of the small address (shyden-labs/playwright-devices#251).
   */
  async function tabButtonBack(session: string): Promise<string> {
    const card = await element(session, 'predicate string', TAB_CARD);
    if (card !== undefined) {
      await touch(session, card);
      return shown(
        session,
        TAB_BUTTON_BACK,
        `Safari's tab button (TabOverviewButton) did not come back within ${MENU_CEILING_S} s of a touch on its tab card`,
      );
    }
    const address = await element(session, 'predicate string', SMALL_ADDRESS);
    if (address !== undefined) {
      await spawner.request('POST', `${session}/element/${address}/click`, undefined, SAFARI_CEILING_MS);
      return shown(
        session,
        TAB_BUTTON_BACK,
        `Safari's tab button (TabOverviewButton) did not come back within ${MENU_CEILING_S} s of a tap on its small address`,
      );
    }
    throw new NotStarted('Safari shows no tab button (TabOverviewButton), so the tabs open before the run cannot be closed');
  }

  /**
   * Leaves Safari's tab overview when it still shows over the page just opened: a run that left the overview had the
   * real iPhone Air open the test's page under it, so the test found nothing on the screen (2027-01-02,
   * shyden-labs/playwright-devices#251).
   */
  async function leaveOverview(session: string): Promise<void> {
    const card = await element(session, 'predicate string', TAB_CARD);
    if (card === undefined) return;
    await touch(session, card);
    await shown(
      session,
      TAB_BUTTON_BACK,
      `Safari's tab overview stayed over the test's page for ${MENU_CEILING_S} s after a touch on its tab card`,
    );
  }

  /**
   * Closes every Safari tab through its own tab menu: Playwright's connect waits for every tab Safari lists, and a
   * background tab never answers, so two tabs hung the start for 30 s (shyden-labs/playwright-devices#76).
   */
  async function closeSafariTabs(): Promise<void> {
    const opened = await spawner.request(
      'POST',
      `${WDA}/session`,
      { capabilities: { alwaysMatch: { bundleId: SAFARI } } },
      SAFARI_CEILING_MS,
    );
    if (opened === null) {
      throw new NotStarted(`WebDriverAgent opened no Safari session at ${WDA}/session, so the tabs open before the run cannot be closed`);
    }
    const session = `${WDA}/session/${(JSON.parse(opened) as { sessionId: string }).sessionId}`;
    try {
      const tabs = (await element(session, 'accessibility id', 'TabOverviewButton')) ?? (await tabButtonBack(session));
      await spawner.request('POST', `${session}/wda/element/${tabs}/touchAndHold`, { duration: 1.2 }, SAFARI_CEILING_MS);
      await shown(
        session,
        TAB_MENU,
        `Safari's tab menu (New Tab) did not show within ${MENU_CEILING_S} s of a long press on its tab button`,
      );
      // Left open, one old tab is unlisted until a test's bringToFront() shows it, then taken for one the test opened.
      // On Safari's start page the menu offers neither, and the home screen puts it away.
      const closeAll = await element(session, 'predicate string', CLOSE_ALL);
      if (closeAll !== undefined) {
        await spawner.request('POST', `${session}/element/${closeAll}/click`, undefined, SAFARI_CEILING_MS);
        await spawner.sleep(POLL_MS);
        const confirm = await shown(session, CLOSE_ALL, `Safari's confirmation to close all tabs did not show within ${MENU_CEILING_S} s`);
        await spawner.request('POST', `${session}/element/${confirm}/click`, undefined, SAFARI_CEILING_MS);
      } else {
        const closeOne = await element(session, 'predicate string', CLOSE_ONE);
        if (closeOne !== undefined) await spawner.request('POST', `${session}/element/${closeOne}/click`, undefined, SAFARI_CEILING_MS);
      }
    } finally {
      // Sent home even after a failed close, so the next start finds a normal tab (shyden-labs/playwright-devices#251).
      await spawner.request('POST', `${WDA}/wda/homescreen`, undefined, SAFARI_CEILING_MS);
      await spawner.request('DELETE', session, undefined, SAFARI_CEILING_MS);
    }
  }

  /**
   * Closes the tabs a killed test left open: its own teardown closes them otherwise (shyden-labs/playwright-devices#158).
   * Asked while the proxy and WebDriverAgent still run.
   */
  async function closeLeftTabs(): Promise<void> {
    const left = (JSON.parse((await spawner.request('GET', `${IWDP}/json`)) ?? '[]') as unknown[]).length;
    if (left < 2) return;
    try {
      await closeSafariTabs();
    } catch (error) {
      spawner.print(`playwright-devices: ${left} Safari tabs were left open: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async function startIphone(): Promise<NodeJS.ProcessEnv> {
    const udid = options.id;
    await checkPorts(spawner);
    await checkPortRule(spawner);
    const runner = await runnerId(spawner, options.wdaDir);
    await checkIphone(spawner, udid, `${options.logDir}/devices-${options.stamp}.json`);
    spawn('iproxy', ['8100', '8100', '-u', udid], 'iproxy');
    installedRunner = runner;
    const wda = spawn(
      'xcodebuild',
      ['test-without-building', '-project', `${options.wdaDir}/src/WebDriverAgent.xcodeproj`, '-scheme', 'WebDriverAgentRunner'].concat([
        '-destination',
        `id=${udid}`,
        '-derivedDataPath',
        `${options.wdaDir}/derived`,
      ]),
      'wda',
    );
    let wdaExit: number | undefined;
    void wda.exited.then((code) => {
      wdaExit = code;
    });
    // shyden-labs/playwright-devices#57: a refused launch says why within a second, not after the ceiling.
    await waitFor(`${WDA}/status`, '"ready"', WDA_CEILING_S, 'WebDriverAgent', async () => {
      if (wdaExit === undefined) return;
      const reason = failureLine(await spawner.readFile(log('wda')));
      const because = reason === undefined ? '' : `: ${reason}`;
      throw new NotStarted(`WebDriverAgent stopped (exit ${wdaExit}) before it answered${because}; log: ${log('wda')}`);
    });
    await closeSafariTabs();
    spawn('ios_webkit_debug_proxy', ['-c', `${udid}:9222`], 'iwdp');
    // Safari shows in the proxy only with a tab open; the test drives this one.
    const opened = await spawner.request('POST', `${WDA}/session`, { capabilities: {} });
    if (opened === null) throw new NotStarted(`WebDriverAgent opened no session at ${WDA}/session, so Safari has no tab`);
    const { sessionId } = JSON.parse(opened) as { sessionId: string };
    await spawner.request('POST', `${WDA}/session/${sessionId}/url`, { url: 'http://127.0.0.1:9/' });
    await leaveOverview(`${WDA}/session/${sessionId}`);
    await spawner.request('DELETE', `${WDA}/session/${sessionId}`);
    const tabList = await waitFor(`${IWDP}/json`, 'webSocketDebuggerUrl', IWDP_CEILING_S, 'ios_webkit_debug_proxy (a Safari tab)');
    const listed = (JSON.parse(tabList) as unknown[]).length;
    if (listed > 1) {
      throw new NotStarted(
        `Safari lists ${listed} tabs through the proxy; Playwright's connect waits for every tab and a background one never answers, so the run needs exactly one`,
      );
    }
    iphoneReady = true;
    return { PLAYWRIGHT_DEVICES_TARGET: 'iphone', IOS_UDID: udid, IOS_RUNNER_ID: runner };
  }

  /** The list a run's Android session writes each file it puts on the phone to, one path a line. */
  const cleanupList = `${options.wdaDir}/cleanup-android-${options.id}.txt`;
  let androidReady = false;

  /** One adb call on the phone; false, naming `what`, when the phone did not do it. */
  async function onPhone(args: string[], what: string): Promise<boolean> {
    const { code, stderr } = await spawner.run('adb', ['-s', options.id, 'shell', ...args]);
    if (code === 0) return true;
    spawner.print(`playwright-devices: could not remove ${what} from ${options.id}: ${stderr.trim()}; the next start tries again`);
    return false;
  }

  /**
   * Removes from the Android phone what a run put there, read from the cleanup list, and what every run makes: the
   * screen dumps' cache, Chrome's flags file and Playwright's driver apps. Playwright cuts a test's own teardown at
   * its first wait after Ctrl-C (measured 2026-11-29), so this runs outside the test process, before the command
   * (what a crashed run left) and after it (shyden-labs/playwright-devices#73). The list goes only when all went.
   */
  async function cleanAndroid(): Promise<void> {
    const listed = (await spawner.readFile(cleanupList).catch(() => ''))
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '');
    let removed = true;
    for (const path of listed) {
      removed = (await onPhone(['rm', '-f', path], path)) && removed;
      await spawner.run('adb', ['-s', options.id, ...indexCommand(path)]);
    }
    removed = (await onPhone(['rm', '-rf', DUMP_CACHE, COMMAND_LINE], `${DUMP_CACHE} and ${COMMAND_LINE}`)) && removed;
    const { stdout } = await spawner.run('adb', ['-s', options.id, 'shell', 'pm', 'list', 'packages', PLAYWRIGHT_DRIVER]);
    const drivers = stdout
      .split('\n')
      .map((line) => line.trim().replace(/^package:/, ''))
      .filter((app) => PLAYWRIGHT_DRIVER_APPS.includes(app));
    for (const app of drivers) removed = (await onPhone(['pm', 'uninstall', app], app)) && removed;
    if (removed) await spawner.run('rm', ['-f', cleanupList]);
  }

  async function startAndroid(): Promise<NodeJS.ProcessEnv> {
    const { stdout } = await spawner.run('adb', ['devices']);
    if (!stdout.split('\n').includes(`${options.id}\tdevice`)) {
      throw new NotStarted(`adb lists no device ${options.id} ready: plug it in and allow USB debugging`);
    }
    androidReady = true;
    await cleanAndroid();
    return { PLAYWRIGHT_DEVICES_TARGET: 'android', ANDROID_SERIAL: options.id, PLAYWRIGHT_DEVICES_CLEANUP_LIST: cleanupList };
  }

  async function runCommand(env: NodeJS.ProcessEnv): Promise<number> {
    const [command = '', ...args] = options.command;
    const child = spawner.spawn(command, args, { env: { ...options.env, ...env }, inherit: true });
    const interrupted = new Promise<'interrupted'>((resolve) => {
      options.signal.addEventListener(
        'abort',
        () => {
          resolve('interrupted');
        },
        { once: true },
      );
    });
    const outcome = await Promise.race([child.exited, interrupted]);
    if (outcome !== 'interrupted') return outcome;
    let finished = false;
    void child.exited.then(() => {
      finished = true;
    });
    child.kill('SIGINT');
    const deadline = spawner.now() + TEARDOWN_CEILING_S * 1_000;
    // Each look waits for the one before: a recursive wait, not a loop.
    const teardown = async (): Promise<void> => {
      if (finished) return;
      if (spawner.now() >= deadline) {
        spawner.print(
          `playwright-devices: ${options.command.join(' ')} was still running ${TEARDOWN_CEILING_S} s after Ctrl-C, so it was stopped`,
        );
        child.kill('SIGKILL');
        return;
      }
      await spawner.sleep(POLL_MS);
      return teardown();
    };
    await teardown();
    return INTERRUPTED;
  }

  return {
    async run(): Promise<number> {
      try {
        return await runCommand(await (options.target === 'iphone' ? startIphone() : startAndroid()));
      } catch (error) {
        if (error instanceof Interrupted) return INTERRUPTED;
        if (!(error instanceof NotStarted)) throw error;
        spawner.print(`playwright-devices: ${error.message}`);
        return NOT_STARTED;
      } finally {
        if (iphoneReady) await closeLeftTabs();
        for (const process of started.reverse()) process.kill('SIGTERM');
        if (installedRunner !== undefined) await removeRunner(installedRunner);
        if (androidReady) await cleanAndroid();
      }
    },
  };
}

/** Starts the phone side, runs the command, stops what it started; answers the command's exit code, 2 when the phone side could not start, 130 when interrupted. */
export function start(options: StartOptions, spawner: Spawner): Promise<number> {
  return session(options, spawner).run();
}
