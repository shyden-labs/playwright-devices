import { describe, expect, it } from 'vitest';
import { start, type StartOptions } from '../../src/devices/cli/start.ts';
import type { Spawned, Spawner } from '../../src/devices/cli/spawner.ts';

interface Script {
  /** stdout of `lsof` for each port; empty means free. */
  held?: Record<number, string>;
  pfConf?: string | null;
  launchctl?: string;
  setupJson?: string | null;
  /** The look at /status from which WebDriverAgent answers ready; Infinity for never. */
  wdaReadyFromLook?: number;
  /** When set, xcodebuild exits with this code at this many ms. */
  wdaExits?: { code: number; atMs: number };
  wdaLog?: string;
  iwdpReady?: boolean;
  /** Safari's open tabs before the start (default 1); more than one puts "Close All" in its tab menu. */
  safariTabs?: number;
  /** False: Safari shows no tab button. */
  tabButton?: boolean;
  /**
   * Where a run left Safari, hiding its tab button: on its tab overview (a touch on the tab card closes it), on a
   * scrolled page (a tap on the small address brings the toolbar back), or on an overview a touch does not close.
   */
  /** True: WebDriverAgent answers the tab button lookup with an error, not a miss. */
  lookupRefused?: boolean;
  safariLeft?: 'overview' | 'scrolled' | 'stuck-overview' | 'stuck-scrolled' | 'no-position';
  /**
   * Safari opens the test's page but keeps showing its tab overview over it, as the real iPhone Air did after a run
   * left the overview (2027-01-02, shyden-labs/playwright-devices#251): 'leaves' on a touch of the tab card, 'stays' not.
   */
  pageUnderOverview?: 'leaves' | 'stays';
  /** Safari shows no tab button once the command has run. */
  tabButtonGoesAfterRun?: boolean;
  /** False: the long press never shows the tab menu. */
  menuShows?: boolean;
  /** False: "Close All" is tapped but its confirmation never shows. */
  confirmShows?: boolean;
  /** Tabs the proxy lists once it answers (default 1). */
  listedTabs?: number;
  /** Tabs the proxy lists once the command has run: more than one is a tab a killed test left open (default 1). */
  leftTabs?: number;
  adbDevices?: string;
  commandCode?: number;
  /** The cleanup list's text at each read, in order; null for no list (default: none at any read). */
  cleanupLists?: (string | null)[];
  /** `pm list packages` output for Playwright's driver apps (default none). */
  driverApps?: string;
  /** An adb call whose arguments contain this fails with "device offline". */
  adbFailsOn?: string;
  /** After Ctrl-C, the command finishes its teardown this many ms later; Infinity for never (default 0). */
  commandStopsAfterMs?: number;
  /** Aborts the run when the clock reaches this many ms. */
  abortAtMs?: number;
  /** When set, devicectl's uninstall exits 1 printing this. */
  uninstallFails?: string;
  /** What devicectl's device list says of the iPhone U; null leaves it out (default: ready to drive). */
  listedIphone?: { tunnelState: string; ddiServicesAvailable: boolean } | null;
  /** The file devicectl writes its device list to, when not a list at all. */
  deviceList?: string;
  /** When set, devicectl's device list exits 1 printing this. */
  listFails?: string;
}

const DEVICE_LIST = '/logs/devices-2026-11-26-0100-42.json';
const LIST_DEVICES = `run xcrun devicectl list devices --json-output ${DEVICE_LIST}`;

/** The fields devicectl wrote for the iPhone on 2026-11-18, beside another phone (shyden-labs/playwright-devices#27). */
function deviceList(iphone: Script['listedIphone'] = { tunnelState: 'connected', ddiServicesAvailable: true }): string {
  const listed = (udid: string, tunnelState: string, ddiServicesAvailable: boolean) => ({
    hardwareProperties: { udid },
    connectionProperties: { pairingState: 'paired', tunnelState },
    deviceProperties: { ddiServicesAvailable },
  });
  const devices = [listed('another', 'connected', false)];
  if (iphone !== null) devices.push(listed('U', iphone.tunnelState, iphone.ddiServicesAvailable));
  return JSON.stringify({ result: { devices } });
}

/** A Spawner that records every call in order and answers from `script`; its clock moves only when start sleeps. */
function fakeSpawner(script: Script) {
  const calls: string[] = [];
  /** The ceiling each request named, by its call line; absent for the default. */
  const ceilings = new Map<string, number>();
  /** The ceiling each command run to its end named, by its call line; absent for none. */
  const runCeilings = new Map<string, number>();
  const printed: string[] = [];
  const killed: string[] = [];
  const controller = new AbortController();
  let now = 0;
  let statusLooks = 0;
  let closeAllLooks = 0;
  let commandRan = false;
  let tabButtonBack = false;
  let pageOpened = false;
  let overviewLeft = false;
  const spawned: { name: string; settle: (code: number) => void }[] = [];
  /** Each signal sent, as "<command> <signal>", in order. */
  const signals: string[] = [];
  let commandStopsAt = Infinity;
  let settleCommand: (code: number) => void = () => undefined;
  const spawner: Spawner = {
    spawn(command, args, options) {
      calls.push(`spawn ${[command, ...args].join(' ')}${options.logFile === undefined ? '' : ` > ${options.logFile}`}`);
      if (options.env !== undefined) {
        const keys = ['PLAYWRIGHT_DEVICES_TARGET', 'IOS_UDID', 'IOS_RUNNER_ID', 'ANDROID_SERIAL', 'PLAYWRIGHT_DEVICES_CLEANUP_LIST'];
        calls.push(`  env ${keys.map((key) => `${key}=${options.env?.[key] ?? '-'}`).join(' ')}`);
      }
      let settle: (code: number) => void = () => undefined;
      const exited = new Promise<number>((resolve) => {
        settle = resolve;
      });
      const isCommand = options.inherit === true;
      commandRan ||= isCommand;
      if (isCommand && script.abortAtMs === undefined) settle(script.commandCode ?? 0);
      if (command === 'xcodebuild' && script.wdaExits !== undefined) spawned.push({ name: 'wda-exit', settle });
      spawned.push({ name: command, settle });
      const handle: Spawned = {
        pid: 100 + spawned.length,
        exited,
        kill: (signal = 'SIGTERM') => {
          killed.push(command);
          signals.push(`${command} ${signal}`);
          if (isCommand && signal === 'SIGINT') {
            commandStopsAt = now + (script.commandStopsAfterMs ?? 0);
            settleCommand = settle;
            if (commandStopsAt <= now) settle(130);
            return;
          }
          settle(143);
        },
      };
      return handle;
    },
    run(command, args, ceilingMs) {
      const line = `run ${[command, ...args].join(' ')}`;
      calls.push(line);
      if (ceilingMs !== undefined) runCeilings.set(line, ceilingMs);
      if (command === 'lsof') {
        const port = Number(/-iTCP:(\d+)/.exec(args.join(' '))?.[1]);
        const holder = script.held?.[port];
        return Promise.resolve({
          code: holder === undefined ? 1 : 0,
          stdout: holder === undefined ? '' : `COMMAND PID\n${holder}\n`,
          stderr: '',
        });
      }
      if (command === 'launchctl')
        return Promise.resolve({ code: 0, stdout: script.launchctl ?? 'state = running\nlast exit code = 0\n', stderr: '' });
      if (args.includes('list') && script.listFails !== undefined)
        return Promise.resolve({ code: 1, stdout: '', stderr: script.listFails });
      if (args.includes('uninstall') && script.uninstallFails !== undefined)
        return Promise.resolve({ code: 1, stdout: '', stderr: script.uninstallFails });
      if (command === 'adb' && script.adbFailsOn !== undefined && args.join(' ').includes(script.adbFailsOn))
        return Promise.resolve({ code: 1, stdout: '', stderr: 'error: device offline' });
      if (command === 'adb' && args.includes('pm') && args.includes('list'))
        return Promise.resolve({ code: 0, stdout: script.driverApps ?? '', stderr: '' });
      if (command === 'adb')
        return Promise.resolve({ code: 0, stdout: script.adbDevices ?? 'List of devices attached\nS\tdevice\n\n', stderr: '' });
      return Promise.resolve({ code: 0, stdout: '', stderr: '' });
    },
    request(method, url, body, ceilingMs) {
      const line = `${method} ${url}${body === undefined ? '' : ` ${JSON.stringify(body)}`}`;
      calls.push(line);
      if (ceilingMs !== undefined) ceilings.set(line, ceilingMs);
      if (url.endsWith('/status')) {
        statusLooks += 1;
        return Promise.resolve(statusLooks >= (script.wdaReadyFromLook ?? 1) ? '{"value":{"ready":true},"ready":true}' : null);
      }
      if (method === 'POST' && url.endsWith('/session')) return Promise.resolve('{"sessionId":"s1","value":{"sessionId":"s1"}}');
      // The tab card as the real iPhone Air listed it on its overview, 2026-12-30.
      if (url.endsWith('/element/card/rect'))
        return Promise.resolve(script.safariLeft === 'no-position' ? null : '{"value":{"x":70,"y":128,"width":280,"height":417.4}}');
      if (url.endsWith('/session/s1/actions') && script.safariLeft === 'overview') tabButtonBack = true;
      if (url.endsWith('/element/address/click') && script.safariLeft === 'scrolled') tabButtonBack = true;
      if (url.endsWith('/session/s1/url')) pageOpened = true;
      if (url.endsWith('/session/s1/actions') && pageOpened && script.pageUnderOverview === 'leaves') overviewLeft = true;
      if (url.endsWith('/element')) {
        const { value } = body as { value: string };
        const found = (id: string) => Promise.resolve(`{"value":{"ELEMENT":"${id}"}}`);
        const missing = Promise.resolve('{"value":{"error":"no such element"}}');
        if (script.lookupRefused === true && value === 'TabOverviewButton')
          return Promise.resolve('{"value":{"error":"invalid selector","message":"The session is gone"}}');
        if (value === 'TabOverviewButton') {
          if (script.safariLeft !== undefined && !tabButtonBack) return missing;
          return script.tabButton === false || (commandRan && script.tabButtonGoesAfterRun === true) ? missing : found('tabs');
        }
        if (value === "name == 'TabOverviewButton'") {
          if (pageOpened && script.pageUnderOverview !== undefined) return overviewLeft ? found('tabs') : missing;
          return tabButtonBack ? found('tabs') : missing;
        }
        // The real iPhone Air's WebDriverAgent, 2026-12-30: a predicate on `identifier` is refused, never matched.
        if (value.startsWith('identifier '))
          return Promise.resolve(
            '{"value":{"error":"unknown error","message":"The attribute \'identifier\' is unknown. Valid attribute names are: (UID, label, name, type, value)"}}',
          );
        if (value === "name BEGINSWITH 'TabOverviewItemView'" && pageOpened)
          return script.pageUnderOverview !== undefined && !overviewLeft ? found('card') : missing;
        if (value === "name BEGINSWITH 'TabOverviewItemView'")
          return ['overview', 'stuck-overview', 'no-position'].includes(script.safariLeft ?? '') ? found('card') : missing;
        if (value === 'name == "TabBarItemTitle" AND type == "XCUIElementTypeOther"')
          return script.safariLeft === 'scrolled' || script.safariLeft === 'stuck-scrolled' ? found('address') : missing;
        if (value.startsWith("label == 'New Tab'")) return script.menuShows === false ? missing : found('menu');
        if (value.startsWith("label == 'Close This Tab'")) return script.safariTabs === 0 ? missing : found('close-one');
        closeAllLooks += 1;
        if ((script.safariTabs ?? 1) < 2) return missing;
        if (closeAllLooks === 1) return found('close-all');
        return script.confirmShows === false ? missing : found('confirm');
      }
      if (url.endsWith('/json')) {
        if (script.iwdpReady === false) return Promise.resolve('[]');
        return Promise.resolve(
          JSON.stringify(
            Array.from({ length: (commandRan ? script.leftTabs : script.listedTabs) ?? 1 }, () => ({ webSocketDebuggerUrl: 'ws://x' })),
          ),
        );
      }
      return Promise.resolve('{}');
    },
    readFile(path) {
      if (path.endsWith('cleanup-android-S.txt')) {
        const list = (script.cleanupLists ?? []).shift() ?? null;
        return list === null ? Promise.reject(new Error('ENOENT')) : Promise.resolve(list);
      }
      if (path === '/etc/pf.shyden.conf') {
        const conf = script.pfConf === undefined ? 'block in quick proto tcp to port 9221:9322' : script.pfConf;
        return conf === null ? Promise.reject(new Error('ENOENT')) : Promise.resolve(conf);
      }
      if (path.endsWith('setup.json')) {
        const json =
          script.setupJson === undefined ? '{"team":"T","profile":"P","bundle":"org.example.Runner","builtAt":"x"}' : script.setupJson;
        return json === null ? Promise.reject(new Error('ENOENT')) : Promise.resolve(json);
      }
      if (path === DEVICE_LIST) return Promise.resolve(script.deviceList ?? deviceList(script.listedIphone));
      return Promise.resolve(script.wdaLog ?? '');
    },
    writeFile: () => Promise.resolve(),
    sleep(ms) {
      now += ms;
      if (now >= commandStopsAt) settleCommand(130);
      if (script.wdaExits !== undefined && now >= script.wdaExits.atMs)
        spawned.find((s) => s.name === 'wda-exit')?.settle(script.wdaExits.code);
      if (script.abortAtMs !== undefined && now >= script.abortAtMs) controller.abort();
      if (now > 600_000) return Promise.reject(new Error('slept past 10 minutes: a wait has no ceiling'));
      return Promise.resolve();
    },
    now: () => now,
    print(line) {
      printed.push(line);
    },
  };
  return { spawner, calls, ceilings, runCeilings, printed, killed, signals, signal: controller.signal, clock: () => now };
}

/** devicectl's uninstall of the runner the default setup.json names, on the default phone U. */
const UNINSTALL_RUNNER = 'run xcrun devicectl device uninstall app --device U org.example.Runner.xctrunner';

function options(over: Partial<StartOptions>, signal: AbortSignal): StartOptions {
  return {
    target: 'iphone',
    id: 'U',
    command: ['npx', 'playwright', 'test'],
    logDir: '/logs',
    stamp: '2026-11-26-0100-42',
    wdaDir: '/wda',
    env: { PATH: '/bin' },
    signal,
    ...over,
  };
}

const SAFARI_SESSION = 'POST http://127.0.0.1:8100/session {"capabilities":{"alwaysMatch":{"bundleId":"com.apple.mobilesafari"}}}';
const MENU = `POST http://127.0.0.1:8100/session/s1/element {"using":"predicate string","value":"label == 'New Tab' AND type == 'XCUIElementTypeButton'"}`;
const CLOSE_ALL = `POST http://127.0.0.1:8100/session/s1/element {"using":"predicate string","value":"(label BEGINSWITH 'Close All' OR label == 'Close Both Tabs') AND type == 'XCUIElementTypeButton'"}`;
const OPEN_MENU = [
  SAFARI_SESSION,
  'POST http://127.0.0.1:8100/session/s1/element {"using":"accessibility id","value":"TabOverviewButton"}',
  'POST http://127.0.0.1:8100/session/s1/wda/element/tabs/touchAndHold {"duration":1.2}',
  MENU,
];
const LEAVE_SAFARI = ['POST http://127.0.0.1:8100/wda/homescreen', 'DELETE http://127.0.0.1:8100/session/s1'];
const CLOSE_ONE =
  'POST http://127.0.0.1:8100/session/s1/element {"using":"predicate string","value":"label == \'Close This Tab\' AND type == \'XCUIElementTypeButton\'"}';
/** One tab open: the menu offers "Close This Tab" in place of "Close All", with no confirmation (shyden-labs/playwright-devices#158). */
const CLOSE_TABS_WITH_ONE_OPEN = [
  ...OPEN_MENU,
  CLOSE_ALL,
  CLOSE_ONE,
  'POST http://127.0.0.1:8100/session/s1/element/close-one/click',
  ...LEAVE_SAFARI,
];

describe('start iphone', () => {
  it('starts iproxy, WebDriverAgent and the Safari proxy, opens one tab, runs the command, then stops them in reverse', async () => {
    const fake = fakeSpawner({});
    const code = await start(options({}, fake.signal), fake.spawner);

    expect(code).toBe(0);
    expect(fake.calls).toEqual([
      'run lsof -nP -iTCP:8100 -sTCP:LISTEN',
      'run lsof -nP -iTCP:9222 -sTCP:LISTEN',
      'run launchctl print system/uk.co.shyden.pf',
      LIST_DEVICES,
      'spawn iproxy 8100 8100 -u U > /logs/iproxy-2026-11-26-0100-42.log',
      'spawn xcodebuild test-without-building -project /wda/src/WebDriverAgent.xcodeproj -scheme WebDriverAgentRunner -destination id=U -derivedDataPath /wda/derived > /logs/wda-2026-11-26-0100-42.log',
      'GET http://127.0.0.1:8100/status',
      ...CLOSE_TABS_WITH_ONE_OPEN,
      'spawn ios_webkit_debug_proxy -c U:9222 > /logs/iwdp-2026-11-26-0100-42.log',
      'POST http://127.0.0.1:8100/session {"capabilities":{}}',
      'POST http://127.0.0.1:8100/session/s1/url {"url":"http://127.0.0.1:9/"}',
      `POST http://127.0.0.1:8100/session/s1/element {"using":"predicate string","value":"name BEGINSWITH 'TabOverviewItemView'"}`,
      'DELETE http://127.0.0.1:8100/session/s1',
      'GET http://127.0.0.1:9222/json',
      'spawn npx playwright test',
      '  env PLAYWRIGHT_DEVICES_TARGET=iphone IOS_UDID=U IOS_RUNNER_ID=org.example.Runner.xctrunner ANDROID_SERIAL=- PLAYWRIGHT_DEVICES_CLEANUP_LIST=-',
      'GET http://127.0.0.1:9222/json',
      UNINSTALL_RUNNER,
    ]);
    expect(fake.killed).toEqual(['ios_webkit_debug_proxy', 'xcodebuild', 'iproxy']);
  });

  it('removes the WebDriverAgent runner, and the file copied into it, when a start fails after installing it (shyden-labs/playwright-devices#73)', async () => {
    const fake = fakeSpawner({ wdaReadyFromLook: Infinity });
    expect(await start(options({}, fake.signal), fake.spawner)).toBe(2);
    expect(fake.calls.at(-1)).toBe(UNINSTALL_RUNNER);
  });

  it('touches no app on the iPhone when it stopped before starting WebDriverAgent', async () => {
    const fake = fakeSpawner({ pfConf: null });
    await start(options({}, fake.signal), fake.spawner);
    expect(fake.calls.filter((call) => call.includes('devicectl'))).toEqual([]);
  });

  it("says so when the runner cannot be removed, keeping the command's exit code", async () => {
    const fake = fakeSpawner({ commandCode: 1, uninstallFails: 'ERROR: The device is locked.' });
    expect(await start(options({}, fake.signal), fake.spawner)).toBe(1);
    expect(fake.printed).toEqual([
      'playwright-devices: could not remove the WebDriverAgent runner org.example.Runner.xctrunner from U: ERROR: The device is locked.',
    ]);
  });

  it('closes every Safari tab through its tab menu before opening its own (shyden-labs/playwright-devices#76)', async () => {
    // Measured on the iPhone Air, 2026-11-29 07:25 WIB: with 3 to 5 tabs the long-pressed tab button offers
    // "Close All N Tabs", and the confirmation carries the same label; afterwards Safari has one blank tab.
    const fake = fakeSpawner({ safariTabs: 3 });
    expect(await start(options({}, fake.signal), fake.spawner)).toBe(0);
    const from = fake.calls.indexOf(SAFARI_SESSION);
    expect(fake.calls.slice(from, from + 10)).toEqual([
      ...OPEN_MENU,
      CLOSE_ALL,
      'POST http://127.0.0.1:8100/session/s1/element/close-all/click',
      CLOSE_ALL,
      'POST http://127.0.0.1:8100/session/s1/element/confirm/click',
      ...LEAVE_SAFARI,
    ]);
    expect(fake.calls[from + 10]).toBe('spawn ios_webkit_debug_proxy -c U:9222 > /logs/iwdp-2026-11-26-0100-42.log');
  });

  it('only puts the menu away when Safari shows its start page, with no tab to close (shyden-labs/playwright-devices#158)', async () => {
    const fake = fakeSpawner({ safariTabs: 0 });
    expect(await start(options({}, fake.signal), fake.spawner)).toBe(0);
    const from = fake.calls.indexOf(SAFARI_SESSION);
    const closing = [...OPEN_MENU, CLOSE_ALL, CLOSE_ONE, ...LEAVE_SAFARI];
    expect(fake.calls.slice(from, from + closing.length)).toEqual(closing);
  });

  it('closes the tabs a killed test left open, before stopping what reaches Safari (shyden-labs/playwright-devices#158)', async () => {
    const fake = fakeSpawner({ leftTabs: 2, commandCode: 1 });
    expect(await start(options({}, fake.signal), fake.spawner)).toBe(1);
    const ran = fake.calls.indexOf('spawn npx playwright test');
    expect(fake.calls.slice(ran + 2)).toEqual(['GET http://127.0.0.1:9222/json', ...CLOSE_TABS_WITH_ONE_OPEN, UNINSTALL_RUNNER]);
  });

  it("says so when those tabs cannot be closed, keeping the command's exit code and stopping everything (shyden-labs/playwright-devices#158)", async () => {
    const fake = fakeSpawner({ leftTabs: 2, tabButtonGoesAfterRun: true });
    expect(await start(options({}, fake.signal), fake.spawner)).toBe(0);
    expect(fake.printed).toEqual([
      'playwright-devices: 2 Safari tabs were left open: Safari shows no tab button (TabOverviewButton), so the tabs open before the run cannot be closed',
    ]);
    expect(fake.killed).toEqual(['ios_webkit_debug_proxy', 'xcodebuild', 'iproxy']);
  });

  it('leaves Safari alone when the proxy no longer answers after the run (shyden-labs/playwright-devices#158)', async () => {
    const fake = fakeSpawner({ commandCode: 1 });
    const request = fake.spawner.request.bind(fake.spawner);
    fake.spawner.request = (method, url, body) =>
      url.endsWith('/json') && fake.calls.includes('spawn npx playwright test') ? Promise.resolve(null) : request(method, url, body);
    expect(await start(options({}, fake.signal), fake.spawner)).toBe(1);
    expect(fake.printed).toEqual([]);
  });

  it('names why the tabs were left open even when it is not an Error (shyden-labs/playwright-devices#158)', async () => {
    const fake = fakeSpawner({ leftTabs: 2 });
    const request = fake.spawner.request.bind(fake.spawner);
    fake.spawner.request = (method, url, body) =>
      url.endsWith('/element') && fake.calls.includes('spawn npx playwright test')
        ? // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- a stand-in for a library that rejects with text
          Promise.reject('the phone went away')
        : request(method, url, body);
    expect(await start(options({}, fake.signal), fake.spawner)).toBe(0);
    expect(fake.printed).toEqual(['playwright-devices: 2 Safari tabs were left open: the phone went away']);
  });

  it("gives the Safari session 20 s, past WebDriverAgent's own 10 s wait for Safari to settle (shyden-labs/playwright-devices#76)", async () => {
    // Measured 2026-11-29 07:41 WIB: WebDriverAgent relaunched Safari, then waited for it to idle, and the 2 s
    // request ceiling gave up first; at 07:29 and 07:37 the same session took 2.5 s and 1.4 s.
    const fake = fakeSpawner({});
    await start(options({}, fake.signal), fake.spawner);
    expect(fake.ceilings.get(SAFARI_SESSION)).toBe(20_000);
  });

  it('gives every other answer about the old tabs 20 s too, as a long page makes each slow (shyden-labs/playwright-devices#201)', async () => {
    // Real iPhone Air, 2026-12-19: with a page of 1,500 lines left open, one lookup took about 1.7 s of snapshots
    // alone, and the 2 s request ceiling gave up on a menu that was showing.
    const fake = fakeSpawner({});
    await start(options({}, fake.signal), fake.spawner);
    // The look for a tab overview over the opened page is slow on a long page too (shyden-labs/playwright-devices#251).
    const lookForOverview = `POST http://127.0.0.1:8100/session/s1/element {"using":"predicate string","value":"name BEGINSWITH 'TabOverviewItemView'"}`;
    expect([...fake.ceilings]).toEqual([...CLOSE_TABS_WITH_ONE_OPEN, lookForOverview].map((call) => [call, 20_000]));
  });

  it("fails naming WebDriverAgent's error when it refuses a lookup, never calling it a missing tab button", async () => {
    const fake = fakeSpawner({ lookupRefused: true });
    expect(await start(options({}, fake.signal), fake.spawner)).toBe(2);
    expect(fake.printed).toContain(
      'playwright-devices: WebDriverAgent refused the lookup for TabOverviewButton (invalid selector: The session is gone)',
    );
  });

  it('fails naming it when Safari shows no tab button, and stops everything', async () => {
    const fake = fakeSpawner({ tabButton: false });
    expect(await start(options({}, fake.signal), fake.spawner)).toBe(2);
    expect(fake.printed).toContain(
      'playwright-devices: Safari shows no tab button (TabOverviewButton), so the tabs open before the run cannot be closed',
    );
    expect(fake.calls).toContain('DELETE http://127.0.0.1:8100/session/s1');
    expect(fake.killed).toEqual(['xcodebuild', 'iproxy']);
  });

  it('counts a lookup WebDriverAgent does not answer as nothing found', async () => {
    const fake = fakeSpawner({});
    const request = fake.spawner.request.bind(fake.spawner);
    fake.spawner.request = (method, url, body) => (url.endsWith('/element') ? Promise.resolve(null) : request(method, url, body));
    expect(await start(options({}, fake.signal), fake.spawner)).toBe(2);
    expect(fake.printed).toContain(
      'playwright-devices: Safari shows no tab button (TabOverviewButton), so the tabs open before the run cannot be closed',
    );
  });

  describe('when a run left Safari with its tab button hidden (shyden-labs/playwright-devices#251)', () => {
    const LOOK_TAB_BUTTON = 'POST http://127.0.0.1:8100/session/s1/element {"using":"accessibility id","value":"TabOverviewButton"}';
    const LOOK_CARD = `POST http://127.0.0.1:8100/session/s1/element {"using":"predicate string","value":"name BEGINSWITH 'TabOverviewItemView'"}`;
    const LOOK_ADDRESS =
      'POST http://127.0.0.1:8100/session/s1/element {"using":"predicate string","value":"name == \\"TabBarItemTitle\\" AND type == \\"XCUIElementTypeOther\\""}';
    const LOOK_BACK = `POST http://127.0.0.1:8100/session/s1/element {"using":"predicate string","value":"name == 'TabOverviewButton'"}`;
    const HOLD = 'POST http://127.0.0.1:8100/session/s1/wda/element/tabs/touchAndHold {"duration":1.2}';
    // Real iPhone Air, 2026-12-30: a touch at the card's centre left the overview; a tap on Done did not.
    const TOUCH_CARD =
      'POST http://127.0.0.1:8100/session/s1/actions {"actions":[{"type":"pointer","id":"finger","parameters":{"pointerType":"touch"},"actions":[{"type":"pointerMove","duration":0,"x":210,"y":337},{"type":"pointerDown"},{"type":"pause","duration":80},{"type":"pointerUp"}]}]}';

    it('on its tab overview, touches the tab card, then closes the tabs as usual', async () => {
      const fake = fakeSpawner({ safariLeft: 'overview' });
      expect(await start(options({}, fake.signal), fake.spawner)).toBe(0);
      const from = fake.calls.indexOf(LOOK_TAB_BUTTON);
      expect(fake.calls.slice(from, from + 6)).toEqual([
        LOOK_TAB_BUTTON,
        LOOK_CARD,
        'GET http://127.0.0.1:8100/session/s1/element/card/rect',
        TOUCH_CARD,
        LOOK_BACK,
        HOLD,
      ]);
    });

    it('on a scrolled page, taps the small address to bring the toolbar back, then closes the tabs as usual', async () => {
      const fake = fakeSpawner({ safariLeft: 'scrolled' });
      expect(await start(options({}, fake.signal), fake.spawner)).toBe(0);
      const from = fake.calls.indexOf(LOOK_TAB_BUTTON);
      expect(fake.calls.slice(from, from + 6)).toEqual([
        LOOK_TAB_BUTTON,
        LOOK_CARD,
        LOOK_ADDRESS,
        'POST http://127.0.0.1:8100/session/s1/element/address/click',
        LOOK_BACK,
        HOLD,
      ]);
    });

    it('fails at 5 s naming it when the tab button does not come back', async () => {
      const fake = fakeSpawner({ safariLeft: 'stuck-overview' });
      expect(await start(options({}, fake.signal), fake.spawner)).toBe(2);
      expect(fake.printed).toContain(
        "playwright-devices: Safari's tab button (TabOverviewButton) did not come back within 5 s of a touch on its tab card",
      );
      expect(fake.clock()).toBe(5_000);
      expect(fake.killed).toEqual(['xcodebuild', 'iproxy']);
    });

    it('fails at 5 s naming the small address when a scrolled page keeps its toolbar hidden', async () => {
      const fake = fakeSpawner({ safariLeft: 'stuck-scrolled' });
      expect(await start(options({}, fake.signal), fake.spawner)).toBe(2);
      expect(fake.printed).toContain(
        "playwright-devices: Safari's tab button (TabOverviewButton) did not come back within 5 s of a tap on its small address",
      );
      expect(fake.clock()).toBe(5_000);
    });

    it('touches the tab card when Safari opens the page under its tab overview, so the test sees the page', async () => {
      const fake = fakeSpawner({ pageUnderOverview: 'leaves' });
      expect(await start(options({}, fake.signal), fake.spawner)).toBe(0);
      const from = fake.calls.indexOf('POST http://127.0.0.1:8100/session/s1/url {"url":"http://127.0.0.1:9/"}');
      expect(fake.calls.slice(from + 1, from + 6)).toEqual([
        LOOK_CARD,
        'GET http://127.0.0.1:8100/session/s1/element/card/rect',
        TOUCH_CARD,
        LOOK_BACK,
        'DELETE http://127.0.0.1:8100/session/s1',
      ]);
    });

    it('fails at 5 s naming it when the tab overview stays over the opened page', async () => {
      const fake = fakeSpawner({ pageUnderOverview: 'stays' });
      expect(await start(options({}, fake.signal), fake.spawner)).toBe(2);
      expect(fake.printed).toContain(
        "playwright-devices: Safari's tab overview stayed over the test's page for 5 s after a touch on its tab card",
      );
      expect(fake.clock()).toBe(5_000);
    });

    it('fails naming it when WebDriverAgent gives no position for the tab card', async () => {
      const fake = fakeSpawner({ safariLeft: 'no-position' });
      expect(await start(options({}, fake.signal), fake.spawner)).toBe(2);
      expect(fake.printed).toContain(
        "playwright-devices: WebDriverAgent gave no position for Safari's tab card (card), so it cannot be touched",
      );
    });

    it('sends Safari home after a failed close, so the next start finds a normal tab', async () => {
      const fake = fakeSpawner({ safariLeft: 'stuck-overview' });
      expect(await start(options({}, fake.signal), fake.spawner)).toBe(2);
      const home = fake.calls.indexOf('POST http://127.0.0.1:8100/wda/homescreen');
      expect(home).toBeGreaterThan(fake.calls.indexOf(LOOK_CARD));
      expect(home).toBeLessThan(fake.calls.indexOf('DELETE http://127.0.0.1:8100/session/s1'));
    });
  });

  it("fails at 5 s when Safari's tab menu never shows", async () => {
    const fake = fakeSpawner({ menuShows: false });
    expect(await start(options({}, fake.signal), fake.spawner)).toBe(2);
    expect(fake.printed).toContain(
      "playwright-devices: Safari's tab menu (New Tab) did not show within 5 s of a long press on its tab button",
    );
    expect(fake.clock()).toBe(5_000);
  });

  it('fails at 5 s when the confirmation to close all tabs never shows', async () => {
    const fake = fakeSpawner({ safariTabs: 2, confirmShows: false });
    expect(await start(options({}, fake.signal), fake.spawner)).toBe(2);
    expect(fake.printed).toContain("playwright-devices: Safari's confirmation to close all tabs did not show within 5 s");
  });

  it('fails naming it when WebDriverAgent opens no Safari session to close its tabs', async () => {
    const fake = fakeSpawner({});
    const request = fake.spawner.request.bind(fake.spawner);
    fake.spawner.request = (method, url, body) =>
      method === 'POST' && url.endsWith('/session') && JSON.stringify(body).includes('mobilesafari')
        ? Promise.resolve(null)
        : request(method, url, body);
    expect(await start(options({}, fake.signal), fake.spawner)).toBe(2);
    expect(fake.printed).toContain(
      'playwright-devices: WebDriverAgent opened no Safari session at http://127.0.0.1:8100/session, so the tabs open before the run cannot be closed',
    );
  });

  it('fails at once, naming the count, when the proxy still lists more than one tab', async () => {
    const fake = fakeSpawner({ listedTabs: 2 });
    expect(await start(options({}, fake.signal), fake.spawner)).toBe(2);
    expect(fake.printed).toContain(
      "playwright-devices: Safari lists 2 tabs through the proxy; Playwright's connect waits for every tab and a background one never answers, so the run needs exactly one",
    );
    expect(fake.calls).not.toContain('spawn npx playwright test');
  });

  it("answers the command's own exit code, and still stops everything", async () => {
    const fake = fakeSpawner({ commandCode: 1 });
    expect(await start(options({}, fake.signal), fake.spawner)).toBe(1);
    expect(fake.killed).toEqual(['ios_webkit_debug_proxy', 'xcodebuild', 'iproxy']);
  });

  it('refuses a held port before starting anything, naming the holder', async () => {
    const fake = fakeSpawner({ held: { 8100: 'iproxy 4242 shyden 3u IPv4 TCP 127.0.0.1:8100 (LISTEN)' } });
    expect(await start(options({}, fake.signal), fake.spawner)).toBe(2);
    expect(fake.printed).toEqual(['playwright-devices: port 8100 is already held: iproxy 4242 shyden 3u IPv4 TCP 127.0.0.1:8100 (LISTEN)']);
    expect(fake.calls.filter((call) => call.startsWith('spawn'))).toEqual([]);
  });

  it('refuses to start when the port rule is missing', async () => {
    const fake = fakeSpawner({ pfConf: null });
    expect(await start(options({}, fake.signal), fake.spawner)).toBe(2);
    expect(fake.printed).toEqual(['playwright-devices: /etc/pf.shyden.conf does not block ports 9221-9322; install mac-setup/ first']);
    expect(fake.calls.filter((call) => call.startsWith('spawn'))).toEqual([]);
  });

  it('refuses to start when the port rule is not loaded', async () => {
    const fake = fakeSpawner({ launchctl: 'last exit code = 1' });
    expect(await start(options({}, fake.signal), fake.spawner)).toBe(2);
    expect(fake.printed).toEqual([
      "playwright-devices: the port rule's launchd job (uk.co.shyden.pf) has not loaded it; install mac-setup/ first",
    ]);
  });

  it('refuses to start before setup has built WebDriverAgent', async () => {
    const fake = fakeSpawner({ setupJson: null });
    expect(await start(options({}, fake.signal), fake.spawner)).toBe(2);
    expect(fake.printed).toEqual(['playwright-devices: no WebDriverAgent build in /wda; run `playwright-devices setup iphone` first']);
  });

  it.each([
    {
      state: 'has no developer disk image',
      script: { listedIphone: { tunnelState: 'connected', ddiServicesAvailable: false } },
      why: "the iPhone U has no developer disk image mounted (devicectl: connected, ddiServicesAvailable false), so nothing can drive it: unlock the phone and open Xcode's Devices and Simulators window until it shows the phone ready, then run again",
    },
    {
      state: 'is not listed',
      script: { listedIphone: null },
      why: 'devicectl does not list the iPhone U: plug it in, unlock it and tap Trust if it asks, then run again',
    },
    {
      state: 'cannot be read from a list in another form',
      script: { deviceList: '{"result":{}}' },
      why: `devicectl wrote no device list to ${DEVICE_LIST}, so the state of the iPhone U is unknown`,
    },
    {
      state: 'cannot be read from a file that is not JSON',
      script: { deviceList: '' },
      why: `devicectl wrote no device list to ${DEVICE_LIST}, so the state of the iPhone U is unknown`,
    },
    {
      state: 'cannot be read as devicectl fails',
      script: { listFails: 'ERROR: no CoreDevice service\n' },
      why: 'could not read the state of the iPhone U: ERROR: no CoreDevice service',
    },
  ])('starts nothing, naming why, when the iPhone $state (shyden-labs/playwright-devices#27)', async ({ script, why }) => {
    const fake = fakeSpawner(script);
    expect(await start(options({}, fake.signal), fake.spawner)).toBe(2);
    expect(fake.printed).toEqual([`playwright-devices: ${why}`]);
    expect(fake.calls.filter((call) => call.startsWith('spawn') || call.includes('uninstall'))).toEqual([]);
  });

  it('leaves a phone whose tunnel is not up to WebDriverAgent, as devicectl brings it up when asked (shyden-labs/playwright-devices#27)', async () => {
    const fake = fakeSpawner({ listedIphone: { tunnelState: 'disconnected', ddiServicesAvailable: false } });
    expect(await start(options({}, fake.signal), fake.spawner)).toBe(0);
  });

  it('gives each devicectl call 30 s (shyden-labs/playwright-devices#27)', async () => {
    const fake = fakeSpawner({});
    await start(options({}, fake.signal), fake.spawner);
    const devicectl = fake.calls.filter((call) => call.includes('devicectl'));
    expect(devicectl).toEqual([LIST_DEVICES, UNINSTALL_RUNNER]);
    expect(devicectl.map((call) => fake.runCeilings.get(call))).toEqual([30_000, 30_000]);
  });

  it("fails within 5 s of xcodebuild exiting, printing WebDriverAgent's reason and its log", async () => {
    const wdaLog = [
      'Testing started',
      'Testing failed:',
      '\tWebDriverAgentRunner-Runner (6053) encountered an error (The test runner failed to initialize for UI testing. (Underlying Error: Timed out while enabling automation mode.))',
    ].join('\n');
    const fake = fakeSpawner({ wdaReadyFromLook: Infinity, wdaExits: { code: 65, atMs: 63_000 }, wdaLog });

    expect(await start(options({}, fake.signal), fake.spawner)).toBe(2);
    expect(fake.clock()).toBeLessThanOrEqual(68_000);
    expect(fake.printed).toEqual([
      'playwright-devices: WebDriverAgent stopped (exit 65) before it answered: WebDriverAgentRunner-Runner (6053) encountered an error (The test runner failed to initialize for UI testing. (Underlying Error: Timed out while enabling automation mode.)); log: /logs/wda-2026-11-26-0100-42.log',
    ]);
    expect(fake.killed).toEqual(['xcodebuild', 'iproxy']);
  });

  it('names the log alone when it holds no failure line', async () => {
    const fake = fakeSpawner({ wdaReadyFromLook: Infinity, wdaExits: { code: 70, atMs: 5_000 }, wdaLog: 'nothing useful' });
    expect(await start(options({}, fake.signal), fake.spawner)).toBe(2);
    expect(fake.printed).toEqual([
      'playwright-devices: WebDriverAgent stopped (exit 70) before it answered; log: /logs/wda-2026-11-26-0100-42.log',
    ]);
  });

  it('fails at 180 s when WebDriverAgent never answers', async () => {
    const fake = fakeSpawner({ wdaReadyFromLook: Infinity });
    expect(await start(options({}, fake.signal), fake.spawner)).toBe(2);
    expect(fake.clock()).toBe(180_000);
    expect(fake.printed).toEqual(['playwright-devices: WebDriverAgent did not answer at http://127.0.0.1:8100/status within 180 s']);
    expect(fake.killed).toEqual(['xcodebuild', 'iproxy']);
  });

  it('fails at 30 s when Safari shows no tab through the proxy', async () => {
    const fake = fakeSpawner({ iwdpReady: false });
    expect(await start(options({}, fake.signal), fake.spawner)).toBe(2);
    expect(fake.printed).toEqual([
      'playwright-devices: ios_webkit_debug_proxy (a Safari tab) did not answer at http://127.0.0.1:9222/json within 30 s',
    ]);
    expect(fake.killed).toEqual(['ios_webkit_debug_proxy', 'xcodebuild', 'iproxy']);
  });

  it('fails naming it when WebDriverAgent opens no session to show Safari, and stops everything', async () => {
    const fake = fakeSpawner({});
    const request = fake.spawner.request.bind(fake.spawner);
    fake.spawner.request = (method, url, body) =>
      method === 'POST' && url.endsWith('/session') && !JSON.stringify(body).includes('mobilesafari')
        ? Promise.resolve(null)
        : request(method, url, body);
    expect(await start(options({}, fake.signal), fake.spawner)).toBe(2);
    expect(fake.printed).toEqual([
      'playwright-devices: WebDriverAgent opened no session at http://127.0.0.1:8100/session, so Safari has no tab',
    ]);
    expect(fake.killed).toEqual(['ios_webkit_debug_proxy', 'xcodebuild', 'iproxy']);
  });

  it('lets an unexpected failure through, after stopping what it started', async () => {
    const fake = fakeSpawner({});
    const spawn = fake.spawner.spawn.bind(fake.spawner);
    fake.spawner.spawn = (command, args, spawnOptions) => {
      if (command === 'xcodebuild') throw new Error('spawn xcodebuild ENOENT');
      return spawn(command, args, spawnOptions);
    };
    await expect(start(options({}, fake.signal), fake.spawner)).rejects.toThrow('spawn xcodebuild ENOENT');
    expect(fake.killed).toEqual(['iproxy']);
  });

  it('stops everything and answers 130 when interrupted while waiting for WebDriverAgent', async () => {
    const fake = fakeSpawner({ wdaReadyFromLook: Infinity, abortAtMs: 10_000 });
    expect(await start(options({}, fake.signal), fake.spawner)).toBe(130);
    expect(fake.killed).toEqual(['xcodebuild', 'iproxy']);
  });

  it('stops the command too when interrupted while it runs', async () => {
    const fake = fakeSpawner({ abortAtMs: 0 });
    const controller = new AbortController();
    const run = start(options({}, controller.signal), fake.spawner);
    await new Promise((resolve) => setTimeout(resolve, 0));
    controller.abort();
    expect(await run).toBe(130);
    expect(fake.killed).toEqual(['npx', 'ios_webkit_debug_proxy', 'xcodebuild', 'iproxy']);
    expect(fake.calls.at(-1)).toBe(UNINSTALL_RUNNER);
  });
});

describe('start, interrupted while the command runs (shyden-labs/playwright-devices#73)', () => {
  // Measured 2026-11-29 07:45 WIB: after Ctrl-C, start stopped the phone's side at once, while the test's own
  // teardown (which removes what the run put on the phone) still needed it.
  const interrupt = async (script: Parameters<typeof fakeSpawner>[0]) => {
    const fake = fakeSpawner({ abortAtMs: 0, ...script });
    const controller = new AbortController();
    const run = start(options({}, controller.signal), fake.spawner);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const interruptedAt = fake.clock();
    controller.abort();
    return { fake, code: await run, interruptedAt };
  };

  it("passes Ctrl-C to the command and stops the phone's side only once the command has finished its teardown", async () => {
    const { fake, code, interruptedAt } = await interrupt({ commandStopsAfterMs: 12_000 });
    expect(code).toBe(130);
    expect(fake.signals).toEqual(['npx SIGINT', 'ios_webkit_debug_proxy SIGTERM', 'xcodebuild SIGTERM', 'iproxy SIGTERM']);
    expect(fake.clock() - interruptedAt).toBeGreaterThanOrEqual(12_000);
  });

  it("stops a command still running 60 s after Ctrl-C, naming it, then the phone's side", async () => {
    const { fake, code } = await interrupt({ commandStopsAfterMs: Infinity });
    expect(code).toBe(130);
    expect(fake.signals.slice(0, 2)).toEqual(['npx SIGINT', 'npx SIGKILL']);
    expect(fake.printed).toContain('playwright-devices: npx playwright test was still running 60 s after Ctrl-C, so it was stopped');
  });
});

/** What `start android` removes from phone S, given the paths a run listed (shyden-labs/playwright-devices#73). */
const ANDROID_CLEANUP = (paths: string[], driverApps: string[] = []) => [
  ...paths.flatMap((path) => [
    `run adb -s S shell rm -f ${path}`,
    `run adb -s S shell am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d file://${path}`,
  ]),
  'run adb -s S shell rm -rf /data/local/tmp/dalvik-cache /data/local/tmp/chrome-command-line',
  'run adb -s S shell pm list packages com.microsoft.playwright.androiddriver',
  ...driverApps.map((app) => `run adb -s S shell pm uninstall ${app}`),
  'run rm -f /wda/cleanup-android-S.txt',
];

describe('start android', () => {
  it('runs the command for the listed phone with its serial and a cleanup list, cleaning the phone before and after', async () => {
    const fake = fakeSpawner({ commandCode: 3 });
    expect(await start(options({ target: 'android', id: 'S' }, fake.signal), fake.spawner)).toBe(3);
    expect(fake.calls).toEqual([
      'run adb devices',
      ...ANDROID_CLEANUP([]),
      'spawn npx playwright test',
      '  env PLAYWRIGHT_DEVICES_TARGET=android IOS_UDID=- IOS_RUNNER_ID=- ANDROID_SERIAL=S PLAYWRIGHT_DEVICES_CLEANUP_LIST=/wda/cleanup-android-S.txt',
      ...ANDROID_CLEANUP([]),
    ]);
  });

  it("removes every file the run listed, and Playwright's driver apps, once the command ends (shyden-labs/playwright-devices#73)", async () => {
    // Measured 2026-11-29 08:03 WIB: Playwright cuts a test's fixture teardown at its first wait after Ctrl-C, so a
    // run's own cleanup never ran; start, outside the test process, removes what the run listed.
    const listed = '/sdcard/Download/device-journey.txt\n/sdcard/Pictures/device-journey.png\n';
    const fake = fakeSpawner({
      cleanupLists: [null, listed],
      driverApps: 'package:com.microsoft.playwright.androiddriver\npackage:com.microsoft.playwright.androiddriver.test\n',
    });
    await start(options({ target: 'android', id: 'S' }, fake.signal), fake.spawner);
    const after = fake.calls.indexOf('spawn npx playwright test') + 2;
    expect(fake.calls.slice(after)).toEqual(
      ANDROID_CLEANUP(
        ['/sdcard/Download/device-journey.txt', '/sdcard/Pictures/device-journey.png'],
        ['com.microsoft.playwright.androiddriver', 'com.microsoft.playwright.androiddriver.test'],
      ),
    );
  });

  it('removes what a crashed run listed before starting the command', async () => {
    const fake = fakeSpawner({ cleanupLists: ['/sdcard/Download/old.txt\n', null] });
    await start(options({ target: 'android', id: 'S' }, fake.signal), fake.spawner);
    expect(fake.calls.slice(1, 1 + ANDROID_CLEANUP(['/sdcard/Download/old.txt']).length)).toEqual(
      ANDROID_CLEANUP(['/sdcard/Download/old.txt']),
    );
  });

  it('cleans the phone after Ctrl-C too, once the command has stopped', async () => {
    const fake = fakeSpawner({ abortAtMs: 0, cleanupLists: [null, '/sdcard/Download/device-journey.txt\n'] });
    const controller = new AbortController();
    const run = start(options({ target: 'android', id: 'S' }, controller.signal), fake.spawner);
    await new Promise((resolve) => setTimeout(resolve, 0));
    controller.abort();
    expect(await run).toBe(130);
    expect(fake.calls.slice(-ANDROID_CLEANUP(['x']).length)).toEqual(ANDROID_CLEANUP(['/sdcard/Download/device-journey.txt']));
  });

  it('keeps the list and names what it could not remove when the phone does not answer, keeping the exit code', async () => {
    const fake = fakeSpawner({
      commandCode: 1,
      cleanupLists: [null, '/sdcard/Download/device-journey.txt\n'],
      adbFailsOn: 'rm -f /sdcard',
    });
    expect(await start(options({ target: 'android', id: 'S' }, fake.signal), fake.spawner)).toBe(1);
    expect(fake.printed).toContain(
      'playwright-devices: could not remove /sdcard/Download/device-journey.txt from S: error: device offline; the next start tries again',
    );
    expect(fake.calls.at(-1)).not.toBe('run rm -f /wda/cleanup-android-S.txt');
  });

  it('refuses a phone adb does not list as ready', async () => {
    const fake = fakeSpawner({ adbDevices: 'List of devices attached\nS\tunauthorized\n' });
    expect(await start(options({ target: 'android', id: 'S' }, fake.signal), fake.spawner)).toBe(2);
    expect(fake.printed).toEqual(['playwright-devices: adb lists no device S ready: plug it in and allow USB debugging']);
  });
});
