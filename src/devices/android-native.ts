/**
 * Real touches on Android's own pickers, the steps a person takes
 * (shyden-labs/playwright-devices#7, AC 4; steps measured on the OnePlus
 * CPH2653, Android 16, Chrome 157, 2026-11-18).
 *
 * Pickers are read with a uiautomator dump, Chrome's page area from its own views, and both are touched with
 * `adb shell input tap`, Android's own input service.
 */
import { basename } from 'node:path';
import { centreOfFirstDescribed, centreOfText } from './android-screen.ts';
import { chromeViews } from './android-views.ts';
import { androidSwipeArgs, type Adb } from './finger-scroll.ts';
import type { ScreenPoint, ScreenRect, WdaClock } from './wda-client.ts';
import { realClock } from './clock.ts';

/**
 * Prints the dump to adb's output instead of a file on the phone.
 * Assumed, not yet measured on the phone: the first device run checks it.
 */
export const DUMP_COMMAND = ['exec-out', 'uiautomator', 'dump', '/dev/tty'];

/** Lists Chrome's own views, thirty times faster than a dump (see android-views.ts). */
const VIEWS_COMMAND = ['shell', 'dumpsys', 'activity', 'top'];

/** How often a wait reads the screen again. */
const POLL_MS = 250;

/** The same ceiling as iOS's native pickers: the slowest measured opened in 26 s. */
const NATIVE_CEILING_MS = 60_000;

/**
 * The folder Android's runtime makes for `uiautomator`, which the screen dumps run (measured on the OPPO CPH2653,
 * 2026-11-29: one bare dump created it, an empty arm64 folder of 7 KB, and nothing removed it).
 */
export const DUMP_CACHE = '/data/local/tmp/dalvik-cache';

/**
 * Answers what removes the screen dumps' folder when a run ends: always, since a crashed or stopped run leaves it for
 * the next (shyden-labs/playwright-devices#73).
 */
export function dumpCacheRemover(adb: Adb): Promise<() => Promise<void>> {
  return Promise.resolve(async () => {
    await adb(['shell', 'rm', '-rf', DUMP_CACHE]);
  });
}

/** Chrome's page area, under its toolbar (measured on the OnePlus CPH2653, Chrome 157, 2026-11-20). */
const PAGE_AREA_ID = 'compositor_view_holder';

/**
 * The opaque part of the bar Chrome shows above the keyboard (saved passwords, cards, addresses), drawn inside its
 * page area. Measured on the OPPO CPH2653, Chrome 158, 2026-11-28 (shyden-labs/playwright-devices#77): the page
 * area reached 1503 while this began at 1335, and the page's visual viewport ended at 1338, so the page ends here.
 */
const KEYBOARD_BAR_ID = 'accessory_bar_contents';

/** Chrome's page area, ending at the top of its bar above the keyboard when that bar is on the screen. */
function pageAreaOf(listing: string): ScreenRect | undefined {
  const views = chromeViews(listing, [PAGE_AREA_ID, KEYBOARD_BAR_ID]);
  const area = views.get(PAGE_AREA_ID);
  const bar = views.get(KEYBOARD_BAR_ID);
  if (area === undefined || bar === undefined || bar.y <= area.y || bar.y >= area.y + area.height) return area;
  return { ...area, height: bar.y - area.y };
}

/**
 * A message Chrome itself lays over the bottom of the page, which takes the touches there. "Chrome is loading flags
 * from a command-line file" shows for the first 8 s of every cold start (OnePlus CPH2653, 2026-12-19,
 * shyden-labs/playwright-devices#161).
 */
const MESSAGE_ID = 'snackbar';

/** Well past the 8 s measured. */
const MESSAGE_CEILING_MS = 15_000;

/** The view holding Chrome's bar above the keyboard, which starts a little above the bar's contents. */
const KEYBOARD_VIEW_ID = 'keyboard_accessory';

/**
 * Where the message shows. With the keyboard up Chrome slides it to sit on the top of its bar's view, which the
 * listing does not say: the OnePlus CPH2653 listed it at 1325 and drew it at 1157 to 1314, its bar's view starting at
 * 1314 (shyden-labs/playwright-devices#161); the pixel_tablet emulator listed it at 651 and drew it at 587 to 720, its
 * bar's view starting at 720 (round 52577678253, shyden-labs/playwright-devices#249).
 */
function messageOf(listing: string): ScreenRect | undefined {
  const views = chromeViews(listing, [MESSAGE_ID, KEYBOARD_VIEW_ID]);
  const message = views.get(MESSAGE_ID);
  if (message === undefined) return undefined;
  const bar = views.get(KEYBOARD_VIEW_ID);
  return bar === undefined ? message : { ...message, y: bar.y - message.height };
}

const contains = ({ x, y, width, height }: ScreenRect, point: ScreenPoint): boolean =>
  point.x >= x && point.x <= x + width && point.y >= y && point.y <= y + height;

/** Chrome is open before any tap, so its page area is listed at once; a short ceiling. */
const PAGE_AREA_CEILING_MS = 5_000;

/** Playwright key names and the Android key events `adb shell input keyevent` sends for them. */
const KEY_EVENTS = new Map([
  ['Enter', 'KEYCODE_ENTER'],
  ['Escape', 'KEYCODE_ESCAPE'],
  ['Space', 'KEYCODE_SPACE'],
  [' ', 'KEYCODE_SPACE'],
]);

/** One letter, as Playwright names its key: typed through the input service, which shifts a capital. */
const LETTER = /^[a-zA-Z]$/;

/** Printable ASCII: all `adb shell input text` can type. */
const TYPABLE = /^[\x20-\x7e]*$/;

/**
 * `text` for `adb shell input text`: spaces as %s, then quoted for the phone's shell. A refusal names where the text
 * cannot be typed, never the text: a test may type a password (shyden-labs/playwright-devices#262).
 */
function inputTextArgument(text: string): string {
  const characters = Array.from(new Intl.Segmenter().segment(text), ({ segment }) => segment);
  const untypable = characters.findIndex((character) => !TYPABLE.test(character));
  if (untypable !== -1) {
    throw new Error(
      `adb input text types printable ASCII only; character ${untypable + 1} of ${characters.length} is not, so nothing was typed`,
    );
  }
  const percentS = text.indexOf('%s');
  if (percentS !== -1) {
    throw new Error(
      `adb input text reads %s as a space; characters ${percentS + 1} and ${percentS + 2} of ${characters.length} are %s, so nothing was typed`,
    );
  }
  const quoteEscape = String.raw`'\''`;
  const escaped = text.replaceAll(' ', '%s').replaceAll("'", quoteEscape);
  return `'${escaped}'`;
}

export interface AndroidScreenOptions {
  adb: Adb;
  clock?: WdaClock;
}

export function connectAndroidScreen({ adb, clock = realClock }: AndroidScreenOptions) {
  const dump = () => adb(DUMP_COMMAND);

  async function touch({ x, y }: ScreenPoint): Promise<void> {
    await adb(['shell', 'input', 'tap', String(Math.round(x)), String(Math.round(y))]);
  }

  /** The first of `texts` the screen lists now, with its centre. */
  async function firstShown(texts: string[]): Promise<{ text: string; at: ScreenPoint } | undefined> {
    const screen = await dump();
    for (const text of texts) {
      const at = centreOfText(screen, text);
      if (at !== undefined) return { text, at };
    }
    return undefined;
  }

  /** Asks `look` until it answers, failing at the ceiling with `failure`. */
  async function waitFor<T>(look: () => Promise<T | undefined>, failure: string, ceilingMs = NATIVE_CEILING_MS): Promise<T> {
    const deadline = clock.now() + ceilingMs;
    // Each look waits for the one before: a recursive wait, not a loop.
    const attempt = async (): Promise<T> => {
      const found = await look();
      if (found !== undefined) return found;
      if (clock.now() >= deadline) throw new Error(failure);
      await clock.sleep(POLL_MS);
      return attempt();
    };
    return attempt();
  }

  /** Waits while a message of Chrome's own covers `point`, as a person would. */
  async function uncovered(point: ScreenPoint): Promise<void> {
    await waitFor(
      async () => {
        const message = messageOf(await adb(VIEWS_COMMAND));
        return message === undefined || !contains(message, point) ? true : undefined;
      },
      `a message of Chrome's own still covered the point (${point.x}, ${point.y}) after ${MESSAGE_CEILING_MS} ms; nothing was touched`,
      MESSAGE_CEILING_MS,
    );
  }

  return {
    /** The screen as PNG bytes, sent base64 so adb's text output keeps them whole: the evidence kept when a test fails. */
    async screenshot(): Promise<Buffer> {
      return Buffer.from((await adb(['exec-out', 'screencap -p | base64'])).trim(), 'base64');
    },

    /** A real touch on the page at a screen point, in the phone's pixels. */
    async tapAt(point: ScreenPoint): Promise<void> {
      await uncovered(point);
      await touch(point);
    },

    /** Types `text` into the focused field through Android's input service. */
    async typeText(text: string): Promise<void> {
      await adb(['shell', 'input', 'text', inputTextArgument(text)]);
    },

    /** One real finger dragged from `from` to `to`, in the phone's pixels. */
    async swipe(from: ScreenPoint, to: ScreenPoint): Promise<void> {
      await uncovered(from);
      await adb(androidSwipeArgs(from, to));
    },

    /**
     * Presses a key as Android's own key event (shyden-labs/playwright-devices#67): Enter, Escape and Space; a single
     * letter goes through the input service (shyden-labs/playwright-devices#104). Tab, which the on-screen keyboard
     * lacks, and any key with none routed are refused, naming it, with nothing sent.
     */
    async pressKey(key: string): Promise<void> {
      if (LETTER.test(key)) {
        await adb(['shell', 'input', 'text', inputTextArgument(key)]);
        return;
      }
      if (key === 'Tab') {
        throw new Error('the Android phone has no Tab key: its on-screen keyboard has none; move focus by a real tap instead');
      }
      const code = KEY_EVENTS.get(key);
      if (code === undefined) {
        throw new Error(`no key event routed for "${key}" on Android; keys routed: Enter, Escape, Space, a single letter`);
      }
      await adb(['shell', 'input', 'keyevent', code]);
    },

    /** Where Chrome draws the page on the screen, read afresh: its toolbar moves as the page scrolls. */
    async pageArea(): Promise<ScreenRect> {
      return waitFor(
        async () => pageAreaOf(await adb(VIEWS_COMMAND)),
        `Chrome's page area (${PAGE_AREA_ID}) was not on the screen within ${PAGE_AREA_CEILING_MS} ms`,
        PAGE_AREA_CEILING_MS,
      );
    },

    /** Touches the first of `texts` the screen lists, waiting while a slow picker opens; answers the text touched. */
    async tapFirstShown(texts: string[]): Promise<string> {
      const named = texts.map((text) => `"${text}"`).join(', ');
      const hit = await waitFor(() => firstShown(texts), `none of ${named} showed within ${NATIVE_CEILING_MS} ms; nothing was touched`);
      await touch(hit.at);
      return hit.text;
    },

    /** Looks once, without waiting, and touches the first of `texts` listed; undefined when none showed. */
    async tapIfShown(texts: string[]): Promise<string | undefined> {
      const hit = await firstShown(texts);
      if (hit === undefined) return undefined;
      await touch(hit.at);
      return hit.text;
    },

    /** Touches the topmost, then leftmost, node whose description starts with `prefix`, waiting for it. */
    async tapFirstDescribed(prefix: string): Promise<void> {
      const at = await waitFor(
        async () => centreOfFirstDescribed(await dump(), prefix),
        `nothing described "${prefix}…" showed within ${NATIVE_CEILING_MS} ms; nothing was touched`,
      );
      await touch(at);
    },
  };
}

export type AndroidScreen = ReturnType<typeof connectAndroidScreen>;

/** Chrome shows a `<select>`'s options as a native list. */
export async function androidChooseOption(screen: AndroidScreen, option: string): Promise<void> {
  await screen.tapFirstShown([option]);
}

/**
 * What the chooser calls its file browser: "Files" on the real phone, "Media picker" or "Photos & videos"
 * on emulator builds (shyden-labs/playwright-devices#144; research round 19).
 */
const FILE_BROWSERS = ['Files', 'Media picker', 'Photos & videos'];

/** The chooser's file browser, then the file (staged first with `stageAndroidFile`). */
export async function androidChooseFile(screen: AndroidScreen, name: string): Promise<void> {
  await screen.tapFirstShown(FILE_BROWSERS);
  await screen.tapFirstShown([name]);
}

/** Google's photo picker: the newest photo (the staged one), then Done; it selects on tap and returns only on Done. */
export async function androidChoosePhoto(screen: AndroidScreen): Promise<void> {
  await screen.tapFirstDescribed('Photo taken on');
  await screen.tapFirstShown(['Done']);
}

/**
 * Closes a picker a failed step left open: one left open swallowed the next
 * run's touches. A photo picker with a photo selected offers Done but no Cancel.
 */
export async function androidClosePicker(screen: AndroidScreen): Promise<void> {
  await screen.tapIfShown(['Cancel']);
  await screen.tapIfShown(['Done']);
}

/** Asks the media scanner to index `path`, so the pickers list it. Assumed on Android 16 until the phone run measures it. */
export function indexCommand(path: string): string[] {
  return ['shell', 'am', 'broadcast', '-a', 'android.intent.action.MEDIA_SCANNER_SCAN_FILE', '-d', `file://${path}`];
}

/**
 * Pushes `localPath` into `folder` on the phone and has it indexed; answers the cleanup that removes it again. The
 * path goes to `record` first, `start`'s cleanup list, so a run stopped at any point is still cleaned
 * (shyden-labs/playwright-devices#73).
 */
export async function stageAndroidFile(
  adb: Adb,
  localPath: string,
  folder: string,
  record: (path: string) => Promise<void> = () => Promise.resolve(),
): Promise<() => Promise<void>> {
  const onPhone = `${folder}/${basename(localPath)}`;
  await record(onPhone);
  await adb(['push', localPath, onPhone]);
  await adb(indexCommand(onPhone));
  return async () => {
    await adb(['shell', 'rm', '-f', onPhone]);
    await adb(indexCommand(onPhone));
  };
}
