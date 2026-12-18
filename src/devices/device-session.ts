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
import { screenMapOf, type MarkerReader } from './screen-marker.ts';
import { iosChooseFile, iosChooseOption, iosChoosePhoto, iosClosePicker, type FileInFiles, type NativeScreen } from './ios-native.ts';
import { realInputPage, type RealInput } from './real-input-page.ts';
import type { Box } from './screen-map.ts';
import type { ScreenPoint } from './wda-client.ts';

/** What the journey's fixtures hand the test. */
export interface DeviceSession {
  page: Page;
  nativeChoose: (option: string) => Promise<void>;
  nativeChooseFile: () => Promise<void>;
  nativeChoosePhoto: () => Promise<void>;
  fingerScroll: () => Promise<void>;
  /** The device's screen as PNG bytes, kept as evidence when a test fails. */
  screenshot: () => Promise<Buffer>;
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
export type IosDevice = BannerClearer & MarkerReader & IosSwiper & NativeScreen & { screenshot(): Promise<Buffer>; close(): Promise<void> };

/** What clearing Safari's banners needs of WebDriverAgent (shyden-labs/playwright-devices#170). */
export type BannerClearer = RealInput & { dismissSafariBanners(): Promise<string[]> };

/**
 * Clears Safari's banners before each real input on the iPhone: before a tap's screen point is read (the tap
 * itself then lands where the point was read), and before typing, a key or a swipe. Safari slid a banner over the
 * page a few seconds after it loaded and the journey's typing failed (shyden-labs/playwright-devices#170).
 */
export function withSafariBannersCleared(
  wda: BannerClearer,
  readScreenMap: () => Promise<(box: Box) => ScreenPoint>,
): { input: RealInput; readScreenMap: () => Promise<(box: Box) => ScreenPoint> } {
  const cleared = async <T>(action: () => Promise<T>): Promise<T> => {
    await wda.dismissSafariBanners();
    return action();
  };
  return {
    input: {
      tapAt: (point) => wda.tapAt(point),
      typeText: (text) => cleared(() => wda.typeText(text)),
      pressKey: (key) => cleared(() => wda.pressKey(key)),
      swipe: (from, to) => cleared(() => wda.swipe(from, to)),
    },
    readScreenMap: () => cleared(readScreenMap),
  };
}

export interface IosSessionOptions {
  /** Safari's one tab, reached through ios_webkit_debug_proxy. */
  page: Page;
  wda: IosDevice;
  baseURL: string;
  /** Where the journey's document sits in Files, and its name there. */
  file: FileInFiles;
}

export function iosSession({ page, wda, baseURL, file }: IosSessionOptions): DeviceSession {
  const { input, readScreenMap } = withSafariBannersCleared(wda, screenMapOf(page, wda));
  return {
    page: realInputPage(page, { input, readScreenMap, baseURL }),
    nativeChoose: (option) => iosChooseOption(wda, option),
    nativeChooseFile: () => iosChooseFile(wda, file),
    nativeChoosePhoto: () => iosChoosePhoto(wda),
    fingerScroll: () => iosFingerScroll(wda),
    screenshot: () => wda.screenshot(),
    close: () =>
      thenAlways(
        () => iosClosePicker(wda),
        () => wda.close(),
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
  return {
    page: realInputPage(page, { input: screen, readScreenMap: androidScreenMapOf(page, screen), baseURL }),
    nativeChoose: (option) => androidChooseOption(screen, option),
    nativeChooseFile: () => androidChooseFile(screen, basename(files.document)),
    nativeChoosePhoto: () => androidChoosePhoto(screen),
    fingerScroll: () => androidFingerScroll(adb),
    screenshot: () => screen.screenshot(),
    close: () =>
      thenAlways(
        () => androidClosePicker(screen),
        () => thenAlways(removeDocument, removePhoto),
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

/** The ways the journey reaches a phone's browser. */
/** How a phone is driven: Safari through WebDriverAgent, or Chrome over CDP or Playwright's Android support. */
export type Route = 'ios-webkit' | 'android-cdp' | 'android-playwright';
