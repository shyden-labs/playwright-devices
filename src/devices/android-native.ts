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
import type { PageArea } from './android-page-map.ts';
import type { ScreenPoint, ScreenRect, WdaClock } from './wda-client.ts';
import { realClock } from './clock.ts';

/**
 * Prints the dump of every window to adb's output instead of a file on the phone. Chrome's
 * <select> list on a tablet is its own window, missing from a plain dump (pixel_tablet emulator,
 * Android 16, run 45005023346). Assumed on the real phone until its run measures it.
 */
export const DUMP_COMMAND = ['exec-out', 'uiautomator', 'dump', '--windows', '/dev/tty'];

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
    try {
      await adb(['shell', 'rm', '-rf', DUMP_CACHE]);
    } catch (error) {
      // The adb runner rejects with an Error naming the call and adb's own words (phone-effects.ts run).
      throw new Error(await withDeviceState(adb, error as Error), { cause: error });
    }
  });
}

/** How many of the device's last log lines a lost device's failure carries. */
const LOG_TAIL_LINES = 30;

/**
 * Answers a failed adb call's message with what adb says of the device and the device's last log lines, so a device
 * lost at clean-up fails naming why (devices-sim round 52424709910: `adb: device offline` and nothing else,
 * shyden-labs/playwright-devices#250).
 */
async function withDeviceState(adb: Adb, error: Error): Promise<string> {
  const read = (args: string[]) =>
    adb(args).then(
      (out) => out.trim(),
      (failure: unknown) => `unreadable (${(failure as Error).message})`,
    );
  const state = await read(['get-state']);
  // adb's and the memory killer's own lines alone: a real phone's full log can carry its owner's data.
  const log = await read([
    'logcat',
    '-d',
    '-b',
    'main',
    '-b',
    'system',
    '-s',
    'adbd',
    'lmkd',
    'lowmemorykiller',
    '-t',
    String(LOG_TAIL_LINES),
  ]);
  return `${error.message}\nadb's state: ${state}\nthe device's log: ${log}`;
}

/** Chrome's page area, under its toolbar (measured on the OnePlus CPH2653, Chrome 157, 2026-11-20). */
const PAGE_AREA_ID = 'compositor_view_holder';

/** Chrome's toolbar, above the page area (listed on the OnePlus CPH2653, 2026-11-28 evidence keyboard-bar-*.txt). */
const TOOLBAR_ID = 'control_container';

/**
 * Chrome's keyboard accessory bar: with the keyboard up it is drawn over the page area's bottom, so the
 * page ends at its top (pixel_9 emulator, run 44991089861: 126 px over the area's bottom).
 */
const KEYBOARD_BAR_ID = 'accessory_bar_contents';

/**
 * The view holding that bar: it starts 16 px above the bar's contents and takes the touches there, so a tap in
 * that strip reaches Chrome, not the page (pixel_tablet emulator, run 45040015654).
 */
const KEYBOARD_VIEW_ID = 'keyboard_accessory';

/**
 * Chrome's bottom toolbar (Home, New tab, Tabs), drawn over the page area's bottom while it shows: a tap there reaches
 * Chrome, not the page (pixel_9 emulator, round 52697361080: frame at y 142, page area 0,0-1080,2282, the toolbar
 * 0,2051-1080,2282, so from screen y 2193; the Colour tap at 2216 opened a New Tab Page;
 * shyden-labs/playwright-devices#279).
 */
const BOTTOM_TOOLBAR_ID = 'bottom_app_bar_container';

/**
 * Chrome's page area, ending at the top of its bar above the keyboard when that bar is on the screen, with where
 * the bar's view or the bottom toolbar starts taking the touches.
 */
function pageAreaOf(listing: string): PageArea | undefined {
  const views = chromeViews(listing, [PAGE_AREA_ID, KEYBOARD_BAR_ID, KEYBOARD_VIEW_ID, TOOLBAR_ID, BOTTOM_TOOLBAR_ID]);
  const area = keyboardAreaOf(views);
  if (area === undefined) return undefined;
  const bottomBar = views.get(BOTTOM_TOOLBAR_ID);
  if (bottomBar === undefined || bottomBar.y <= area.y || bottomBar.y >= area.y + area.height) return area;
  return { ...area, bottomBar, coveredFrom: Math.min(area.coveredFrom ?? bottomBar.y, bottomBar.y) };
}

/** The page area cut at the bar above the keyboard, with where the bar's view starts taking the touches. */
function keyboardAreaOf(views: ReturnType<typeof chromeViews>): PageArea | undefined {
  const holder = views.get(PAGE_AREA_ID);
  if (holder === undefined) return undefined;
  // Chrome's toolbar box rides along, so each aim's notes show where it ends (shyden-labs/playwright-devices#240).
  const toolbar = views.get(TOOLBAR_ID);
  const whole = toolbar === undefined ? holder : { ...holder, toolbar };
  const bar = views.get(KEYBOARD_BAR_ID);
  if (bar === undefined || bar.y <= whole.y || bar.y >= whole.y + whole.height) return whole;
  // The bar's own box rides along, so each aim's notes show it (shyden-labs/playwright-devices#240).
  // Chrome's whole page view rides along too: with the bar up, Chrome 159 ran the page's viewport 64 px below the bar's
  // top (pixel_tablet, round 52383540334), which the cut area cannot show (shyden-labs/playwright-devices#240).
  const area = { ...whole, height: bar.y - whole.y, bar, whole: holder };
  const view = views.get(KEYBOARD_VIEW_ID);
  return view === undefined || view.y >= bar.y ? area : { ...area, coveredFrom: view.y };
}

/**
 * What of Chrome's covers a screen point in a page area: its bottom toolbar from its top (shyden-labs/playwright-devices#279),
 * else its bar above the keyboard from where that starts covering (shyden-labs/playwright-devices#240).
 */
function coverOf(area: PageArea | undefined, point: ScreenPoint): string | undefined {
  if (area?.coveredFrom === undefined || point.y < area.coveredFrom) return undefined;
  return area.bottomBar !== undefined && point.y >= area.bottomBar.y ? "Chrome's bottom toolbar" : "Chrome's bar above the keyboard";
}

/**
 * A message Chrome itself lays over the bottom of the page, which takes the touches there. "Chrome is loading flags
 * from a command-line file" shows for the first 8 s of every cold start (OnePlus CPH2653, 2026-12-19,
 * shyden-labs/playwright-devices#161).
 */
const MESSAGE_ID = 'snackbar';

/** Well past the 8 s measured. */
const MESSAGE_CEILING_MS = 15_000;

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
  const started = clock.now();
  /** Every touch sent, with when and where: the pixel_tablet's Colour tap reached nothing on the page and nothing said where it went (run 45020752863). */
  const sent: string[] = [];
  /** The page area last read, so a point can be checked against Chrome's bar above the keyboard without a new look. */
  let lastArea: PageArea | undefined;
  const at = ({ x, y }: ScreenPoint) => `${Math.round(x)},${Math.round(y)}`;
  const record = (what: string) => sent.push(`${clock.now() - started} ms ${what}`);

  async function touch(point: ScreenPoint): Promise<void> {
    record(`tap at ${at(point)}`);
    await adb(['shell', 'input', 'tap', String(Math.round(point.x)), String(Math.round(point.y))]);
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
    /** The whole uiautomator dump of the screen: kept with the screenshot when a test fails. */
    source: dump,

    /** The screen as PNG bytes, sent base64 so adb's text output keeps them whole: the evidence kept when a test fails. */
    async screenshot(): Promise<Buffer> {
      return Buffer.from((await adb(['exec-out', 'screencap -p | base64'])).trim(), 'base64');
    },

    /** Waits until no message of Chrome's own covers a screen point, in the phone's pixels. */
    clearAt: uncovered,

    /** A real touch on the page at a screen point, in the phone's pixels, made at once: `clearAt` comes first. */
    tapAt: touch,

    /**
     * What of Chrome's covers a screen point, if anything, from the page area last read: its bar above the keyboard
     * takes every touch from where it starts covering (pixel_tablet emulator, Chrome 159, round 52424709910: a tap at
     * 770 under the bar from 720 never reached the page; shyden-labs/playwright-devices#240).
     */
    coverAt: (point: ScreenPoint): Promise<string | undefined> => Promise.resolve(coverOf(lastArea, point)),

    /** One real finger dragged from `from` to `to`, in the phone's pixels. */
    async swipe(from: ScreenPoint, to: ScreenPoint): Promise<void> {
      record(`drag from ${at(from)} to ${at(to)}`);
      await uncovered(from);
      await adb(androidSwipeArgs(from, to));
    },

    /** Every tap and drag sent so far, in order, with when (ms since connecting) and where, in the phone's pixels. */
    touchesSent: (): string[] => [...sent],

    /**
     * The phone's crash and event logs, read once: Chrome left the screen mid-journey on both emulators with
     * nothing saying why (run 45020752863).
     */
    deviceLog: () => adb(['logcat', '-d', '-b', 'crash', '-b', 'events', '-t', '2000']),

    /**
     * What the low-memory killer and the activity manager logged, read once: on the pixel_tablet emulator
     * Chrome and three other apps died within 0.5 s of a Play services update (run 45027508984), and the
     * crash and event logs cannot say whether memory ran out.
     */
    memoryLog: () => adb(['logcat', '-d', '-b', 'main', '-b', 'system', '-s', 'lmkd', 'lowmemorykiller', 'ActivityManager', '-t', '2000']),

    /**
     * Chrome's own view listing, read once: on the pixel_9 emulator uiautomator's dump put Chrome's message over a
     * swallowed tap that the listing's place let through (round 52424709910, shyden-labs/playwright-devices#249).
     */
    chromeViews: () => adb(VIEWS_COMMAND),

    /**
     * Types `text` into the focused field through Android's input service. The record names how many characters, never
     * the text: it goes into evidence files and a test may type a password (shyden-labs/playwright-devices#262).
     */
    async typeText(text: string): Promise<void> {
      record(`type ${Array.from(new Intl.Segmenter().segment(text)).length} characters`);
      await adb(['shell', 'input', 'text', inputTextArgument(text)]);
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
    async pageArea(): Promise<PageArea> {
      lastArea = await waitFor(
        async () => pageAreaOf(await adb(VIEWS_COMMAND)),
        `Chrome's page area (${PAGE_AREA_ID}) was not on the screen within ${PAGE_AREA_CEILING_MS} ms`,
        PAGE_AREA_CEILING_MS,
      );
      return lastArea;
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

    /**
     * Touches `text` once it shows, or answers undefined once no node described `openPrefix` is left: a picker that
     * closed itself. Waits while the picker is open without `text`; fails at the ceiling naming both.
     */
    async tapUnlessClosed(text: string, openPrefix: string, picker: string): Promise<string | undefined> {
      const seen = await waitFor(async () => {
        const screen = await dump();
        const at = centreOfText(screen, text);
        if (at !== undefined) return { at };
        if (centreOfFirstDescribed(screen, openPrefix) === undefined) return { at: undefined };
        return undefined;
      }, `the ${picker} neither closed nor showed "${text}" within ${NATIVE_CEILING_MS} ms`);
      if (seen.at === undefined) return undefined;
      await touch(seen.at);
      return text;
    },

    /**
     * Touches the topmost, then leftmost, node whose description starts with `prefix`, once two dumps in a
     * row agree where it is: a picker's sheet still opening moved the photo 169 px down after the touch was
     * aimed (pixel_9 emulator, run 45035234085).
     */
    async tapFirstDescribed(prefix: string): Promise<void> {
      let previous: ScreenPoint | undefined;
      const at = await waitFor(async () => {
        const now = centreOfFirstDescribed(await dump(), prefix);
        const still = now !== undefined && now.x === previous?.x && now.y === previous.y;
        previous = now;
        return still ? now : undefined;
      }, `nothing described "${prefix}…" showed and held still within ${NATIVE_CEILING_MS} ms; nothing was touched`);
      await touch(at);
    },

    /** Adds a line to the touches sent, with when: what an aim was computed from. */
    note: record,
  };
}

export type AndroidScreen = ReturnType<typeof connectAndroidScreen>;

/** Chrome shows a `<select>`'s options as a native list. */
export async function androidChooseOption(screen: AndroidScreen, option: string): Promise<void> {
  await screen.tapFirstShown([option]);
}

/**
 * The answer a person gives Android's camera prompt. Not Only this time: Android withdraws a one-time
 * permission once the app leaves the screen, ending it, and Chrome was gone behind the chooser (pixel_9
 * emulator, run 44995686112).
 */
const CAMERA_PROMPT_ANSWER = 'While using the app';

/**
 * The chooser's file browser: Files on the OnePlus CPH2653; Media picker on the pixel_9 emulator, which
 * opens the same file browser (run 45007095925).
 */
// Once Android's own photo picker took file choosing, the chooser named it Photos & videos, and it opened the
// same Recent browser (pixel_9 emulator, cdp route, run 45027508984).
const FILE_BROWSER = ['Files', 'Media picker', 'Photos & videos'];

/**
 * The chooser's file browser, then the file (staged first with `stageAndroidFile`). On a fresh phone Chrome
 * first asks to take pictures (pixel_9 emulator, run 44993134413); a person answers it and goes on.
 */
export async function androidChooseFile(screen: AndroidScreen, name: string): Promise<void> {
  if ((await screen.tapFirstShown([...FILE_BROWSER, CAMERA_PROMPT_ANSWER])) === CAMERA_PROMPT_ANSWER) {
    await screen.tapFirstShown(FILE_BROWSER);
  }
  await screen.tapFirstShown([name]);
}

/** How Google's photo picker describes each photo in its grid. */
const PHOTO_DESCRIPTION = 'Photo taken on';

/**
 * Google's photo picker: the newest photo (the staged one), then Done when it asks. On a real phone it selects on
 * tap and returns only on Done; on the pixel_9 emulator it returned on the tap itself (run 45027508984).
 */
export async function androidChoosePhoto(screen: AndroidScreen): Promise<void> {
  await screen.tapFirstDescribed(PHOTO_DESCRIPTION);
  await screen.tapUnlessClosed('Done', PHOTO_DESCRIPTION, 'photo picker');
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
  // adb push keeps the checkout's time, and the Files picker's Recent list shows newer files only: on the
  // OnePlus (2026-11-24) a 3-day-old copy never showed. Dated now, it is the newest.
  await adb(['shell', 'touch', onPhone]);
  await adb(indexCommand(onPhone));
  return async () => {
    await adb(['shell', 'rm', '-f', onPhone]);
    await adb(indexCommand(onPhone));
  };
}
