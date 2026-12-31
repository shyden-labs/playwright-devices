/**
 * One device's session for the unchanged journey (shyden-labs/playwright-devices#7):
 * the page the test drives, the native steps, the finger scroll, and the
 * teardown, built from parts the fixture connects. Every input is real: iOS
 * through WebDriverAgent, Android through `adb shell input`.
 */
import { basename } from 'node:path';
import type { Page } from '@playwright/test';
import {
  androidChooseFile,
  androidChooseOption,
  androidChoosePhoto,
  androidClosePicker,
  connectAndroidScreen,
  stageAndroidFile,
} from './android-native.ts';
import { androidScreenMapOf } from './android-page-map.ts';
import { androidFingerScroll, iosFingerScroll, type Adb, type IosSwiper } from './finger-scroll.ts';
import { shotMarkerReader } from './marker-in-shot.ts';
import { screenMapOf, type MarkerReader } from './screen-marker.ts';
import { iosChooseFile, iosChooseOption, iosChoosePhoto, iosClosePicker, type FileInFiles, type NativeScreen } from './ios-native.ts';
import { androidTabs } from './android-tabs.ts';
import { iosTabs, type SafariTab, type SafariTabs, type TabSwitcher } from './ios-tabs.ts';
import { realInputPage, type RealInput } from './real-input-page.ts';

/** What the journey's fixtures hand the test. */
export interface DeviceSession {
  page: Page;
  nativeChoose: (option: string) => Promise<void>;
  nativeChooseFile: () => Promise<void>;
  nativeChoosePhoto: () => Promise<void>;
  fingerScroll: () => Promise<void>;
  /** The device's screen as PNG bytes, kept as evidence when a test fails. */
  screenshot: () => Promise<Buffer>;
  /** The device's own description of its screen (WebDriverAgent's source, or a uiautomator dump). */
  screenSource: () => Promise<string>;
  /** Further evidence for a failure, each a named text: Android's touches sent and its crash and event logs. */
  moreEvidence: () => Promise<{ name: string; body: string }[]>;
  /** Shuts a picker a failed step left open, then releases the device; call it in the fixture's teardown. */
  close: () => Promise<void>;
}

/** Runs `first`, then `last` whatever happened, and reports `first`'s failure. */
async function thenAlways(first: () => Promise<void>, last: () => Promise<void>): Promise<void> {
  try {
    await first();
  } finally {
    await last();
  }
}

/** The WebDriverAgent client, as the iOS session uses it. */
export type IosDevice = BannerClearer &
  MarkerReader &
  IosSwiper &
  NativeScreen &
  TabSwitcher & { screenshot(): Promise<Buffer>; source(): Promise<string>; close(): Promise<void> };

/** What clearing Safari's banners needs of WebDriverAgent (shyden-labs/playwright-devices#170). */
export type BannerClearer = RealInput & { dismissSafariBanners(): Promise<string[]> };

export interface IosSessionOptions {
  /** Safari's one tab at the start, reached through ios_webkit_debug_proxy. */
  page: Page;
  /** The same tab in the proxy's list. */
  tab: SafariTab;
  /** Finds and drives the tabs a test opens (shyden-labs/playwright-devices#158). */
  safari: SafariTabs;
  wda: IosDevice;
  baseURL: string;
  /** Where the journey's document sits in Files, and its name there. */
  file: FileInFiles;
}

/**
 * How far down Safari presses nothing on a page that starts at the top of the screen: 64 points down did not click and 65
 * did (iPhone Duo simulator, iOS 27.1, round 50521705919). Neither WebDriverAgent, whose status bar there is 223 by 317,
 * nor the page, whose safe area is 0, says so (shyden-labs/playwright-devices#215).
 */
const STATUS_BAR_POINTS = 65;

export function iosSession({ page, tab, safari, wda, baseURL, file }: IosSessionOptions): DeviceSession {
  const tabs = iosTabs({
    first: { page, tab },
    safari,
    switcher: wda,
    wrap: (raw, requireFront) => {
      // Safari slid a banner over the page a few seconds after it loaded and the journey's typing failed
      // (shyden-labs/playwright-devices#170), so each action first clears the banners, once (shyden-labs/playwright-devices#161).
      const beforeInput = async (): Promise<void> => {
        await requireFront();
        await wda.dismissSafariBanners();
      };
      // On the real iPhone Air forced colours never reached the page, with no error (shyden-labs/playwright-devices#120,
      // issuecomment-8210526914); every other media setting did.
      return realInputPage(raw, {
        phone: 'the iPhone',
        input: wda,
        readScreenMap: screenMapOf(raw, shotMarkerReader(wda)),
        beforeInput,
        underStatusBar: STATUS_BAR_POINTS,
        baseURL,
        cannotEmulate: { forcedColors: 'active' },
      });
    },
  });
  return {
    page: tabs.page,
    nativeChoose: (option) => iosChooseOption(wda, option),
    nativeChooseFile: () => iosChooseFile(wda, file),
    nativeChoosePhoto: () => iosChoosePhoto(wda),
    fingerScroll: () => iosFingerScroll(wda),
    screenshot: () => wda.screenshot(),
    screenSource: () => wda.source(),
    moreEvidence: () => Promise.resolve([]),
    close: () =>
      thenAlways(
        () => iosClosePicker(wda),
        () => thenAlways(tabs.closeOpened, () => wda.close()),
      ),
  };
}

export interface AndroidSessionOptions {
  /** Chrome's page; its taps and keys are DevTools-injected, so the stand-in sends them through adb. */
  page: Page;
  adb: Adb;
  baseURL: string;
  /** The journey's document and photo, on this Mac. */
  files: { document: string; photo: string };
  /** Lists each file put on the phone for `start`'s cleanup (shyden-labs/playwright-devices#73). */
  recordStaged?: (path: string) => Promise<void>;
}

/** Stages the journey's files on the phone (the pickers list only indexed files), and answers the session. */
export async function androidSession({ page, adb, baseURL, files, recordStaged }: AndroidSessionOptions): Promise<DeviceSession> {
  const screen = connectAndroidScreen({ adb });
  const removeDocument = await stageAndroidFile(adb, files.document, '/sdcard/Download', recordStaged);
  // A photo that cannot be staged takes the staged document with it: a failed start leaves nothing on the phone (shyden-labs/playwright-devices#73).
  const removePhoto = await stageAndroidFile(adb, files.photo, '/sdcard/Pictures', recordStaged).catch(async (error: unknown) => {
    await removeDocument();
    throw error;
  });
  const tabs = androidTabs({
    first: page,
    wrap: (raw, requireFront) => {
      const { readScreenMap, beforeInput: readScreenAfresh } = androidScreenMapOf(raw, screen);
      const beforeInput = async (): Promise<void> => {
        await requireFront();
        await readScreenAfresh();
      };
      return realInputPage(raw, { phone: 'the Android phone', input: screen, readScreenMap, beforeInput, baseURL });
    },
  });
  return {
    page: tabs.page,
    nativeChoose: (option) => androidChooseOption(screen, option),
    nativeChooseFile: () => androidChooseFile(screen, basename(files.document)),
    nativeChoosePhoto: () => androidChoosePhoto(screen),
    fingerScroll: () => androidFingerScroll(adb),
    screenshot: () => screen.screenshot(),
    screenSource: () => screen.source(),
    moreEvidence: async () => [
      { name: 'touches sent', body: screen.touchesSent().join('\n') },
      { name: 'device log', body: await screen.deviceLog() },
      { name: 'memory killer log', body: await screen.memoryLog() },
      { name: "Chrome's views (dumpsys activity top)", body: await screen.chromeViews() },
    ],
    close: () =>
      thenAlways(
        () => androidClosePicker(screen),
        () => thenAlways(tabs.closeOpened, () => thenAlways(removeDocument, removePhoto)),
      ),
  };
}

/** Runs `body` as one named step of the test (Playwright's `test.step` in the fixture). */
export type NamedStep = (name: string, body: () => Promise<void>) => Promise<void>;

/**
 * The same session with each native step run inside a step named for it, so a
 * slow stage's report shows which native step took the time.
 */
export function withNamedSteps(session: DeviceSession, step: NamedStep): DeviceSession {
  return {
    ...session,
    nativeChoose: (option) => step(`native: choose "${option}"`, () => session.nativeChoose(option)),
    nativeChooseFile: () => step('native: choose a file', session.nativeChooseFile),
    nativeChoosePhoto: () => step('native: choose a photo', session.nativeChoosePhoto),
    fingerScroll: () => step('native: finger scroll', session.fingerScroll),
  };
}

/** How a phone is driven: Safari through WebDriverAgent, or Chrome over CDP or Playwright's Android support. */
export type Route = 'ios-webkit' | 'android-cdp' | 'android-playwright';

/** The touches a page recorded as `window.touchesSeen`, none if it records none; run in the page by `page.evaluate`. */
export function touchesSeen(view: { touchesSeen?: string[] } = window as unknown as { touchesSeen?: string[] }): string[] {
  return view.touchesSeen ?? [];
}
