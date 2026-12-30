/**
 * The real outside effects behind `connectPhone` (shyden-labs/playwright-devices#54):
 * Playwright's CDP and Android connections, WebDriverAgent, adb and devicectl.
 */
import { appendFile, rm } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { createConnection, type AddressInfo } from 'node:net';
import { basename } from 'node:path';
import { _android, chromium, webkit } from '@playwright/test';
import { removePlaywrightDriver, requireChromeDebugApp, startChromeCold, stopChromeAfterPlaywright } from './android-chrome-start.ts';
import { dumpCacheRemover } from './android-native.ts';
import type { Adb } from './finger-scroll.ts';
import type { ConnectedTab, SafariTab, SafariTabs } from './ios-tabs.ts';
import type { ConnectEffects } from './phone-connect.ts';
import { awaitLateAnswers } from './safari-late-answers.ts';
import { restartSafari } from './safari-restart.ts';
import { connectWda } from './wda-client.ts';

/** No adb or devicectl call the fixture makes takes long; a hung one (uiautomator on an emulator, 2026-11-18) fails naming itself. */
const CALL_CEILING_MS = 30_000;

/** Runs `file args`, answering stdout; a failure is `describe`d with stderr, or the error when stderr is empty. */
function run(file: string, args: string[], describe: (stopped: boolean) => string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: CALL_CEILING_MS, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) reject(new Error(`${describe(error.killed === true)}: ${stderr || error.message}`));
      else resolve(stdout);
    });
  });
}

function adbFor(serial: string): Adb {
  const after = ` after ${CALL_CEILING_MS} ms`;
  return (args) => run('adb', ['-s', serial, ...args], (stopped) => `adb ${args.join(' ')} failed${stopped ? after : ''}`);
}

async function copyToIphone(udid: string, runnerId: string, file: string): Promise<void> {
  const args = ['devicectl', 'device', 'copy', 'to', '--device', udid, '--domain-type', 'appDataContainer'];
  args.push('--domain-identifier', runnerId, '--source', file, '--destination', `Documents/${basename(file)}`);
  await run('xcrun', args, () => `could not put ${file} on the iPhone ${udid}`);
}

async function copyToSimulator(udid: string, runnerId: string, file: string): Promise<void> {
  const why = () => `could not put ${file} on the simulator ${udid}`;
  const container = (await run('xcrun', ['simctl', 'get_app_container', udid, runnerId, 'data'], why)).trim();
  await run('cp', [file, `${container}/Documents/${basename(file)}`], why);
}

async function removeFromSimulator(udid: string, runnerId: string, file: string): Promise<void> {
  const why = () => `could not remove ${file} from the simulator ${udid}`;
  const container = (await run('xcrun', ['simctl', 'get_app_container', udid, runnerId, 'data'], why)).trim();
  await rm(`${container}/Documents/${basename(file)}`, { force: true });
}

/**
 * Drives one Safari tab: Playwright attaches to every tab an address lists as it connects, so it is given an address
 * on this Mac that lists this one alone (shyden-labs/playwright-devices#158).
 */
async function connectSafariTab(tab: SafariTab): Promise<ConnectedTab> {
  const server = createServer((_request, response) => {
    response.setHeader('content-type', 'application/json').end(JSON.stringify([tab]));
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject).listen(0, '127.0.0.1', resolve);
  });
  try {
    const browser = await webkit.connectOverCDP(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    const [page] = browser.contexts().flatMap((context) => context.pages());
    if (page === undefined) throw new Error(`Playwright reached no page at ${tab.webSocketDebuggerUrl}`);
    return { page, release: () => browser.close() };
  } finally {
    // Only the connecting reads the list.
    server.close();
  }
}

function safariTabs(url: string): SafariTabs {
  return {
    list: async () => (await (await fetch(new URL('/json', url))).json()) as SafariTab[],
    connect: connectSafariTab,
  };
}

/** A server on this Mac's loopback accepts at once; two seconds of silence is no server. */
const LOOPBACK_CEILING_MS = 2000;

export const REAL_EFFECTS: ConnectEffects = {
  // A connect, then closed at once: whether the project's server answers where adb reverse sends the phone.
  answersOnLoopback: (port) =>
    new Promise((resolve) => {
      const socket = createConnection({ host: '127.0.0.1', port });
      socket
        .once('connect', () => {
          socket.destroy();
          resolve(true);
        })
        .once('error', () => {
          resolve(false);
        })
        .setTimeout(LOOPBACK_CEILING_MS, () => {
          socket.destroy();
          resolve(false);
        });
    }),
  restartSafari: (wdaUrl, proxyUrl) => restartSafari(wdaUrl, proxyUrl),
  awaitLateAnswers: (url) => awaitLateAnswers(url),
  webkitOverCDP: (url) => webkit.connectOverCDP(url),
  safariTabs,
  chromiumOverCDP: (url) => chromium.connectOverCDP(url),
  androidDevices: () => _android.devices(),
  connectWda: (url) => connectWda({ url }),
  adbFor,
  copyToIphone,
  copyToSimulator,
  removeFromSimulator,
  startChrome: (adb, port) => startChromeCold({ adb, port }),
  requireChromeDebugApp: (adb) => requireChromeDebugApp(adb),
  stopChromeAfterPlaywright: (adb) => stopChromeAfterPlaywright(adb),
  removePlaywrightDriver: (adb) => removePlaywrightDriver(adb),
  appendLine: (file, line) => appendFile(file, `${line}\n`, 'utf8'),
  dumpCacheRemover: (adb) => dumpCacheRemover(adb),
};
