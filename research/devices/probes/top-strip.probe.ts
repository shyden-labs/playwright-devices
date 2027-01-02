/**
 * Which taps near the top of the screen Safari turns into a click (shyden-labs/playwright-devices#38). On the iPhone
 * Duo simulator the page runs up to the screen's top edge, and a tap with its centre 11 px down reached the page, as
 * touchstart and touchend, but pressed nothing (round 50501941368). Measures only: the one thing it fails on is a tap
 * 100 px down that does not click, as then the probe itself is wrong.
 */
import type { Page } from '@playwright/test';
import { expect, test } from '../journey-fixture.ts';

/** Lays a sheet over the page that records what it gets, at its height in what shows. */
function laySheet(): void {
  document.getElementById('sheet')?.remove();
  const sheet = document.createElement('div');
  sheet.id = 'sheet';
  sheet.style.cssText = 'position:fixed;inset:0;z-index:9999;background:#fffc';
  const seen: string[] = [];
  (window as unknown as { sheetSaw: string[] }).sheetSaw = seen;
  for (const type of ['touchstart', 'touchend', 'touchcancel', 'click']) {
    sheet.addEventListener(type, () => seen.push(type));
  }
  document.body.append(sheet);
}

/** One real tap `y` px down what shows, and what the sheet got within a second. */
async function tapAt(page: Page, y: number): Promise<string> {
  await page.evaluate(laySheet);
  await page.mouse.click(100, y);
  await page.waitForTimeout(1_000);
  const saw = await page.evaluate(() => (window as unknown as { sheetSaw: string[] }).sheetSaw.join(' '));
  const scrollY = await page.evaluate(() => Math.round(window.scrollY));
  await page.evaluate(() => document.getElementById('sheet')?.remove());
  return `y ${y}: ${saw || 'nothing'}; scrollY ${scrollY}`;
}

test('taps near the top edge, the keyboard down', async ({ page }, testInfo) => {
  await page.goto('/journey.html');
  const lines: string[] = [];
  for (const y of [3, 7, 11, 15, 20, 25, 30, 40, 50, 60, 100]) lines.push(await tapAt(page, y));
  await testInfo.attach('taps near the top edge', { body: lines.join('\n'), contentType: 'text/plain' });
  console.log(lines.join('\n'));
  expect(lines.at(-1)).toContain('click');
});

test('taps near the top edge, the keyboard up', async ({ page }, testInfo) => {
  await page.goto('/journey.html');
  const lines: string[] = [];
  for (const y of [7, 11, 20, 30, 40, 100]) {
    await page.getByLabel('Name').pressSequentially('a');
    lines.push(await tapAt(page, y));
  }
  await testInfo.attach('taps near the top edge', { body: lines.join('\n'), contentType: 'text/plain' });
  console.log(lines.join('\n'));
  expect(lines.at(-1)).toContain('click');
});
