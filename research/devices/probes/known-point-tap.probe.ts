// Probe (shyden-labs/playwright-devices#240), Android only: run by research/devices/ci/run-android-emulator.zsh.
import { test } from '../journey-fixture.ts';
import { REAL_EFFECTS } from '../../../src/devices/phone-effects.ts';
import { readViewport } from '../../../src/devices/android-page-map.ts';
import { connectAndroidScreen } from '../../../src/devices/android-native.ts';

// shyden-labs/playwright-devices#240 (round 52416593514, Chrome 159): with the keyboard bar up, aiming a box's
// client y under Chrome's toolbar landed right on the pixel_9 (offsetTop 187) and 264 px low on the pixel_tablet
// (offsetTop 131). This sends taps to known screen points with the bar up and keeps the client y the page saw for
// each, beside offsetTop, scrollY and Chrome's page area, so where client y 0 sits on the screen is measured, not
// assumed. A tap may move focus or close the keyboard: each record keeps the viewport the page had when it landed.
test('where a touch at a known screen point lands with the keyboard bar up', async ({ page }, testInfo) => {
  const serial = process.env.ANDROID_SERIAL;
  if (serial === undefined || serial === '') throw new Error('ANDROID_SERIAL names no emulator: this probe reads Chrome on Android');
  const adb = REAL_EFFECTS.adbFor(serial);
  await page.goto('/journey.html');
  await page.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { touchesSeen: string[] }).touchesSeen = seen;
    document.addEventListener(
      'pointerdown',
      (e) => {
        const view = window.visualViewport;
        seen.push(JSON.stringify({ clientY: e.clientY, offsetTop: view?.offsetTop, pageTop: view?.pageTop, scrollY: window.scrollY }));
      },
      true,
    );
  });
  await page.getByLabel('Name').tap();
  await page.keyboard.type('Ana');
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const area = await connectAndroidScreen({ adb }).pageArea();
  const viewport = await page.evaluate(readViewport);
  const top = area.toolbar === undefined ? area.y : area.toolbar.y + area.toolbar.height;
  const bottom = area.coveredFrom ?? area.y + area.height;
  const x = Math.round(area.x + area.width / 2);
  const sent: number[] = [];
  for (const fraction of [0.15, 0.5, 0.85]) {
    const y = Math.round(top + (bottom - top) * fraction);
    sent.push(y);
    await adb(['shell', 'input', 'tap', String(x), String(y)]);
    await new Promise((resolve) => setTimeout(resolve, 700));
  }
  testInfo.annotations.push({
    type: 'known-point taps with the bar up',
    description: JSON.stringify({
      area,
      viewport,
      x,
      sent,
      seen: await page.evaluate(() => (window as unknown as { touchesSeen: string[] }).touchesSeen),
    }),
  });
});
