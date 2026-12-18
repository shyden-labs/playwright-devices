// Probe (shyden-labs/playwright-devices#169 AC1, part 2): Chrome 159 refused every DevTools permission grant for the
// LAN origin ("Permission can't be granted in current context": the origin is not a secure context). Two ways
// round it, each measured by a real page.goto on the real Android phone: (a) the same page at http://localhost
// through adb reverse (a secure context; shyden-labs/playwright-devices#123), (b) the LAN page with Chrome started
// with --disable-features=LocalNetworkAccessChecks. Measurement only: no retry. Run through run-journey.zsh with PROBE=.
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { chromium } from '@playwright/test';
import { trustedBin } from '../../../scripts/trusted-bin.ts';
import { lanBaseURL } from '../../../src/devices/lan.ts';

const S = process.env.ANDROID_SERIAL ?? '3b402284';
const COMMAND_LINE = '/data/local/tmp/chrome-command-line';
const BASE_FLAGS = '_ --disable-fre --no-default-browser-check --no-first-run';
const adb = (...a: string[]) => execFileSync(trustedBin('adb'), ['-s', S, ...a], { encoding: 'utf8', timeout: 30_000 });

const server = createServer((_request, response) => {
  response.setHeader('content-type', 'text/html');
  response.end('<!doctype html><title>lan</title><h1>lan page</h1>');
});
await new Promise<void>((done) => server.listen(0, '0.0.0.0', done));
const address = server.address();
const port = typeof address === 'object' && address !== null ? address.port : 0;

/** Starts Chrome cold with `flags` on its command line, opens `url` in a new page, and says what loaded. */
async function attempt(label: string, flags: string, url: string): Promise<void> {
  adb('shell', 'am', 'force-stop', 'com.android.chrome');
  adb('shell', `echo "${flags}" > ${COMMAND_LINE}`);
  adb('forward', 'tcp:9230', 'localabstract:chrome_devtools_remote');
  adb('shell', 'am', 'start', '-n', 'com.android.chrome/com.google.android.apps.chrome.Main', '-d', 'about:blank');
  const t0 = Date.now();
  while (!adb('shell', 'cat', '/proc/net/unix').includes('@chrome_devtools_remote') && Date.now() - t0 < 30_000);
  const browser = await chromium.connectOverCDP('http://127.0.0.1:9230', { timeout: 30_000 });
  try {
    const [context] = browser.contexts();
    if (context === undefined) throw new Error('no context');
    const page = await context.newPage();
    let load: string;
    try {
      await page.goto(url, { timeout: 15_000 });
      load = `loaded "${(await page.locator('h1').textContent()) ?? ''}"`;
    } catch (error) {
      load = `failed: ${(error as Error).message.split('\n')[0] ?? ''}`;
    }
    console.log(`${label} (${url}): ${load}`);
    await page.close();
  } finally {
    await browser.close();
    adb('forward', '--remove', 'tcp:9230');
  }
}

const lan = `${new URL(lanBaseURL(port)).origin}/`;
console.log(
  `chrome ${adb('shell', 'dumpsys', 'package', 'com.android.chrome').match(/versionName=(\S+)/)?.[1] ?? 'unknown'}; debug_app ${adb('shell', 'settings', 'get', 'global', 'debug_app').trim()}`,
);
try {
  await attempt('baseline, LAN', BASE_FLAGS, lan);
  adb('reverse', `tcp:${port}`, `tcp:${port}`);
  await attempt('(a) localhost through adb reverse', BASE_FLAGS, `http://localhost:${port}/`);
  adb('reverse', '--remove', `tcp:${port}`);
  await attempt('(b) LAN with LocalNetworkAccessChecks off', `${BASE_FLAGS} --disable-features=LocalNetworkAccessChecks`, lan);
} finally {
  adb('reverse', '--remove-all');
  adb('shell', 'rm', '-f', COMMAND_LINE);
  adb('shell', 'am', 'force-stop', 'com.android.chrome');
  server.close();
}
