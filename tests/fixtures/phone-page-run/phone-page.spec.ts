/**
 * On a phone project the `page` and `session` fixtures come from the phone alone: the stand-in connection
 * below replaces the real phone, so a test that reaches its body proves no desktop browser was launched.
 */
import type { DeviceSession } from '../../../src/devices/device-session.ts';
import { expect, test as phones } from '../../../src/devices/phones.ts';

const phonePage = { stands: 'for the phone page' };
const standIn = { page: phonePage } as unknown as DeviceSession;

const test = phones.extend({
  // Playwright reads the fixture's dependencies from its first parameter, which must be an object pattern.
  // eslint-disable-next-line no-empty-pattern
  phoneConnection: async ({}, use) => {
    await use(standIn);
  },
});

test("the phone's page and session, with no desktop browser installed", ({ page, session }) => {
  expect(page).toBe(phonePage);
  expect(session).toBe(standIn);
});
