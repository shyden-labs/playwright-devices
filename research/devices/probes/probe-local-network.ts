// Probe (shyden-labs/playwright-devices#169 AC1): which of Chrome's DevTools permission calls lets a page on the real
// Android phone load from this Mac's LAN address. Playwright's grantPermissions(['local-network-access']) sends
// localNetworkAccess, localNetwork and loopbackNetwork together, and Chrome 159 refused that call with
// "Permission can't be granted in current context". Each candidate is tried alone, then a real page.goto
// shows whether the page loads. Measurement only: no retry. Run through run-journey.zsh with PROBE= (android-cdp).
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { chromium } from '@playwright/test';
import { trustedBin } from '../../../scripts/trusted-bin.ts';
import { lanBaseURL } from '../../../src/devices/lan.ts';

const S = process.env.ANDROID_SERIAL ?? '3b402284';
const adb = (...a: string[]) => execFileSync(trustedBin('adb'), ['-s', S, ...a], { encoding: 'utf8', timeout: 30_000 });

const server = createServer((_request, response) => {
  response.setHeader('content-type', 'text/html');
  response.end('<!doctype html><title>lan</title><h1>lan page</h1>');
});
await new Promise<void>((done) => server.listen(0, '0.0.0.0', done));
const address = server.address();
const port = typeof address === 'object' && address !== null ? address.port : 0;
const origin = new URL(lanBaseURL(port)).origin;
console.log(
  `chrome ${adb('shell', 'dumpsys', 'package', 'com.android.chrome').match(/versionName=(\S+)/)?.[1] ?? 'unknown'}; origin ${origin}`,
);

adb('shell', 'am', 'force-stop', 'com.android.chrome');
adb('forward', 'tcp:9230', 'localabstract:chrome_devtools_remote');
adb('shell', 'am', 'start', '-n', 'com.android.chrome/com.google.android.apps.chrome.Main', '-d', 'about:blank');
const t0 = Date.now();
while (!adb('shell', 'cat', '/proc/net/unix').includes('@chrome_devtools_remote') && Date.now() - t0 < 30_000);
const browser = await chromium.connectOverCDP('http://127.0.0.1:9230', { timeout: 30_000 });
const [context] = browser.contexts();
if (context === undefined) throw new Error('no context');
const cdp = await browser.newBrowserCDPSession();

type Attempt = { label: string; call: () => Promise<unknown> };
const attempts: Attempt[] = [
  { label: 'none (baseline)', call: () => Promise.resolve() },
  ...['localNetworkAccess', 'localNetwork', 'loopbackNetwork'].map((name) => ({
    label: `grantPermissions [${name}]`,
    call: () => cdp.send('Browser.grantPermissions', { permissions: [name] as never, origin }),
  })),
  ...['local-network-access', 'local-network', 'loopback-network'].map((name) => ({
    label: `setPermission {name: ${name}} granted`,
    call: () => cdp.send('Browser.setPermission', { permission: { name }, setting: 'granted', origin }),
  })),
];

// One attempt after another: a recursive run, not a loop. Each starts from reset permissions on a new page.
const run = async (index: number): Promise<void> => {
  const attempt = attempts[index];
  if (attempt === undefined) return;
  await cdp.send('Browser.resetPermissions', {}).catch(() => undefined);
  let grant = 'ok';
  try {
    await attempt.call();
  } catch (error) {
    grant = `refused: ${(error as Error).message.split('\n')[0] ?? ''}`;
  }
  const page = await context.newPage();
  let load: string;
  try {
    await page.goto(`${origin}/`, { timeout: 15_000 });
    load = `loaded "${(await page.locator('h1').textContent()) ?? ''}"`;
  } catch (error) {
    load = `failed: ${(error as Error).message.split('\n')[0] ?? ''}`;
  }
  await page.close();
  console.log(`${attempt.label}: grant ${grant}; page ${load}`);
  await run(index + 1);
};
try {
  await run(0);
} finally {
  await cdp.send('Browser.resetPermissions', {}).catch(() => undefined);
  await browser.close();
  adb('forward', '--remove', 'tcp:9230');
  adb('shell', 'am', 'force-stop', 'com.android.chrome');
  server.close();
}
