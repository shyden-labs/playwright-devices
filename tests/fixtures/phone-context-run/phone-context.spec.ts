/**
 * Sets a cookie through `context`, as a project's own test does: on the desktop it is kept, and on the phone project
 * it fails by name, never going to a desktop browser the phone knows nothing of (shyden-labs/playwright-devices#132).
 * The same for a page opened from `browser` (shyden-labs/playwright-devices#207).
 */
import { expect, test } from '../../../src/devices/phones.ts';

test('a cookie set on the context', async ({ context }) => {
  await context.addCookies([{ name: 'desk', value: 'open', url: 'http://127.0.0.1:9/' }]);
  expect((await context.cookies()).map(({ name, value }) => `${name}=${value}`)).toEqual(['desk=open']);
});

test('a page opened from the browser', async ({ browser }) => {
  const page = await browser.newPage();
  expect(page.url()).toBe('about:blank');
});

test('a page opened from a context of the browser', async ({ browser }) => {
  const context = await browser.newContext();
  expect((await context.newPage()).url()).toBe('about:blank');
});
