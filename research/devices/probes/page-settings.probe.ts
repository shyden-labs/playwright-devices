/**
 * What Playwright's page.emulateMedia, page.setViewportSize and page.clock do on each phone route
 * (shyden-labs/playwright-devices#120, shyden-labs/playwright-devices#121, shyden-labs/playwright-devices#105), and what
 * the phone's own dark mode and arrow keys do (shyden-labs/playwright-devices#119).
 * Measures only: each call's answer or error is written down, and a test fails only when the page
 * cannot be read at all.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Page, TestInfo } from '@playwright/test';
import { expect, test } from '../journey-fixture.ts';

const CALL_CEILING_MS = 15_000;

/** What a call answered, its error's first line, or that it never answered. */
async function outcome(call: () => Promise<unknown>): Promise<string> {
  const started = Date.now();
  let timer: NodeJS.Timeout | undefined;
  const ceiling = new Promise<string>((resolve) => {
    timer = setTimeout(() => {
      resolve(`no answer within ${CALL_CEILING_MS} ms`);
    }, CALL_CEILING_MS);
  });
  const answer = call().then(
    (value) => `answered ${value === undefined ? 'nothing' : JSON.stringify(value)}`,
    (error: unknown) => `failed: ${String(error).split('\n').slice(0, 3).join(' | ')}`,
  );
  const said = await Promise.race([answer, ceiling]);
  clearTimeout(timer);
  return `${said} (${Date.now() - started} ms)`;
}

/** The page's own reading of the modes, with a colour its style sheet computes from them. */
function readModes(): object {
  if (!document.getElementById('modes')) {
    const style = document.createElement('style');
    style.id = 'modes';
    style.textContent = ':root{--seen:rgb(1,1,1)}@media (prefers-color-scheme:dark){:root{--seen:rgb(2,2,2)}}#probe{color:var(--seen)}';
    const probe = document.createElement('i');
    probe.id = 'probe';
    document.head.append(style);
    document.body.append(probe);
  }
  return {
    dark: matchMedia('(prefers-color-scheme: dark)').matches,
    reduced: matchMedia('(prefers-reduced-motion: reduce)').matches,
    colour: getComputedStyle(document.getElementById('probe') as HTMLElement).color,
  };
}

function readSizes(): object {
  return {
    inner: [innerWidth, innerHeight],
    visual: [visualViewport?.width, visualViewport?.height, visualViewport?.scale],
    screen: [screen.width, screen.height],
    ratio: devicePixelRatio,
    narrow: matchMedia('(max-width: 360px)').matches,
  };
}

/** Runs each named step in turn and keeps what it said. */
async function measure(testInfo: TestInfo, steps: [string, () => Promise<unknown>][]): Promise<void> {
  const lines: string[] = [];
  for (const [name, step] of steps) lines.push(`${name}: ${await outcome(step)}`);
  const body = lines.join('\n');
  console.log(body);
  await testInfo.attach('measured', { body, contentType: 'text/plain' });
  expect(lines[0]).toContain('answered');
}

const modes = (page: Page) => () => page.evaluate(readModes);

test('emulateMedia', async ({ page }, testInfo) => {
  await page.goto('/journey.html');
  await measure(testInfo, [
    ['before', modes(page)],
    ['ask dark', () => page.emulateMedia({ colorScheme: 'dark' })],
    ['dark', modes(page)],
    ['reload', () => page.reload().then(() => undefined)],
    ['dark after a reload', modes(page)],
    ['ask light', () => page.emulateMedia({ colorScheme: 'light' })],
    ['light', modes(page)],
    ['ask reduce', () => page.emulateMedia({ reducedMotion: 'reduce' })],
    ['reduce', modes(page)],
    ['ask no-preference', () => page.emulateMedia({ reducedMotion: 'no-preference' })],
    ['no-preference', modes(page)],
    ['ask none', () => page.emulateMedia({ colorScheme: null, reducedMotion: null })],
    ['none', modes(page)],
  ]);
});

test('setViewportSize', async ({ page }, testInfo) => {
  await page.goto('/journey.html');
  const sizes = () => page.evaluate(readSizes);
  await measure(testInfo, [
    ['before', sizes],
    ['viewportSize', () => Promise.resolve(page.viewportSize())],
    ['ask 320 by 568', () => page.setViewportSize({ width: 320, height: 568 })],
    ['narrow', sizes],
    ['ask 1280 by 800', () => page.setViewportSize({ width: 1280, height: 800 })],
    ['wide', sizes],
  ]);
});

test('clock', async ({ page }, testInfo) => {
  await page.goto('/journey.html');
  const read = () => page.evaluate(() => ({ now: new Date().toISOString(), fired: (window as unknown as { fired?: number }).fired ?? 0 }));
  await measure(testInfo, [
    ['before', read],
    ['install', () => page.clock.install({ time: new Date('2030-01-01T00:00:00Z') })],
    ['reload', () => page.reload().then(() => undefined)],
    ['installed', read],
    ['pauseAt', () => page.clock.pauseAt(new Date('2030-01-01T01:00:00Z'))],
    ['paused', read],
    ['paused, read again', read],
    ['set a 10 s timer', () => page.evaluate(() => void setTimeout(() => ((window as unknown as { fired: number }).fired = 1), 10_000))],
    ['runFor 9 s', () => page.clock.runFor(9_000)],
    ['before the timer', read],
    ['runFor 2 s', () => page.clock.runFor(2_000)],
    ['after the timer', read],
    ['fastForward 1 min', () => page.clock.fastForward('01:00')],
    ['forwarded', read],
    ['resume', () => page.clock.resume()],
    ['wait', () => new Promise((resolve) => setTimeout(resolve, 1_500))],
    ['resumed', read],
  ]);
});

const run = promisify(execFile);
const adb = async (...args: string[]): Promise<string> =>
  (await run('adb', ['-s', process.env.ANDROID_SERIAL ?? '', 'shell', ...args])).stdout.trim();

/** One WebDriverAgent call, on its current session when the path asks for it. */
async function wda(path: string, body: object): Promise<unknown> {
  const base = process.env.WDA_URL ?? 'http://127.0.0.1:8100';
  const { sessionId } = (await (await fetch(`${base}/status`)).json()) as { sessionId: string };
  const answer = await fetch(`${base}${path.replace(':session', sessionId)}`, { method: 'POST', body: JSON.stringify(body) });
  return ((await answer.json()) as { value: unknown }).value;
}

/** The phone's own switches, as `page.emulateMedia`'s real equivalent (shyden-labs/playwright-devices#120). */
test("the phone's own dark mode and reduced motion", async ({ page }, testInfo) => {
  const iphone = testInfo.project.name === 'iphone';
  const appearance = (name: 'dark' | 'light') => () =>
    iphone ? wda('/wda/device/appearance', { name }) : adb('cmd', 'uimode', 'night', name === 'dark' ? 'yes' : 'no');
  const pause = () => page.waitForTimeout(1_500);
  await page.goto('/journey.html');
  await measure(testInfo, [
    ['before', modes(page)],
    ['phone dark', appearance('dark')],
    ['wait', pause],
    ['dark', modes(page)],
    ['phone light', appearance('light')],
    ['wait', pause],
    ['light', modes(page)],
    ...(iphone
      ? []
      : ([
          ['animator scale before', () => adb('settings', 'get', 'global', 'animator_duration_scale')],
          ['animations off', () => adb('settings', 'put', 'global', 'animator_duration_scale', '0')],
          ['wait', pause],
          ['animations off, read', modes(page)],
          ['animations on', () => adb('settings', 'put', 'global', 'animator_duration_scale', '1')],
          ['wait', pause],
          ['animations on, read', modes(page)],
        ] as [string, () => Promise<unknown>][])),
  ]);
});

/** Arrow keys as the phone's own hardware-key events (shyden-labs/playwright-devices#119): USB HID usages 0x50 and 0x4F. */
test('arrow keys', async ({ page }, testInfo) => {
  const iphone = testInfo.project.name === 'iphone';
  const press = (usage: number, code: string) => () =>
    iphone ? wda('/session/:session/wda/performIoHidEvent', { page: 7, usage, duration: 0.05 }) : adb('input', 'keyevent', code);
  await page.goto('/journey.html');
  const read = () => page.evaluate(() => (window as unknown as { keys: string[] }).keys.join(' '));
  await measure(testInfo, [
    [
      'listen',
      () =>
        page.evaluate(() => {
          const keys: string[] = [];
          (window as unknown as { keys: string[] }).keys = keys;
          document.addEventListener('keydown', (event) => keys.push(`${event.key}${event.isTrusted ? '' : ' (not real)'}`), true);
        }),
    ],
    // Over android-cdp the tablet's page saw no keys at all (round 50509228320): whether it had focus.
    ['page has focus', () => page.evaluate(() => document.hasFocus())],
    ['ArrowLeft', press(0x50, 'KEYCODE_DPAD_LEFT')],
    ['ArrowRight', press(0x4f, 'KEYCODE_DPAD_RIGHT')],
    ['wait', () => page.waitForTimeout(1_000)],
    ['the page saw', read],
    ['one real tap', () => page.mouse.click(200, 200)],
    ['page has focus after a tap', () => page.evaluate(() => document.hasFocus())],
    ['ArrowLeft after a tap', press(0x50, 'KEYCODE_DPAD_LEFT')],
    ['ArrowRight after a tap', press(0x4f, 'KEYCODE_DPAD_RIGHT')],
    ['wait', () => page.waitForTimeout(1_000)],
    ['the page saw after a tap', read],
  ]);
});
