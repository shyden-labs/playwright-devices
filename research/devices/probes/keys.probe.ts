/**
 * Measures shyden-labs/playwright-devices#104 on a phone: Space and a single
 * letter reach the page through the phone's own keyboard, and Tab fails by
 * name. A measurement, never part of the shared journey.
 */
import { expect, test } from '../journey-fixture.ts';

test('Space and a letter reach the page through the phone keyboard; Tab is refused by name', async ({ page }) => {
  await page.goto('/journey.html');
  await page.getByLabel('Name').tap();
  await page.keyboard.type('Ana');
  await page.keyboard.press('Space');
  await page.getByLabel('Name').press('b');
  await expect.soft(page.getByLabel('Name')).toHaveValue('Ana b');
  await expect.soft(page.getByTestId('typed-result')).toHaveText('Hello, Ana b');
  const tab = await page.keyboard.press('Tab').then(
    () => 'no error',
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  );
  test.info().annotations.push({ type: 'Tab', description: tab });
  console.log(`keys probe: Tab -> ${tab}`);
  expect.soft(tab).toMatch(/Tab/);
});
