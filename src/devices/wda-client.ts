/**
 * A small WebDriverAgent client: real touches and keys on an iPhone, an iPad
 * or the iOS Simulator (shyden-labs/playwright-devices#7).
 */
import { debuglog } from 'node:util';
import { realClock } from './clock.ts';

/** Time, passed in so tests can move it. */
export interface WdaClock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

export interface WdaOptions {
  /** WebDriverAgent's base URL, e.g. `http://127.0.0.1:8100`. */
  url: string;
  fetchFn?: typeof fetch;
  clock?: WdaClock;
  /** How long one request may go unanswered before it fails naming itself. */
  requestCeilingMs?: number;
  /**
   * Where each call and how long it took is written. Off unless `NODE_DEBUG` names `playwright-devices` (Node's
   * `util.debuglog`), as on the CI simulators (shyden-labs/playwright-devices#55).
   */
  log?: (line: string) => void;
}

/**
 * WebDriverAgent itself waits at most 10 s for the app to settle before it
 * answers; the slowest answers in the 2026-11-20 iPad simulator logs took
 * about 4 s. One tap went unanswered for 152 s that day and the test timed out
 * naming nothing; three times WebDriverAgent's own wait is the ceiling.
 */
const REQUEST_CEILING_MS = 30_000;

/** How often a wait asks WebDriverAgent again. */
const POLL_MS = 100;
/** A cell still moving after this is not sliding in; something keeps moving it. */
const SETTLE_CEILING_MS = 10_000;

/**
 * The keyboard showed 0.3-1.3 s after the tap on the iPad simulator; a slow
 * simulator took ~14 s to show a chosen file's name (2026-11-19 evidence).
 */
const KEYBOARD_CEILING_MS = 15_000;

/** The simulator's Files picker was first listed 26 s after the tap (2026-11-19 evidence); about twice that. */
const NATIVE_CEILING_MS = 60_000;

/**
 * Assumed, not yet measured: the page marker is drawn just before it is looked
 * for, so it should be listed at once; the iPad simulator run measures it.
 */
const ELEMENT_CEILING_MS = 5_000;

/** How much of a drag's end the finger crawls, to stop the page where it lifts. */
const CRAWL_POINTS = 10;

/** The point `points` before `to` on the way there from `from`; `from` itself on a shorter way. */
function shortOf(from: ScreenPoint, to: ScreenPoint, points: number): ScreenPoint {
  const part = Math.max(0, 1 - points / Math.hypot(to.x - from.x, to.y - from.y));
  return { x: from.x + (to.x - from.x) * part, y: from.y + (to.y - from.y) * part };
}

/** How many levels of the screen WebDriverAgent reads for a finger's gesture, which needs no element; 3 was hardly faster. */
const GESTURE_DEPTH = 10;

/** WebDriverAgent's own default, put back after each gesture. */
const FULL_DEPTH = 50;

/** A point on the screen, in WebDriverAgent's points. */
export interface ScreenPoint {
  x: number;
  y: number;
}

/** The screen's size, in WebDriverAgent's points. */
export interface ScreenSize {
  width: number;
  height: number;
}

/** A rectangle on the screen, in WebDriverAgent's points. */
export interface ScreenRect extends ScreenPoint {
  width: number;
  height: number;
}

/** WebDriverAgent's refusal of a look made while the view still changes after a tap. */
const VIEW_CHANGING = 'is not present in the current view anymore';

/** W3C's key for an element reference; WebDriverAgent also sends the older `ELEMENT`. */
const W3C_ELEMENT = 'element-6066-11e4-a52e-4f735466cecf';

/** One element as WebDriverAgent lists it: its id, under either key, and its rectangle when asked for. */
interface Listed {
  [W3C_ELEMENT]?: string;
  ELEMENT?: string;
  label?: string;
  rect?: ScreenRect;
}

/** Safari's tab button, whose top is the top of its floating bottom bar (shyden-labs/playwright-devices#229). */
const TAB_BUTTON = 'TabOverviewButton';

/** The calls that only read the screen or set how answers come: any other may move what shows. */
const READS_ONLY = /\/(elements|element|appium\/settings)$/;

/** One finger's W3C pointer actions. */
function finger(actions: object[]) {
  return { actions: [{ type: 'pointer', id: 'finger', parameters: { pointerType: 'touch' }, actions }] };
}

function at({ x, y }: ScreenPoint) {
  return { x: Math.round(x), y: Math.round(y) };
}

/** The characters a person would type, one per key, accents and emoji kept whole. */
function graphemes(text: string): string[] {
  return Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text), (part) => part.segment);
}

/** Playwright key names and what the iPhone's on-screen keyboard types for them. */
const IPHONE_KEYS = new Map([
  ['Enter', '\n'],
  ['Space', ' '],
  [' ', ' '],
]);

/** Safari's own dismiss buttons for its banners over a page, each its "Not Now" (shyden-labs/playwright-devices#170). */
const SAFARI_BANNER_DISMISS_IDS = ['DismissAutoDarkModeBannerButton'];

/** The tabs in Safari's tab overview (real iPhone Air, 2026-12-19, shyden-labs/playwright-devices#158). */
const TAB_ITEMS = 'name BEGINSWITH "TabOverviewItemView"';

/**
 * The address alone, all a scroll leaves of Safari's toolbar: no tab button (real iPhone Air, 2026-12-19,
 * shyden-labs/playwright-devices#158). In the full toolbar the same name is a text field, which a tap would edit.
 */
const SMALL_ADDRESS = 'name == "TabBarItemTitle" AND type == "XCUIElementTypeOther"';

/** The Done button of the keyboard's own toolbar, which covers Safari's (same phone and day); never a page's own Done. */
const KEYBOARD_DONE = '**/XCUIElementTypeToolbar[`name == "Toolbar"`]/**/XCUIElementTypeButton[`name == "Done"`]';

export async function connectWda({
  url,
  fetchFn = fetch,
  clock = realClock,
  requestCeilingMs = REQUEST_CEILING_MS,
  log = debuglog('playwright-devices'),
}: WdaOptions) {
  /**
   * The top of Safari's bottom bar as the last look for an element saw it, undefined where it listed none; unset once
   * any input has gone in since, as a touch can move the bar (shyden-labs/playwright-devices#228).
   */
  let barSeen: { top: number | undefined } | undefined;
  /** The bar as the marker's last look listed it, kept through inputs, for an aim whose map was kept since. */
  let barWithMap: { top: number | undefined } | undefined;
  /**
   * Set once `close` starts: a call after it, or one in flight that WebDriverAgent refuses once the session is gone,
   * names the close, as its refusal read as a second failure beside the test's time-out (real iPhone Air, 11 of 24
   * timed-out tests, 2026-12-28, shyden-labs/playwright-devices#238).
   */
  let closed = false;
  const closedAs = (when: string) => new Error(`the iPhone's WebDriverAgent session was closed as its test ended: ${when}`);

  async function call(method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown): Promise<unknown> {
    if (closed && !(method === 'DELETE' && path === base)) throw closedAs(`${method} ${path} came after the close`);
    const unanswered = new AbortController();
    const timer = setTimeout(() => {
      unanswered.abort(new Error(`WebDriverAgent did not answer ${method} ${path} within ${requestCeilingMs} ms`));
    }, requestCeilingMs);
    let parsed: { value: unknown };
    let response: Response;
    const sent = clock.now();
    if (method !== 'GET' && !READS_ONLY.test(path)) barSeen = undefined;
    try {
      response = await fetchFn(new URL(path, url), {
        method,
        headers: { 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: unanswered.signal,
      });
      parsed = (await response.json()) as { value: unknown };
    } catch (error) {
      log(`${method} ${path} got no answer after ${clock.now() - sent} ms: ${String(error)}`);
      throw error;
    } finally {
      clearTimeout(timer);
    }
    log(`${method} ${path} answered ${response.status} after ${clock.now() - sent} ms`);
    if (!response.ok) {
      if (closed) throw closedAs(`${method} ${path} was in flight at the close`);
      const message =
        (parsed.value as { message?: string; error?: string } | null)?.message ?? (parsed.value as { error?: string } | null)?.error;
      throw new Error(`WebDriverAgent refused ${method} ${path} (${response.status}): ${message ?? 'no message'}`);
    }
    return parsed.value;
  }

  /** Asks `ready` until it answers true, failing at `ceilingMs` with `failure`. */
  async function waitFor(ready: () => Promise<boolean>, ceilingMs: number, failure: string): Promise<void> {
    const deadline = clock.now() + ceilingMs;
    // Each look waits for the one before: a recursive wait, not a loop.
    const look = async (): Promise<void> => {
      if (await ready()) return;
      if (clock.now() >= deadline) throw new Error(failure);
      await clock.sleep(POLL_MS);
      await look();
    };
    await look();
  }

  const created = (await call('POST', '/session', { capabilities: {} })) as { sessionId: string };
  const base = `/session/${created.sessionId}`;
  // XCTest waits after each input for the app to go idle: a 0.3 s finger drag returned after 2.8 s on a plain page
  // and 16 s on Hands-On's calendar, 1.06 s with both waits off (real iPhone Air, 2026-12-18,
  // shyden-labs/playwright-devices#161). Appium XCUITest's documented settings; a moving page is waited for by
  // the tap's own settling step instead.
  const set = (settings: object) => call('POST', `${base}/appium/settings`, { settings });
  await set({ waitForIdleTimeout: 0, animationCoolOffTimeout: 0 });

  /**
   * The elements WebDriverAgent finds, as it lists them, none when nothing matches.
   * Right after a tap changes the view, WebDriverAgent can refuse a look
   * because its view still holds the element just tapped (measured on the iPad
   * simulator, 2026-11-20, after Browse): that is nothing listed yet, so the
   * caller's wait goes on. Every other refusal fails.
   */
  async function look(using: string, value: string): Promise<Listed[]> {
    try {
      return (await call('POST', `${base}/elements`, { using, value })) as Listed[];
    } catch (error) {
      if (error instanceof Error && error.message.includes(VIEW_CHANGING)) return [];
      throw error;
    }
  }

  /** The top of Safari's tab button, by its own look, undefined when it is not listed. */
  async function tabButtonTop(): Promise<number | undefined> {
    await set({ shouldUseCompactResponses: false, elementResponseAttributes: 'rect' });
    try {
      const [button] = await look('accessibility id', TAB_BUTTON);
      return button?.rect?.y;
    } finally {
      await set({ shouldUseCompactResponses: true });
    }
  }

  /** The ids of the elements WebDriverAgent finds, none when nothing matches. */
  async function find(using: string, value: string): Promise<string[]> {
    return (await look(using, value)).map((element) => {
      const id = element[W3C_ELEMENT] ?? element.ELEMENT;
      if (id === undefined) throw new Error(`WebDriverAgent listed an element with no id: ${JSON.stringify(element)}`);
      return id;
    });
  }

  /** Taps the first element found; false when there is none, or it left the screen before the tap. */
  async function tapFirst(using: string, value: string): Promise<boolean> {
    const [id] = await find(using, value);
    if (id === undefined) return false;
    try {
      await call('POST', `${base}/element/${encodeURIComponent(id)}/click`, {});
      return true;
    } catch (error) {
      if (error instanceof Error && error.message.includes(VIEW_CHANGING)) return false;
      throw error;
    }
  }

  /** Taps what hides Safari's tab button, if it is there, and waits until it has gone: a second tap would hit what it uncovers. */
  async function tapAway(using: string, value: string, what: string): Promise<boolean> {
    if (!(await tapFirst(using, value))) return false;
    const gone = async (): Promise<boolean> => (await find(using, value)).length === 0;
    await waitFor(gone, NATIVE_CEILING_MS, `${what} was still there ${NATIVE_CEILING_MS} ms after its tap`);
    return true;
  }

  /** Opens Safari's tab overview by its tab button, first bringing the button back from a keyboard over it or a scroll. */
  async function openTabOverview(): Promise<void> {
    const opened = async (): Promise<boolean> => {
      // The keyboard first: right after typing, the tab button is listed under its toolbar, which took the tap.
      if (await tapAway('class chain', KEYBOARD_DONE, "the keyboard's Done button")) return false;
      if (await tapFirst('accessibility id', 'TabOverviewButton')) return true;
      await tapAway('predicate string', SMALL_ADDRESS, "Safari's small address");
      return false;
    };
    await waitFor(opened, NATIVE_CEILING_MS, `Safari's tab button (TabOverviewButton) did not show within ${NATIVE_CEILING_MS} ms`);
  }

  async function keyboardShown(): Promise<boolean> {
    return (await find('class name', 'XCUIElementTypeKeyboard')).length > 0;
  }

  /** The first of `labels` the screen lists now, with its element id. */
  async function firstShown(labels: string[]): Promise<{ label: string; id: string } | undefined> {
    for (const label of labels) {
      const [id] = await find('predicate string', `label == "${label}"`);
      if (id !== undefined) return { label, id };
    }
    return undefined;
  }

  /**
   * One finger's movements, with WebDriverAgent looking only a few levels into the screen while it makes them: it
   * looks before every gesture, which took most of a tap's 1.18 s and a drag's 2.4 s, against 0.40 s and 0.77 s (real
   * iPhone Air, 2026-12-19, shyden-labs/playwright-devices#161). Set for the gesture alone, as finding Safari's own
   * buttons needs the full depth.
   */
  async function gesture(steps: object[], { coolOff } = { coolOff: false }): Promise<void> {
    await set({ snapshotMaxDepth: GESTURE_DEPTH, ...(coolOff ? { animationCoolOffTimeout: 2 } : {}) });
    try {
      await call('POST', `${base}/actions`, finger(steps));
    } finally {
      await set({ snapshotMaxDepth: FULL_DEPTH, ...(coolOff ? { animationCoolOffTimeout: 0 } : {}) });
    }
  }

  /**
   * One real tap. After one that raises the keyboard, WebDriverAgent waits for the app to go idle, at most its
   * default 2 s: the first text after it started went out while the keyboard was still warming up, and its last
   * letter was lost in 3 of 12 starts, 0 of 12 with the wait (real iPhone Air, 2026-12-19,
   * shyden-labs/playwright-devices#187). It waits after a touch alone, never before keys, so the tap carries it.
   */
  async function tapAt(point: ScreenPoint, { raisesKeyboard } = { raisesKeyboard: false }): Promise<void> {
    await gesture(
      [
        { type: 'pointerMove', duration: 0, ...at(point) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 50 },
        { type: 'pointerUp', button: 0 },
      ],
      { coolOff: raisesKeyboard },
    );
  }

  return {
    /** Ends the app `bundleId` names, then launches it again (shyden-labs/playwright-devices#252). */
    async restartApp(bundleId: string): Promise<void> {
      await call('POST', `${base}/wda/apps/terminate`, { bundleId });
      await call('POST', `${base}/wda/apps/launch`, { bundleId });
    },

    /** Deletes this client's WebDriverAgent session; call it in the test's `finally`. */
    async close(): Promise<void> {
      closed = true;
      await call('DELETE', base);
    },

    /** The screen as PNG bytes: the evidence kept when a test fails. */
    async screenshot(): Promise<Buffer> {
      return Buffer.from((await call('GET', `${base}/screenshot`)) as string, 'base64');
    },

    /** WebDriverAgent's description of the whole screen: kept with the screenshot when a test fails. */
    async source(): Promise<string> {
      return (await call('GET', `${base}/source`)) as string;
    },

    /** Types `text` once the on-screen keyboard is listed: keys sent before it shows are lost. */
    async typeText(text: string): Promise<void> {
      await waitFor(
        keyboardShown,
        KEYBOARD_CEILING_MS,
        `the on-screen keyboard did not show within ${KEYBOARD_CEILING_MS} ms; no keys were sent`,
      );
      await call('POST', `${base}/wda/keys`, { value: graphemes(text) });
    },

    /**
     * Presses a key on the on-screen keyboard, once it is listed (shyden-labs/playwright-devices#67): Enter as its
     * return key, Space and single letters as its own keys (shyden-labs/playwright-devices#104). The iPhone's
     * keyboard has no Escape or Tab key; those and any other key are refused, naming it, with nothing sent.
     */
    async pressKey(key: string): Promise<void> {
      if (key === 'Escape') {
        throw new Error(
          'the iPhone has no Escape key: its on-screen keyboard has none; close what Escape would close by a real tap instead',
        );
      }
      if (key === 'Tab') {
        throw new Error('the iPhone has no Tab key: its on-screen keyboard has none; move focus by a real tap instead');
      }
      const typed = IPHONE_KEYS.get(key) ?? (/^[a-zA-Z]$/.test(key) ? key : undefined);
      if (typed === undefined) {
        throw new Error(`no real key on the iPhone for "${key}"; keys routed: Enter, Space, a single letter`);
      }
      await waitFor(
        keyboardShown,
        KEYBOARD_CEILING_MS,
        `the on-screen keyboard did not show within ${KEYBOARD_CEILING_MS} ms; ${key} was not pressed`,
      );
      await call('POST', `${base}/wda/keys`, { value: [typed] });
    },

    /**
     * The screen rectangle, in points, of the element with this name, once it is listed. The same look lists Safari's
     * tab button, for `coverAt`: one look for both took 395 to 418 ms on the real iPhone Air, the element's alone 403
     * to 470 ms and the button's 211 to 215 ms more (2026-12-28, shyden-labs/playwright-devices#228).
     */
    async rectOf(name: string): Promise<ScreenRect> {
      let element: Listed | undefined;
      let tabButton: Listed | undefined;
      const listed = async (): Promise<boolean> => {
        const found = await look('predicate string', `name IN {"${name}", "${TAB_BUTTON}"}`);
        element = found.find((each) => each.label === name);
        tabButton = found.find((each) => each.label !== name);
        return element !== undefined;
      };
      // The rectangle comes with the look: asked for afterwards, it took 0.2 s more each time (real iPhone Air,
      // 2026-12-19, shyden-labs/playwright-devices#161). Not for every look: one can list a whole grid of photos.
      await set({ shouldUseCompactResponses: false, elementResponseAttributes: 'label,rect' });
      try {
        await waitFor(listed, ELEMENT_CEILING_MS, `no element named "${name}" showed within ${ELEMENT_CEILING_MS} ms`);
      } finally {
        await set({ shouldUseCompactResponses: true });
      }
      const { rect } = element as Listed;
      if (rect === undefined) throw new Error(`WebDriverAgent listed "${name}" with no rectangle: ${JSON.stringify(element)}`);
      barSeen = { top: tabButton?.rect?.y };
      barWithMap = barSeen;
      return rect;
    },

    /**
     * Names Safari's floating bottom bar when `point` lies at or below its top, where a touch goes to Safari, not the
     * page; else undefined. The bar's top is its tab button's: on the iPhone Duo simulator it stayed at y 596 while
     * the address capsule beside it grew to the same top (round 51914540230). Taken from the marker's look when no
     * input went in since; else found by accessibility id, as a predicate look for every control took 1.7 to 3.6 s
     * a tap on a long page (round 51954346415, shyden-labs/playwright-devices#229). After an input, an aim whose screen
     * map was kept takes the bar from the marker's look too, as what shows has not moved: its own look took 232 ms
     * before such a tap on the real iPhone Air (2026-12-29, shyden-labs/playwright-devices#228).
     */
    async coverAt(point: ScreenPoint, { mapKept } = { mapKept: false }): Promise<string | undefined> {
      const seen = barSeen ?? (mapKept ? barWithMap : undefined);
      const top = seen === undefined ? await tabButtonTop() : seen.top;
      return top !== undefined && point.y >= top ? `Safari's bottom bar (from screen y ${top}, the top of its tab button)` : undefined;
    },

    /** The screen's size, in points. */
    async windowSize(): Promise<ScreenSize> {
      return (await call('GET', `${base}/window/size`)) as ScreenSize;
    },

    /** One real finger tap at a screen point. */
    tapAt,

    /**
     * One real finger dragged from `from` to `to`; with `hold` it crawls the last ten points, so the page stops where
     * it lifts. Keeping the finger still there did not: the page coasted on for 1.9 s, and Safari answers nothing
     * while it does (real iPhone Air, 2026-12-19, shyden-labs/playwright-devices#161).
     */
    async swipe(from: ScreenPoint, to: ScreenPoint, { hold }: { hold: boolean } = { hold: false }): Promise<void> {
      await gesture([
        { type: 'pointerMove', duration: 0, ...at(from) },
        { type: 'pointerDown', button: 0 },
        ...(hold
          ? [
              { type: 'pointerMove', duration: 200, ...at(shortOf(from, to, CRAWL_POINTS)) },
              { type: 'pointerMove', duration: 100, ...at(to) },
            ]
          : [{ type: 'pointerMove', duration: 300, ...at(to) }]),
        { type: 'pointerUp', button: 0 },
      ]);
    },

    /**
     * Taps the centre of the topmost, then leftmost, element a WebDriverAgent
     * predicate matches, waiting while a slow native picker opens: the photo
     * grid's first photo has no label of its own.
     */
    async tapTopLeftOf(predicate: string): Promise<void> {
      let ids: string[] = [];
      const listed = async (): Promise<boolean> => {
        ids = await find('predicate string', predicate);
        return ids.length > 0;
      };
      await waitFor(listed, NATIVE_CEILING_MS, `nothing matching ${predicate} showed within ${NATIVE_CEILING_MS} ms; nothing was tapped`);
      const rects = await Promise.all(
        ids.map(async (id) => (await call('GET', `${base}/element/${encodeURIComponent(id)}/rect`)) as ScreenRect),
      );
      const [first] = rects.toSorted((a, b) => a.y - b.y || a.x - b.x) as [ScreenRect];
      await tapAt({ x: first.x + first.width / 2, y: first.y + first.height / 2 });
    },

    /**
     * Taps the first of `labels` the screen lists, waiting while a slow native
     * picker opens, and answers the label tapped. The iPhone and the iPad name
     * the same step differently (On My iPhone, On My iPad), so one call serves both.
     */
    async tapFirstShown(labels: string[]): Promise<string> {
      let hit: { label: string; id: string } | undefined;
      const anyShown = async (): Promise<boolean> => {
        hit = await firstShown(labels);
        return hit !== undefined;
      };
      const named = labels.map((label) => `"${label}"`).join(', ');
      await waitFor(anyShown, NATIVE_CEILING_MS, `none of ${named} showed within ${NATIVE_CEILING_MS} ms; nothing was tapped`);
      const { label, id } = hit as { label: string; id: string };
      await call('POST', `${base}/element/${encodeURIComponent(id)}/click`, {});
      return label;
    },

    /**
     * Taps the icon of the Files cell named `name`, waiting while the folder
     * lists. Files opens a cell on its icon, not its name (measured on the
     * iPhone Air, 2026-11-20: the cell "WebDriverAgentRunner-Runner, 1 item"
     * at y 200, height 176, its icon at y 204-288, its name below).
     */
    async tapCellIcon(name: string): Promise<void> {
      const predicate = `type == 'XCUIElementTypeCell' AND label BEGINSWITH '${name}, '`;
      let id = '';
      const listed = async (): Promise<boolean> => {
        const [first] = await find('predicate string', predicate);
        if (first === undefined) return false;
        id = first;
        return true;
      };
      await waitFor(listed, NATIVE_CEILING_MS, `no cell named "${name}" showed within ${NATIVE_CEILING_MS} ms; nothing was tapped`);
      // A view sliding in moves its cells: tap only once two looks agree (shyden-labs/playwright-devices#38).
      const rectPath = `${base}/element/${encodeURIComponent(id)}/rect`;
      let cell = (await call('GET', rectPath)) as ScreenRect;
      const started = clock.now();
      for (;;) {
        await clock.sleep(POLL_MS);
        const again = (await call('GET', rectPath)) as ScreenRect;
        if (again.x === cell.x && again.y === cell.y && again.width === cell.width && again.height === cell.height) break;
        cell = again;
        if (clock.now() - started >= SETTLE_CEILING_MS) {
          throw new Error(`the cell named "${name}" was still moving after ${SETTLE_CEILING_MS} ms; nothing was tapped`);
        }
      }
      await tapAt({ x: cell.x + cell.width / 2, y: cell.y + cell.height / 4 });
    },

    /**
     * Waits until nothing matches `predicate`: a native picker still closing
     * swallows the next touch (iPad simulator, 2026-11-20: the finger scroll
     * right after the photo picker's Done was lost).
     */
    async waitGone(predicate: string): Promise<void> {
      const gone = async (): Promise<boolean> => (await find('predicate string', predicate)).length === 0;
      await waitFor(gone, NATIVE_CEILING_MS, `${predicate} was still on the screen after ${NATIVE_CEILING_MS} ms`);
    },

    /**
     * Looks once, without waiting, for each Safari banner's dismiss button by Safari's own accessibility id (never a
     * label, which a page could share) and taps it, as Appium's autoDismissAlerts does; answers the ids dismissed.
     * Safari slid its adaptive dark mode banner in about 4 s after a page loaded, on every load until answered, and a
     * tap or keyboard caught by it failed (real iPhone Air, 2026-12-18, shyden-labs/playwright-devices#170).
     */
    async dismissSafariBanners(): Promise<string[]> {
      const dismissed: string[] = [];
      for (const id of SAFARI_BANNER_DISMISS_IDS) {
        const [element] = await find('accessibility id', id);
        if (element === undefined) continue;
        await call('POST', `${base}/element/${encodeURIComponent(element)}/click`, {});
        dismissed.push(id);
      }
      return dismissed;
    },

    /**
     * Brings a tab to the front as a person does: Safari's tab button, then the tab in its overview
     * (real iPhone Air, 2026-12-19, shyden-labs/playwright-devices#158). Safari labels a tab with its page's title,
     * which two tabs can share and a page can lack, so the tabs of that title are tried first, then the others,
     * until `isFront` says the page shows.
     */
    async showTab(title: string, isFront: () => Promise<boolean>): Promise<void> {
      if (await isFront()) return;
      const titled = `${TAB_ITEMS} AND label == ${JSON.stringify(title)}`;
      const tryTab = async (n: number): Promise<void> => {
        await openTabOverview();
        let all: string[] = [];
        const listed = async (): Promise<boolean> => {
          all = await find('predicate string', TAB_ITEMS);
          return all.length > 0;
        };
        await waitFor(listed, NATIVE_CEILING_MS, `Safari's tab overview did not show within ${NATIVE_CEILING_MS} ms`);
        const first = await find('predicate string', titled);
        const tab = [...first, ...all.filter((id) => !first.includes(id))][n];
        if (tab === undefined) throw new Error(`none of Safari's ${all.length} tabs was the page titled ${JSON.stringify(title)}`);
        await call('POST', `${base}/element/${encodeURIComponent(tab)}/click`, {});
        const overviewGone = async (): Promise<boolean> => (await find('predicate string', TAB_ITEMS)).length === 0;
        await waitFor(overviewGone, NATIVE_CEILING_MS, `Safari's tab overview was still open after ${NATIVE_CEILING_MS} ms`);
        if (!(await isFront())) await tryTab(n + 1);
      };
      await tryTab(0);
    },

    /** Looks once, without waiting, and taps the first of `labels` listed; answers it, or undefined when none showed. */
    async tapIfShown(labels: string[]): Promise<string | undefined> {
      const hit = await firstShown(labels);
      if (hit === undefined) return undefined;
      await call('POST', `${base}/element/${encodeURIComponent(hit.id)}/click`, {});
      return hit.label;
    },
  };
}
