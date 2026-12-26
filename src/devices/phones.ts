/**
 * `@shyden-labs/playwright-devices/phones` (shyden-labs/playwright-devices#54):
 * a project's own Playwright tests on the real iPhone and the real Android
 * phone, every tap and key the phone's own. Projects come from
 * `phoneProjects()`; the phone opens pages at `use.baseURL`, which
 * `lanBaseURL(port)` gives; `playwright-devices start` starts the device side.
 */
import { fileURLToPath } from 'node:url';
import { test as base, type Page } from '@playwright/test';
import { touchesSeen, withNamedSteps, type DeviceSession } from './device-session.ts';
import { desktopPage, desktopSession } from './desktop-session.ts';
import { connectPhone, type PhoneFiles } from './phone-connect.ts';
import { refusingBrowser, refusingContext } from './phone-context.ts';
import { REAL_EFFECTS } from './phone-effects.ts';
import { isPhoneProject } from './phone-projects.ts';

export { expect } from '@playwright/test';
export { lanBaseURL } from './lan.ts';
export { PHONE_PROJECTS, phoneGroup, phoneProjects } from './phone-projects.ts';
export type { PhoneFiles } from './phone-connect.ts';

const shipped = (name: string) => fileURLToPath(new URL(`./phone-files/${name}`, import.meta.url));

/** The files the pickers offer unless a project sets `phoneFiles` with `test.use`. */
export const DEFAULT_PHONE_FILES: PhoneFiles = { document: shipped('device-journey.txt'), photo: shipped('device-journey.png') };

export interface PhoneFixtures {
  /** The files the native pickers offer: absolute paths. On the iPhone, `nativeChoosePhoto` picks the Photo Library's first photo, so `photo` is used on Android only. */
  phoneFiles: PhoneFiles;
  /** The connected phone's session on a phone project; none on a desktop project, which connects nothing. */
  phoneConnection: DeviceSession | undefined;
  /**
   * The page `page` hands a test: on a desktop project a new page of Playwright's own context, a tap there being
   * a click; on each project `phoneProjects()` makes, the connected phone's page alone, so a phone run launches no
   * desktop browser (shyden-labs/playwright-devices#157).
   */
  devicePage: Page;
  /** The phone's session, or on a desktop project the same steps as a person takes them at a desktop browser. */
  session: DeviceSession;
  nativeChoose: DeviceSession['nativeChoose'];
  nativeChooseFile: DeviceSession['nativeChooseFile'];
  nativeChoosePhoto: DeviceSession['nativeChoosePhoto'];
  fingerScroll: DeviceSession['fingerScroll'];
}

export const test = base.extend<PhoneFixtures>({
  phoneFiles: [DEFAULT_PHONE_FILES, { option: true }],
  phoneConnection: async ({ baseURL, phoneFiles }, use, testInfo) => {
    if (!isPhoneProject(testInfo.project.name)) {
      await use(undefined);
      return;
    }
    if (baseURL === undefined) throw new Error('set use.baseURL to lanBaseURL(<port>): the phone opens pages there');
    const connection = await connectPhone(testInfo.project.name, process.env, baseURL, phoneFiles, REAL_EFFECTS);
    const session = withNamedSteps(connection.session, (name, body) => base.step(name, body));
    try {
      await use(session);
      // The phone's own screen, before teardown closes anything: Playwright's screenshot shows only the page.
      if (testInfo.status !== testInfo.expectedStatus) {
        await testInfo.attach('device screen at failure', { body: await session.screenshot(), contentType: 'image/png' });
        await testInfo.attach('device screen source at failure', { body: await session.screenSource(), contentType: 'text/xml' });
        // The touches a page records as `window.touchesSeen` (the journey does), so a missed tap shows where it went.
        const touches = await session.page.evaluate(touchesSeen, undefined).then(
          (seen) => seen.join('\n'),
          (error: unknown) => `the page could not be read: ${String(error)}`,
        );
        await testInfo.attach('touches the page saw', { body: touches, contentType: 'text/plain' });
        const more = await session.moreEvidence();
        await Promise.all(more.map(({ name, body }) => testInfo.attach(name, { body, contentType: 'text/plain' })));
      }
    } finally {
      try {
        await session.close();
      } finally {
        await connection.disconnect();
      }
    }
  },
  // One spec on the phones and every desktop browser (shyden-labs/playwright-devices#68): on a desktop project
  // the page is Playwright's own, whose input is already real there, with a tap made a click. An option, so each
  // phone project's `use` replaces it with one that asks only for the phone: Playwright resolves a fixture's
  // dependencies before it runs, so asking for its `context` here would launch a desktop browser on a phone run
  // too (shyden-labs/playwright-devices#157).
  devicePage: [
    async ({ context }, use) => {
      await use(desktopPage(await context.newPage()));
    },
    { option: true },
  ],
  // For the whole worker, as Playwright's own is; its `context` is made from this one (shyden-labs/playwright-devices#207).
  browser: [
    async ({ browser }, use, workerInfo) => {
      await use(isPhoneProject(workerInfo.project.name) ? refusingBrowser(browser) : browser);
    },
    { scope: 'worker' },
  ],
  // Only a phone test that asks for `context` or `browser` still launches a desktop browser: Playwright makes its own first, and
  // will not let a project's `use` replace it as it does `devicePage` (shyden-labs/playwright-devices#132).
  context: async ({ context }, use, testInfo) => {
    await use(isPhoneProject(testInfo.project.name) ? refusingContext(context) : context);
  },
  // Never Playwright's own `page`, which would launch the project's desktop browser before the phone's page is used.
  page: async ({ devicePage }, use) => {
    await use(devicePage);
  },
  session: async ({ phoneConnection, page, phoneFiles }, use) => {
    if (phoneConnection !== undefined) {
      await use(phoneConnection);
      return;
    }
    const session = desktopSession({ page, files: phoneFiles });
    try {
      await use(session);
    } finally {
      await session.close();
    }
  },
  nativeChoose: async ({ session }, use) => {
    await use(session.nativeChoose);
  },
  nativeChooseFile: async ({ session }, use) => {
    await use(session.nativeChooseFile);
  },
  nativeChoosePhoto: async ({ session }, use) => {
    await use(session.nativeChoosePhoto);
  },
  fingerScroll: async ({ session }, use) => {
    await use(session.fingerScroll);
  },
});
