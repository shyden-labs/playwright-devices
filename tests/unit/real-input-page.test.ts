import type { Locator, Page } from '@playwright/test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  hasFocus,
  isEditing,
  raisesKeyboard,
  readPlace,
  readView,
  realInputPage,
  watchTouch,
  type Place,
  type RealInput,
  type TouchWatch,
} from '../../src/devices/real-input-page.ts';
import type { Box } from '../../src/devices/screen-map.ts';
import type { ScreenPoint, WdaClock } from '../../src/devices/wda-client.ts';

/** Answers each of `values` in turn, then the last one for good. */
function inTurn<T>(values: T[]): () => T {
  let next = 0;
  return () => values[Math.min(next++, values.length - 1)] as T;
}

/** A clock that moves only when slept. */
function fakeClock(): WdaClock {
  let now = 0;
  return {
    now: () => now,
    sleep: (ms: number) => {
      now += ms;
      return Promise.resolve();
    },
  };
}

/** What shows of a 400 by 800 page with nothing covering it. */
const WHOLE_VIEW = { left: 0, top: 0, width: 400, height: 800 };

type View = typeof WHOLE_VIEW;

/** What a fake locator reports: its checked state (changed by a real tap when `flips`) and whether it has focus. */
interface FakeState {
  checked: boolean;
  flips: boolean;
  focused: boolean;
  /** Whether a tap on it raises the keyboard. */
  field?: boolean;
  /** What the page says of the tap's touch, read after read; unset, it landed on the target. */
  touch?: () => Promise<TouchWatch>;
}

const UNTOUCHED = (): FakeState => ({ checked: false, flips: true, focused: false });

/** A Playwright locator stand-in with a fixed box; records the calls it answers itself. */
/** Each `boundingBox` call: over Safari's inspector one took 0.55 s (shyden-labs/playwright-devices#161). */
const boundingBoxReads: string[] = [];

function fakeLocator(
  name: string,
  box: Box | null | (() => Box | null),
  calls: string[],
  view: View | (() => View) = WHOLE_VIEW,
  state: FakeState = UNTOUCHED(),
): Locator {
  const boxNow = typeof box === 'function' ? box : () => box;
  const viewNow = typeof view === 'function' ? view : () => view;
  const locator: Record<string, unknown> = {
    toString: () => name,
    selector: name,
    boundingBox: () => {
      boundingBoxReads.push(name);
      return Promise.resolve(boxNow());
    },
    // The place is read in the page; here it is the box last read, seen against `view`.
    isChecked: () => Promise.resolve(state.checked),
    // Focus and the place are read in the page; here focus is the state's, the place the box in turn, seen against `view`.
    evaluate: (read: unknown) => {
      if (read === hasFocus) return Promise.resolve(state.focused);
      if (read === raisesKeyboard) return Promise.resolve(state.field ?? false);
      const now = boxNow();
      return Promise.resolve({ box: now, centreY: (now?.y ?? 0) + (now?.height ?? 0) / 2, view: viewNow() } satisfies Place);
    },
    // The page's record of where the next touch lands.
    evaluateHandle: () =>
      Promise.resolve({ jsonValue: state.touch ?? (() => Promise.resolve<TouchWatch>({ landed: { hit: true, on: name } })) }),
    textContent: () => Promise.resolve(`text of ${name}`),
    click: () => {
      calls.push(`playwright click ${name}`);
      return Promise.resolve();
    },
    tap: () => {
      calls.push(`playwright tap ${name}`);
      return Promise.resolve();
    },
    fill: () => Promise.resolve(),
    first: () => fakeLocator(`${name}.first`, box, calls, view, state),
    locator: (selector: string) => fakeLocator(`${name} >> ${selector}`, box, calls, view, state),
    getByRole: (role: string) => fakeLocator(`${name} >> role=${role}`, box, calls, view, state),
  };
  return locator as unknown as Locator;
}

function fakePage(
  calls: string[],
  box: Box | null | (() => Box | null) = { x: 10, y: 20, width: 30, height: 40 },
  view: View | (() => View) = WHOLE_VIEW,
  state: FakeState = UNTOUCHED(),
): Page {
  const page: Record<string, unknown> = {
    goto: (url: string) => {
      calls.push(`goto ${url}`);
      return Promise.resolve(null);
    },
    title: () => Promise.resolve('Journey'),
    getByRole: (role: string) => fakeLocator(`role=${role}`, box, calls, view, state),
    getByLabel: (label: string) => fakeLocator(`label=${label}`, box, calls, view, state),
    getByTestId: (id: string) => fakeLocator(`testid=${id}`, box, calls, view, state),
    locator: (selector: string) => fakeLocator(selector, box, calls, view, state),
    keyboard: { type: () => Promise.resolve(), press: () => Promise.resolve() },
    mouse: { click: () => Promise.resolve(), wheel: () => Promise.resolve() },
    touchscreen: { tap: () => Promise.resolve() },
    setViewportSize: (size: { width: number; height: number }) => {
      calls.push(`playwright setViewportSize ${String(size.width)}x${String(size.height)}`);
      return Promise.resolve();
    },
    evaluate: () => Promise.resolve(typeof view === 'function' ? view() : view),
  };
  return page as unknown as Page;
}

function fakeInput(calls: string[], state?: FakeState): RealInput {
  return {
    pressKey: (key: string) => {
      calls.push(`wda key ${key}`);
      return Promise.resolve();
    },
    tapAt: (point: ScreenPoint, { raisesKeyboard: raises }: { raisesKeyboard: boolean }) => {
      calls.push(`wda tap ${point.x},${point.y}${raises ? ', the keyboard rising' : ''}`);
      if (state?.flips) state.checked = !state.checked;
      return Promise.resolve();
    },
    typeText: (text: string) => {
      calls.push(`wda type ${text}`);
      return Promise.resolve();
    },
    swipe: (from: ScreenPoint, to: ScreenPoint) => {
      calls.push(`finger drag ${from.x},${from.y} to ${to.x},${to.y}`);
      return Promise.resolve();
    },
  };
}

/** Screen point = page box centre, shifted down by a 100-point toolbar. */
const centreOnScreen = (box: Box): ScreenPoint => ({ x: box.x + box.width / 2, y: 100 + box.y + box.height / 2 });

function build(box?: Box | null | (() => Box | null), view = WHOLE_VIEW, state?: FakeState) {
  const calls: string[] = [];
  /** Each read of where the page sits on the screen: one marker search on the iPhone, ~2 s on a large page. */
  const screenReads: string[] = [];
  const clock = fakeClock();
  const page = realInputPage(fakePage(calls, box, view, state), {
    phone: 'the iPhone',
    input: fakeInput(calls, state),
    readScreenMap: (use?: 'drag') => (screenReads.push(use ?? 'aim'), Promise.resolve(centreOnScreen)),
    baseURL: 'http://127.0.0.1:4173/',
    clock,
  });
  return { calls, page, clock, screenReads };
}

/** Colour on the pixel_tablet emulator with the keyboard up (run 44974365844): 351 to 394, below what shows. */
const UNDER_KEYBOARD = { x: 16, y: 351, width: 873, height: 43 };
const TABLET_VIEW = { left: 0, top: 0, width: 1280, height: 312 };
const SHOWING = { x: 16, y: 151, width: 873, height: 43 };

/** A page whose input first clears what could cover it, as the iPhone clears Safari's banners, recording each clear. */
function buildClearing(box?: Box | null | (() => Box | null), view = WHOLE_VIEW) {
  const calls: string[] = [];
  const page = realInputPage(fakePage(calls, box, view), {
    phone: 'the iPhone',
    input: fakeInput(calls),
    readScreenMap: () => Promise.resolve(centreOnScreen),
    beforeInput: () => Promise.resolve(void calls.push('clear banners')),
    baseURL: 'http://127.0.0.1:4173/',
    clock: fakeClock(),
  });
  return { calls, page };
}

describe('realInputPage reads in the page (shyden-labs/playwright-devices#161)', () => {
  it("reads the target's box in the page itself, never through boundingBox, which took 0.55 s a call on the iPhone", async () => {
    boundingBoxReads.length = 0;
    const { calls, page } = build(inTurn([UNDER_KEYBOARD, UNDER_KEYBOARD, { ...SHOWING, y: 171 }, SHOWING, SHOWING]), TABLET_VIEW);

    await page.getByLabel('Colour').tap();

    expect(calls).toEqual(['finger drag 640,334 to 640,178', 'wda tap 452.5,272.5']);
    expect(boundingBoxReads).toEqual([]);
  });
});

describe('realInputPage beforeInput (shyden-labs/playwright-devices#161)', () => {
  // Real iPhone Air on Hands-On's calendar: Safari's banners were checked 4 times a tap, 0.35 s each.
  it('runs once before a tap, however many drags and screen reads the tap takes', async () => {
    const { calls, page } = buildClearing(inTurn([UNDER_KEYBOARD, UNDER_KEYBOARD, { ...SHOWING, y: 171 }, SHOWING, SHOWING]), TABLET_VIEW);

    await page.getByLabel('Colour').tap();

    expect(calls).toEqual(['clear banners', 'finger drag 640,334 to 640,178', 'wda tap 452.5,272.5']);
  });

  it('runs once before typing into a locator, which taps the field and then types', async () => {
    const { calls, page } = buildClearing();

    await page.getByLabel('Email').pressSequentially('ana@example.test');

    expect(calls).toEqual(['clear banners', 'wda tap 25,140', 'wda type ana@example.test']);
  });

  it('runs once before each keyboard key, typing, mouse click and touchscreen tap', async () => {
    const { calls, page } = buildClearing();

    await page.keyboard.type('hi');
    await page.keyboard.press('Enter');
    await page.mouse.click(5, 6);
    await page.touchscreen.tap(7, 8);

    expect(calls).toEqual([
      'clear banners',
      'wda type hi',
      'clear banners',
      'wda key Enter',
      'clear banners',
      'wda tap 5,106, the keyboard rising',
      'clear banners',
      'wda tap 7,108, the keyboard rising',
    ]);
  });
});

describe('realInputPage', () => {
  it('opens a relative URL against the base URL, which this route ignores otherwise', async () => {
    const { calls, page } = build();

    await page.goto('/journey.html');

    expect(calls).toEqual(['goto http://127.0.0.1:4173/journey.html']);
  });

  it('leaves an absolute URL as given', async () => {
    const { calls, page } = build();

    await page.goto('https://example.test/a');

    expect(calls).toEqual(['goto https://example.test/a']);
  });

  it('taps a locator with one real finger at its centre on the screen, never Playwright’s own tap', async () => {
    const { calls, page } = build();

    await page.getByRole('button').tap();
    await page.getByLabel('Name').click();

    expect(calls).toEqual(['wda tap 25,140', 'wda tap 25,140']);
  });

  it('keeps a locator chained from a locator on the real finger', async () => {
    const { calls, page } = build();

    await page.locator('form').getByRole('button').first().tap();

    expect(calls).toEqual(['wda tap 25,140']);
  });

  it('types through WebDriverAgent', async () => {
    const { calls, page } = build();

    await page.keyboard.type('hello');

    expect(calls).toEqual(['wda type hello']);
  });

  it("types a locator's text the way a person does: one real tap on the field, then the phone's own typing (shyden-labs/playwright-devices#67)", async () => {
    const { calls, page } = build();

    await page.getByLabel('Email').pressSequentially('ana@example.test');

    expect(calls).toEqual(['wda tap 25,140', 'wda type ana@example.test']);
  });

  it('checks an unchecked box with one real tap, and leaves a checked one alone', async () => {
    const state = { checked: false, flips: true, focused: false };
    const { calls, page } = build(undefined, WHOLE_VIEW, state);

    await page.getByLabel('Agree').check();
    await page.getByLabel('Agree').check();
    await page.getByLabel('Agree').setChecked(true);

    expect(calls).toEqual(['wda tap 25,140']);
    expect(state.checked).toBe(true);
  });

  it('unchecks a checked box with one real tap, and leaves an unchecked one alone', async () => {
    const state = { checked: true, flips: true, focused: false };
    const { calls, page } = build(undefined, WHOLE_VIEW, state);

    await page.getByLabel('Agree').uncheck();
    await page.getByLabel('Agree').setChecked(false);

    expect(calls).toEqual(['wda tap 25,140']);
    expect(state.checked).toBe(false);
  });

  it('fails by name when a real tap did not change the box', async () => {
    const { page } = build(undefined, WHOLE_VIEW, { checked: false, flips: false, focused: false });

    await expect(page.getByLabel('Agree').check()).rejects.toThrow('label=Agree is still unchecked after a real tap');
  });

  it('fails by name when a real tap did not untick the box', async () => {
    const { page } = build(undefined, WHOLE_VIEW, { checked: true, flips: false, focused: false });

    await expect(page.getByLabel('Agree').uncheck()).rejects.toThrow('label=Agree is still checked after a real tap');
  });

  it("reads focus in the page as the element being its document's active element", () => {
    const doc = { activeElement: null as unknown };
    const element = { ownerDocument: doc } as unknown as Element;

    expect(hasFocus(element)).toBe(false);
    doc.activeElement = element;
    expect(hasFocus(element)).toBe(true);
  });

  it('presses a key on the phone through keyboard.press', async () => {
    const { calls, page } = build();

    await page.keyboard.press('Enter');
    await page.keyboard.press('Escape');

    expect(calls).toEqual(['wda key Enter', 'wda key Escape']);
  });

  it('presses a key on a locator that has focus, as a person would after tapping into it', async () => {
    const { calls, page } = build(undefined, WHOLE_VIEW, { checked: false, flips: false, focused: true });

    await page.getByLabel('Search').press('Enter');

    expect(calls).toEqual(['wda key Enter']);
  });

  it('refuses a key on a locator without focus, naming why, since a phone gives focus only by a tap that would also press it', async () => {
    const { calls, page } = build();

    await expect(page.getByRole('button').press('Enter')).rejects.toThrow(
      'cannot press Enter on role=button: it does not have focus, and on a phone only a real tap gives focus; tap it instead, or tap a field first',
    );
    expect(calls).toEqual([]);
  });

  it('passes every read through to the real page and locator', async () => {
    const { page } = build();

    expect(await page.title()).toBe('Journey');
    expect(await page.getByTestId('t').textContent()).toBe('text of testid=t');
  });

  it("passes a locator's plain properties through unchanged", () => {
    const { page } = build();

    expect((page.getByTestId('t') as unknown as { selector: string }).selector).toBe('testid=t');
  });

  it('names a real Playwright locator, which has no name of its own, by its description when it cannot tap it', async () => {
    const bare = {
      evaluate: () => Promise.resolve({ box: null, centreY: 0, view: WHOLE_VIEW } satisfies Place),
      toString: () => "locator('#gone')",
    };
    const input: RealInput = {
      tapAt: () => Promise.resolve(),
      typeText: () => Promise.resolve(),
      swipe: () => Promise.resolve(),
      pressKey: () => Promise.resolve(),
    };
    const page = realInputPage({ locator: () => bare } as unknown as Page, {
      phone: 'the iPhone',
      input,
      readScreenMap: () => Promise.resolve(() => ({ x: 0, y: 0 })),
      baseURL: 'http://127.0.0.1:4321',
    });

    await expect(page.locator('#gone').click()).rejects.toThrow(
      "cannot tap locator('#gone'): it has no box on the page (hidden or detached)",
    );
  });

  it('refuses a tap on a locator with no box, naming it', async () => {
    const { calls, page } = build(null);

    await expect(page.getByRole('button').tap()).rejects.toThrow('cannot tap role=button: it has no box on the page (hidden or detached)');
    expect(calls).toEqual([]);
  });

  it('drags the page up by finger until a field under the keyboard shows, waits for it to stop, then taps it', async () => {
    const { calls, page } = build(inTurn([UNDER_KEYBOARD, UNDER_KEYBOARD, { ...SHOWING, y: 171 }, SHOWING, SHOWING]), TABLET_VIEW);

    await page.getByLabel('Colour').tap();

    // From 75% to 25% of what shows, at its middle; the toolbar stand-in adds 100 to y.
    expect(calls).toEqual(['finger drag 640,334 to 640,178', 'wda tap 452.5,272.5']);
  });

  it('reads the screen once for a finger drag, mapping both its ends from that one read (shyden-labs/playwright-devices#161)', async () => {
    // Real iPhone Air on Hands-On's calendar: each read searched a large accessibility tree, 1.95 s, 3 per tap.
    const { calls, page, screenReads } = build(
      inTurn([UNDER_KEYBOARD, UNDER_KEYBOARD, { ...SHOWING, y: 171 }, SHOWING, SHOWING]),
      TABLET_VIEW,
    );

    await page.getByLabel('Colour').tap();

    expect(calls).toEqual(['finger drag 640,334 to 640,178', 'wda tap 452.5,272.5']);
    // The drag asks for a map that may be kept past a toolbar move; the tap, for where the page sits now.
    expect(screenReads).toEqual(['drag', 'aim']);
  });

  it('drags the page down by finger when the target is above what shows', async () => {
    const view = { left: 0, top: 400, width: 400, height: 300 };
    const { calls, page } = build(
      inTurn([
        { x: 0, y: 100, width: 40, height: 20 },
        { x: 0, y: 100, width: 40, height: 20 },
        { x: 0, y: 500, width: 40, height: 20 },
      ]),
      view,
    );

    await page.getByRole('button').tap();

    // Aimed relative to what shows, as the screen map takes boxes (shyden-labs/playwright-devices#101).
    expect(calls).toEqual(['finger drag 200,175 to 200,325', 'wda tap 20,210']);
  });

  it('aims each drag relative to what shows once a drag has panned it, never below the keyboard', async () => {
    // pixel_tablet emulator, PR shyden-labs/playwright-devices#110's round: drag 1 panned what shows 0 to 178;
    // drags 2 to 5 were aimed 178 px low, under the keyboard, and the page saw none of them.
    const panned = { left: 50, top: 178, width: 1280, height: 312 };
    const below = { x: 16, y: 691.65625, width: 873.59375, height: 43 };
    const shows = { x: 16, y: 300, width: 873.59375, height: 43 };
    const { calls, page } = build(inTurn([below, below, shows, shows, shows]), panned);

    await page.getByLabel('Colour').tap();

    expect(calls).toEqual(['finger drag 640,334 to 640,178', 'wda tap 402.796875,243.5']);
  });

  it('aims a tap relative to what shows once the keyboard has panned it (shyden-labs/playwright-devices#161)', async () => {
    // OnePlus, android-cdp-3b402284-2026-12-19-0337: with the page panned under the keyboard, a tap aimed from the
    // page's own top landed that far below the Agree box, which stayed unchecked.
    const panned = { left: 0, top: 280, width: 400, height: 440 };
    const { calls, page } = build({ x: 100, y: 500, width: 40, height: 20 }, panned);

    await page.getByRole('button').tap();

    expect(calls).toEqual(['wda tap 120,330']);
  });

  describe('raisesKeyboard, run in the page', () => {
    const element = (tagName: string, more: object = {}) => ({ tagName, isContentEditable: false, ...more }) as unknown as Element;

    it.each([
      ['a text field', element('INPUT', { type: 'text' })],
      ['an email field', element('INPUT', { type: 'email' })],
      ['a text area', element('TEXTAREA')],
      ['an editable part of the page', element('DIV', { isContentEditable: true })],
      ["a field's label", element('LABEL', { control: element('INPUT', { type: 'search' }) })],
    ])('is so for %s', (_name, target) => {
      expect(raisesKeyboard(target)).toBe(true);
    });

    it.each([
      ['a button', element('BUTTON', { type: 'submit' })],
      ['a list', element('SELECT', { type: 'select-one' })],
      ['a label of nothing', element('LABEL', { control: null })],
      ...['checkbox', 'radio', 'button', 'submit', 'reset', 'image', 'range', 'color', 'file'].map((type): [string, Element] => [
        `an input of type ${type}`,
        element('INPUT', { type }),
      ]),
    ])('is not so for %s', (_name, target) => {
      expect(raisesKeyboard(target)).toBe(false);
    });
  });

  describe('watchTouch, run in the page', () => {
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    /** An element in a document that keeps its listeners, so a touch can be sent to it. */
    function inDocument() {
      let listener: ((event: unknown) => void) | undefined;
      const options: unknown[] = [];
      const page = {
        addEventListener: (type: string, listen: (event: unknown) => void, how: unknown) => {
          options.push(type, how);
          listener = listen;
        },
      };
      vi.stubGlobal('document', page);
      const element = {};
      const touch = (...path: unknown[]) => listener?.({ composedPath: () => path });
      return { element: element as unknown as Element, touch, options };
    }
    const node = (tagName: string, attributes: Record<string, string> = {}, more: object = {}) => ({
      tagName,
      getAttribute: (name: string) => attributes[name] ?? null,
      ...more,
    });

    // Safari on the iPhone never tells a listener on the window of a touch: 0 of 13 taps, against 9 of 9 on the document
    // or the link tapped (real iPhone Air, 2026-12-19, shyden-labs/playwright-devices#158).
    it('listens on the document for the next touch alone, before its elements can stop it, and never holds up scrolling', () => {
      const { element, options } = inDocument();
      expect(watchTouch(element)).toEqual({});
      expect(options).toEqual(['touchstart', { capture: true, once: true, passive: true }]);
    });

    it('records a hit when the touch lands on the element or inside it', () => {
      const { element, touch } = inDocument();
      const watch = watchTouch(element);
      touch(node('SPAN'), element);
      expect(watch).toEqual({ landed: { hit: true, on: '<span>' } });
    });

    it("records a hit when the touch lands on the element's own label, which passes the tap on", () => {
      const { element, touch } = inDocument();
      const watch = watchTouch(element);
      touch(node('SPAN'), node('LABEL', {}, { control: element }));
      expect(watch.landed?.hit).toBe(true);
    });

    it('records a miss naming what the touch landed on', () => {
      const { element, touch } = inDocument();
      const watch = watchTouch(element);
      touch(node('DIV', { id: 'banner', 'aria-label': 'Cookies' }), node('BODY'));
      expect(watch).toEqual({ landed: { hit: false, on: '<div id="banner" aria-label="Cookies">' } });
    });
  });

  it('says when a tap raises the keyboard, which the phone must wait for (shyden-labs/playwright-devices#187)', async () => {
    const { calls, page } = build({ x: 0, y: 0, width: 40, height: 20 }, WHOLE_VIEW, { ...UNTOUCHED(), field: true });

    await page.getByLabel('Name').tap();

    expect(calls).toEqual(['wda tap 20,110, the keyboard rising']);
  });

  describe('a tap whose touch does not reach its target (shyden-labs/playwright-devices#162)', () => {
    const BUTTON = { x: 0, y: 0, width: 40, height: 20 };

    it('fails at once naming what the touch landed on instead', async () => {
      const touch = () => Promise.resolve<TouchWatch>({ landed: { hit: false, on: '<div id="banner">' } });
      const { page, clock } = build(BUTTON, WHOLE_VIEW, { ...UNTOUCHED(), touch });

      await expect(page.getByRole('button').tap()).rejects.toThrow(
        'the tap on role=button at screen point (20, 110) landed on <div id="banner"> instead',
      );
      // Only the 100 ms the target was watched for before the tap.
      expect(clock.now()).toBe(100);
    });

    it('fails, saying so, when the page sees no touch within 2 s', async () => {
      const { calls, page, clock } = build(BUTTON, WHOLE_VIEW, { ...UNTOUCHED(), touch: () => Promise.resolve<TouchWatch>({}) });

      await expect(page.getByRole('button').tap()).rejects.toThrow(
        'the tap on role=button at screen point (20, 110) never reached the page: it saw no touch within 2000 ms, so something of the phone or its browser covers that point',
      );
      expect(clock.now()).toBe(2_100);
      // Never tapped a second time.
      expect(calls).toEqual(['wda tap 20,110']);
    });

    it('waits for a touch the page reports late', async () => {
      const touch = inTurn([Promise.resolve<TouchWatch>({}), Promise.resolve<TouchWatch>({ landed: { hit: true, on: 'button' } })]);
      const { calls, page, clock } = build(BUTTON, WHOLE_VIEW, { ...UNTOUCHED(), touch });

      await page.getByRole('button').tap();

      expect(calls).toEqual(['wda tap 20,110']);
      expect(clock.now()).toBeGreaterThan(0);
    });

    it('passes when the tap left the page: its record went with it', async () => {
      const gone = () =>
        Promise.reject(new Error('jsHandle.jsonValue: Execution context was destroyed, most likely because of a navigation'));
      const { calls, page } = build(BUTTON, WHOLE_VIEW, { ...UNTOUCHED(), touch: gone });

      await page.getByRole('link').tap();

      expect(calls).toEqual(['wda tap 20,110']);
    });

    it('fails with any other error of reading the record', async () => {
      const closed = () => Promise.reject(new Error('jsHandle.jsonValue: Target page, context or browser has been closed'));
      const { page } = build(BUTTON, WHOLE_VIEW, { ...UNTOUCHED(), touch: closed });

      await expect(page.getByRole('button').tap()).rejects.toThrow('has been closed');
    });
  });

  it('taps a target whose centre sits on the edge of what shows without dragging', async () => {
    const { calls, page } = build({ x: 0, y: 292, width: 40, height: 40 }, TABLET_VIEW);

    await page.getByRole('button').tap();

    expect(calls).toEqual(['wda tap 20,412']);
  });

  it('refuses at once, naming the target and where it stayed, when a finger drag no longer moves the page, and taps nothing (shyden-labs/playwright-devices#163)', async () => {
    const { calls, page } = build(UNDER_KEYBOARD, TABLET_VIEW);

    await expect(page.getByLabel('Colour').tap()).rejects.toThrow(
      'cannot tap label=Colour: its centre stayed at page y 372.5, outside what shows (0 to 312): a finger drag no longer moves the page',
    );
    expect(calls.filter((c) => c.startsWith('finger drag'))).toHaveLength(1);
    expect(calls.filter((c) => c.startsWith('wda tap'))).toEqual([]);
  });

  it('keeps dragging while each finger drag moves the page, however many it takes, then taps (shyden-labs/playwright-devices#163)', async () => {
    const calls: string[] = [];
    // Each drag brings the target 100 px up: from page y 2000 its centre shows after 17 drags (y 300, centre 310 of 312).
    const box = () => ({ x: 0, y: 2000 - 100 * calls.filter((c) => c.startsWith('finger drag')).length, width: 40, height: 20 });
    const page = realInputPage(fakePage(calls, box, TABLET_VIEW), {
      phone: 'the iPhone',
      input: fakeInput(calls),
      readScreenMap: () => Promise.resolve(centreOnScreen),
      baseURL: 'http://127.0.0.1:4173/',
      clock: fakeClock(),
    });

    await page.getByRole('button').tap();

    expect(calls.filter((c) => c.startsWith('finger drag'))).toHaveLength(17);
    expect(calls.at(-1)).toBe('wda tap 20,410');
  });

  it('refuses, naming the last two reads, when the target never stops moving within 5 s', async () => {
    let y = 0;
    const { calls, page } = build(() => ({ x: 0, y: (y += 10), width: 40, height: 20 }));

    await expect(page.getByRole('button').tap()).rejects.toThrow(
      /^cannot tap role=button: it did not stop moving within 5000 ms; last two places: \{"box":\{"x":0,"y":\d+0,"width":40,"height":20\},"centreY":\d+,"view":\{[^}]+\}\} then \{"box":\{"x":0,"y":\d+0,"width":40,"height":20\},"centreY":\d+,"view":\{[^}]+\}\}$/,
    );
    expect(calls).toEqual([]);
  });

  it('aims only once what shows stops moving, though the target’s own box never moves', async () => {
    // pixel_tablet emulator, run 45027508984: a drag panned what shows (visualViewport.offsetTop) on for
    // about 400 ms, as a fling, while the Colour box stayed put; the aim read offsetTop about 20 mid-fling,
    // the pan ended at 117, and the finger landed about 194 px low, on Chrome's bar above the keyboard.
    const calls: string[] = [];
    const clock = fakeClock();
    const view = () => ({ ...TABLET_VIEW, top: Math.min(117, Math.floor(clock.now() / 100) * 20) });
    const page = realInputPage(fakePage(calls, SHOWING, view), {
      phone: 'the iPhone',
      input: fakeInput(calls),
      readScreenMap: () => Promise.resolve(centreOnScreen),
      baseURL: 'http://127.0.0.1:4173/',
      clock,
    });

    await page.getByLabel('Colour').tap();

    expect(calls).toEqual(['wda tap 452.5,155.5']);
  });

  it('checks again, and drags, when what shows shrinks while the tap is aimed, so the finger never lands below the page', async () => {
    // pixel_tablet emulator, run 45353878042: the keyboard rose in two steps, what shows going to 600 CSS px
    // and 1.8 s later to 312. Colour (centre 372.5) was checked against 600, the aim was read against 312,
    // and the finger landed on the keyboard, typing an "l", so the colour list never opened.
    const calls: string[] = [];
    let keyboardUp = false;
    let dragged = false;
    const input = fakeInput(calls);
    const page = realInputPage(
      fakePage(
        calls,
        () => (dragged ? SHOWING : UNDER_KEYBOARD),
        () => ({ ...TABLET_VIEW, height: keyboardUp ? 312 : 600 }),
      ),
      {
        phone: 'the iPhone',
        input: { ...input, swipe: (from, to, options) => ((dragged = true), input.swipe(from, to, options)) },
        readScreenMap: () => ((keyboardUp = true), Promise.resolve(centreOnScreen)),
        baseURL: 'http://127.0.0.1:4173/',
        clock: fakeClock(),
      },
    );

    await page.getByLabel('Colour').tap();

    expect(calls).toEqual(['finger drag 640,334 to 640,178', 'wda tap 452.5,272.5']);
  });

  it('refuses, naming the target, when what shows moves during each of five aims, and taps nothing', async () => {
    const calls: string[] = [];
    let height = 600;
    const page = realInputPage(
      fakePage(calls, SHOWING, () => ({ ...TABLET_VIEW, height })),
      {
        phone: 'the iPhone',
        input: fakeInput(calls),
        readScreenMap: () => ((height += 1), Promise.resolve(centreOnScreen)),
        baseURL: 'http://127.0.0.1:4173/',
        clock: fakeClock(),
      },
    );

    await expect(page.getByLabel('Colour').tap()).rejects.toThrow(
      'cannot tap label=Colour: what shows moved while each of 5 taps was aimed',
    );
    expect(calls).toEqual([]);
  });

  it('refuses a target that loses its box while the page settles, naming it', async () => {
    const { calls, page } = build(inTurn<Box | null>([UNDER_KEYBOARD, UNDER_KEYBOARD, null]), TABLET_VIEW);

    await expect(page.getByLabel('Colour').tap()).rejects.toThrow(
      'cannot tap label=Colour: it has no box on the page (hidden or detached)',
    );
    expect(calls).toEqual(['finger drag 640,334 to 640,178']);
  });

  it.each([
    ['locator fill', (page: Page) => page.getByLabel('Name').fill('x'), 'fill'],
    ['keyboard down', (page: Page) => page.keyboard.down('Shift'), 'keyboard.down'],
    ['mouse wheel', (page: Page) => page.mouse.wheel(1, 2), 'mouse.wheel'],
  ])('refuses %s, which is not routed to real input yet, rather than fake it', (_name, act, method) => {
    const { page } = build();

    expect(() => act(page)).toThrow(`not routed to real input yet: ${method}`);
  });
});

describe('a tap at a page point (shyden-labs/playwright-devices#118)', () => {
  it('makes mouse.click(x, y) one real tap at that page point, through the page-to-screen map', async () => {
    const { calls, page } = build();

    await page.mouse.click(120, 300);

    expect(calls).toEqual(['wda tap 120,400, the keyboard rising']);
  });

  it('makes touchscreen.tap(x, y) the same real tap', async () => {
    const { calls, page } = build();

    await page.touchscreen.tap(5, 6);

    expect(calls).toEqual(['wda tap 5,106, the keyboard rising']);
  });

  it('takes the point relative to what shows, as Playwright does, after the page has panned', async () => {
    const { calls, page } = build(undefined, { left: 0, top: 200, width: 400, height: 300 });

    await page.mouse.click(10, 250);

    expect(calls).toEqual(['wda tap 10,350, the keyboard rising']);
  });

  it.each([
    ['above', 10, -1],
    ['below', 10, 801],
    ['left of', -1, 10],
    ['right of', 401, 10],
  ])('refuses a point %s what shows, naming the point and what shows, and taps nothing', async (_where, x, y) => {
    const { calls, page } = build();

    await expect(page.mouse.click(x, y)).rejects.toThrow(`cannot tap page point (${x}, ${y}): outside what shows (x 0 to 400, y 0 to 800)`);
    expect(calls).toEqual([]);
  });

  it.each([
    ['a right click', { button: 'right' as const }],
    ['a double click', { clickCount: 2 }],
    ['a held click', { delay: 50 }],
  ])('refuses %s, which one finger tap cannot make', async (_name, options) => {
    const { calls, page } = build();

    await expect(page.mouse.click(1, 2, options)).rejects.toThrow(
      `not routed to real input yet: mouse.click with ${JSON.stringify(options)}`,
    );
    expect(calls).toEqual([]);
  });
});

describe('a finger drag made with the mouse (shyden-labs/playwright-devices#116)', () => {
  it('makes move, down, moves and up one real finger drag from where it went down to where it went up', async () => {
    const { calls, page, screenReads } = build();

    await page.mouse.move(300, 200);
    await page.mouse.down();
    await page.mouse.move(200, 200, { steps: 5 });
    await page.mouse.move(100, 200);
    expect(calls).toEqual([]);
    await page.mouse.up();

    expect(calls).toEqual(['finger drag 300,300 to 100,300']);
    expect(screenReads).toHaveLength(1);
  });

  it('clears what could cover the page once, before the drag', async () => {
    const { calls, page } = buildClearing();

    await page.mouse.move(300, 200);
    await page.mouse.down();
    await page.mouse.move(100, 200);
    await page.mouse.up();

    expect(calls).toEqual(['clear banners', 'finger drag 300,300 to 100,300']);
  });

  it('lifts the finger without a flick, so the page stops where the mouse did', async () => {
    const holds: boolean[] = [];
    const page = realInputPage(fakePage([]), {
      phone: 'the iPhone',
      input: { ...fakeInput([]), swipe: (_from, _to, { hold }) => Promise.resolve(void holds.push(hold)) },
      readScreenMap: () => Promise.resolve(centreOnScreen),
      baseURL: 'http://127.0.0.1:4173/',
    });

    await page.mouse.move(300, 200);
    await page.mouse.down();
    await page.mouse.move(100, 200);
    await page.mouse.up();

    expect(holds).toEqual([true]);
  });

  it('makes a down and up in one place one real tap', async () => {
    const { calls, page } = build();

    await page.mouse.move(120, 300);
    await page.mouse.down();
    await page.mouse.up();

    expect(calls).toEqual(['wda tap 120,400, the keyboard rising']);
  });

  it('drags again from where the last drag ended, or from a new place', async () => {
    const { calls, page } = build();

    await page.mouse.move(300, 200);
    await page.mouse.down();
    await page.mouse.move(100, 200);
    await page.mouse.up();
    await page.mouse.down();
    await page.mouse.move(100, 400);
    await page.mouse.up();
    await page.mouse.move(50, 60);
    await page.mouse.down();
    await page.mouse.move(70, 60);
    await page.mouse.up();

    expect(calls).toEqual(['finger drag 300,300 to 100,300', 'finger drag 100,300 to 100,500', 'finger drag 50,160 to 70,160']);
  });

  it.each([
    ['a bend', [100, 260], [50, 200], '(100, 260)'],
    ['a turn back', [50, 200], [100, 200], '(50, 200)'],
    ['a return to the start', [100, 200], [300, 200], '(100, 200)'],
  ] as [string, [number, number], [number, number], string][])(
    'refuses %s, which one straight finger drag cannot make, and touches nothing',
    async (_name, through, end, named) => {
      const { calls, page } = build();

      await page.mouse.move(300, 200);
      await page.mouse.down();
      await page.mouse.move(...through);
      await page.mouse.move(...end);

      await expect(page.mouse.up()).rejects.toThrow(
        `not routed to real input yet: a drag from (300, 200) to (${end.join(', ')}) through ${named}, as one finger drag goes straight`,
      );
      expect(calls).toEqual([]);
    },
  );

  it.each([
    ['starts', [401, 200], [100, 200], '(401, 200)'],
    ['ends', [300, 200], [300, 801], '(300, 801)'],
  ] as [string, [number, number], [number, number], string][])(
    'refuses a drag that %s outside what shows, naming the point, and touches nothing',
    async (_name, start, end, named) => {
      const { calls, page } = build();

      await page.mouse.move(...start);
      await page.mouse.down();
      await page.mouse.move(...end);

      await expect(page.mouse.up()).rejects.toThrow(`cannot drag through page point ${named}: outside what shows (x 0 to 400, y 0 to 800)`);
      expect(calls).toEqual([]);
    },
  );

  it('starts afresh after a refused drag', async () => {
    const { calls, page } = build();

    await page.mouse.move(401, 200);
    await page.mouse.down();
    await page.mouse.move(100, 200);
    await expect(page.mouse.up()).rejects.toThrow('outside what shows');
    await page.mouse.down();
    await page.mouse.move(50, 200);
    await page.mouse.up();

    expect(calls).toEqual(['finger drag 100,300 to 50,300']);
  });

  it('refuses a second move with no down, as a finger cannot hover', async () => {
    const { page } = build();

    await page.mouse.move(1, 2);

    await expect(page.mouse.move(3, 4)).rejects.toThrow(
      'a finger cannot hover: mouse.move(3, 4) after mouse.move(1, 2) with no mouse.down between them',
    );
  });

  it('lets the mouse move again after a click, which leaves it where it clicked', async () => {
    const { calls, page } = build();

    await page.mouse.move(120, 300);
    await page.mouse.click(120, 300);
    await page.mouse.down();
    await page.mouse.move(20, 300);
    await page.mouse.up();
    await page.mouse.move(1, 2);
    await page.mouse.click(5, 6);
    await page.mouse.move(7, 8);

    expect(calls).toEqual(['wda tap 120,400, the keyboard rising', 'finger drag 120,400 to 20,400', 'wda tap 5,106, the keyboard rising']);
  });

  it('refuses a click while the finger is down', async () => {
    const { calls, page } = build();

    await page.mouse.move(1, 2);
    await page.mouse.down();

    await expect(page.mouse.click(1, 2)).rejects.toThrow('mouse.click while the finger is already down');
    expect(calls).toEqual([]);
  });

  it('refuses a down with no move before it to say where', async () => {
    const { page } = build();

    await expect(page.mouse.down()).rejects.toThrow('mouse.down with no mouse.move before it: a finger needs a point to touch');
  });

  it('refuses a down while the finger is down', async () => {
    const { page } = build();

    await page.mouse.move(1, 2);
    await page.mouse.down();

    await expect(page.mouse.down()).rejects.toThrow('mouse.down while the finger is already down');
  });

  it('refuses an up with no down', async () => {
    const { page } = build();

    await page.mouse.move(1, 2);

    await expect(page.mouse.up()).rejects.toThrow('mouse.up with no mouse.down before it');
  });

  it.each([
    ['a right button', { button: 'right' as const }],
    ['a middle button', { button: 'middle' as const }],
    ['a double click', { clickCount: 2 }],
  ])('refuses %s, which a finger does not have, on down and on up', async (_name, options) => {
    const { calls, page } = build();

    await page.mouse.move(1, 2);
    await expect(page.mouse.down(options)).rejects.toThrow(`not routed to real input yet: mouse.down with ${JSON.stringify(options)}`);
    await page.mouse.down();
    await expect(page.mouse.up(options)).rejects.toThrow(`not routed to real input yet: mouse.up with ${JSON.stringify(options)}`);
    expect(calls).toEqual([]);
  });
});

describe('realInputPage page size (shyden-labs/playwright-devices#121)', () => {
  // Shyden, 2026-12-26 (AC2): "Fail, naming width". A real phone has its own width; emulating another is a desktop pose
  // (his rule of 2026-11-13), and on the emulators Playwright's call was ignored on one route and faked on the other.
  it('refuses setViewportSize at once, naming the phone and the width it shows, and sizes nothing', async () => {
    const { calls, page } = build();

    await expect(page.setViewportSize({ width: 375, height: 667 })).rejects.toThrow(
      new Error(
        'page.setViewportSize({"width":375,"height":667}) cannot run on the iPhone: a real phone keeps its own width, 400 CSS pixels here',
      ),
    );
    expect(calls).toEqual([]);
  });
});

describe('realInputPage after typing put the keyboard away (shyden-labs/playwright-devices#194)', () => {
  // Real iPhone Air, 2026-12-19: typing grew what shows from 424 to 744, and the next touch brought the keyboard back
  // over the journey's tick box 195 to 310 ms after the tap was sent, which then never reached the page (9 of 12).
  const TYPED = { left: 0, top: 0, width: 400, height: 744 };
  const KEYBOARD_UP = { ...TYPED, height: 424 };

  /** A form whose keyboard goes away as `type` types and comes back at the next touch, which scrolls it by 200. */
  function buildForm({ y, before = KEYBOARD_UP, editing = true }: { y: number; before?: View; editing?: boolean }) {
    const calls: string[] = [];
    let view = before;
    const box = { x: 10, y, width: 30, height: 40 };
    const input = fakeInput(calls);
    const raw = fakePage(
      calls,
      () => ({ ...box }),
      () => view,
    );
    Object.assign(raw, { evaluate: (read: unknown) => Promise.resolve(read === isEditing ? editing : view) });
    const page = realInputPage(raw, {
      phone: 'the iPhone',
      input: {
        ...input,
        typeText: (text) => ((view = TYPED), input.typeText(text)),
        pressKey: (key) => ((view = TYPED), input.pressKey(key)),
        swipe: (from, to, options) => ((view = KEYBOARD_UP), (box.y -= 200), input.swipe(from, to, options)),
      },
      readScreenMap: () => Promise.resolve(centreOnScreen),
      baseURL: 'http://127.0.0.1:4173/',
      clock: fakeClock(),
    });
    return { calls, page };
  }

  it.each([
    ['typing', (page: Page) => page.keyboard.type('a'), 'wda type a'],
    ['a key', (page: Page) => page.keyboard.press('a'), 'wda key a'],
  ])('drags a target clear of where the keyboard comes back after %s, then taps it', async (_what, keys, sent) => {
    const { calls, page } = buildForm({ y: 440 });
    await keys(page);

    await page.getByLabel('Agree').tap();

    // From 75% to 25% of the 424 that show with the keyboard up; the toolbar stand-in adds 100 to y.
    expect(calls).toEqual([sent, 'finger drag 200,418 to 200,206', 'wda tap 25,360']);
  });

  it('taps a target above the keyboard at once', async () => {
    const { calls, page } = buildForm({ y: 300 });
    await page.keyboard.type('a');

    await page.getByLabel('Name').tap();

    expect(calls).toEqual(['wda type a', 'wda tap 25,420']);
  });

  it('taps at once when no field has focus any more, so no keyboard comes back', async () => {
    const { calls, page } = buildForm({ y: 440, editing: false });
    await page.keyboard.type('a');

    await page.getByLabel('Agree').tap();

    expect(calls).toEqual(['wda type a', 'wda tap 25,560']);
  });

  it("takes Safari's toolbar moving by 2 px as no keyboard", async () => {
    const { calls, page } = buildForm({ y: 722, before: { ...TYPED, height: 742 } });
    await page.keyboard.type('a');

    await page.getByLabel('Agree').tap();

    expect(calls).toEqual(['wda type a', 'wda tap 25,842']);
  });
});

describe('realInputPage how a drag ends (shyden-labs/playwright-devices#194)', () => {
  // Real iPhone Air, 2026-12-19: each flick coasted 400 px, past what shows with the keyboard up, and the next one
  // back again: up to 11 touches and 33 s for one tick.
  it.each([
    ['below what shows', 1200],
    ['above what shows', -400],
    ['far below: coasting took 2.6 s for 720 px, a drag that stops 0.9 s for 300 (shyden-labs/playwright-devices#161)', 9000],
  ])('stops the page where the finger lifts, for a target %s', async (_what, centre) => {
    const calls: string[] = [];
    const box = { x: 10, y: centre - 20, width: 30, height: 40 };
    const ends: unknown[] = [];
    const page = realInputPage(
      fakePage(calls, () => ({ ...box })),
      {
        phone: 'the iPhone',
        input: { ...fakeInput(calls), swipe: (_from, _to, options) => (ends.push(options), (box.y = 300), Promise.resolve()) },
        readScreenMap: () => Promise.resolve(centreOnScreen),
        baseURL: 'http://127.0.0.1:4173/',
        clock: fakeClock(),
      },
    );

    await page.getByLabel('Agree').tap();

    expect(ends).toEqual([{ hold: true }]);
  });
});

describe('isEditing', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    ['a field has focus', { activeElement: 'field', body: 'body' }, true],
    ['nothing but the page has focus', { activeElement: 'body', body: 'body' }, false],
    ['nothing has focus', { activeElement: null, body: 'body' }, false],
  ])('says whether %s', (_what, document, expected) => {
    vi.stubGlobal('document', document);

    expect(isEditing()).toBe(expected);
  });
});

describe('readView', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reads the size of what shows from the visual viewport, which the keyboard shrinks', () => {
    vi.stubGlobal('window', { innerWidth: 400, innerHeight: 800, visualViewport: { width: 400, height: 424 } });

    expect(readView()).toEqual({ width: 400, height: 424 });
  });

  it('falls back to the window size where there is no visual viewport', () => {
    vi.stubGlobal('window', { innerWidth: 400, innerHeight: 800, visualViewport: null });

    expect(readView()).toEqual({ width: 400, height: 800 });
  });
});

describe('readPlace', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reads the element's centre and the visual viewport in the same page coordinates", () => {
    vi.stubGlobal('window', {
      scrollX: 0,
      scrollY: 500,
      visualViewport: { offsetLeft: 4, offsetTop: 92, pageLeft: 4, pageTop: 592, width: 382, height: 310.5 },
      innerWidth: 390,
      innerHeight: 580,
    });
    const element = {
      getBoundingClientRect: () => ({ x: 8, y: 257, top: 257, width: 100, height: 42 }),
      getClientRects: () => [{}],
    } as unknown as Element;

    expect(readPlace(element)).toEqual({
      box: { x: 8, y: 257, width: 100, height: 42 },
      centreY: 278,
      view: { left: 4, top: 92, width: 382, height: 310.5 },
    });
  });

  it("reads the top of what shows in the element's own frame on Safari, where a client rect is relative to what shows", () => {
    // iPhone 18 Pro simulator, PR shyden-labs/playwright-devices#110's round: offsetTop, pageTop and scrollY were
    // equal throughout, and Colour's centre at 295.6 showed, though it lay above offsetTop (303).
    vi.stubGlobal('window', {
      scrollX: 0,
      scrollY: 303,
      visualViewport: { offsetLeft: 0, offsetTop: 303, pageLeft: 0, pageTop: 303, width: 402, height: 411 },
      innerWidth: 402,
      innerHeight: 714,
    });
    const element = {
      getBoundingClientRect: () => ({ x: 16, y: 274.578125, top: 274.578125, width: 200, height: 42 }),
      getClientRects: () => [{}],
    } as unknown as Element;

    expect(readPlace(element)).toEqual({
      box: { x: 16, y: 274.578125, width: 200, height: 42 },
      centreY: 295.578125,
      view: { left: 0, top: 0, width: 402, height: 411 },
    });
  });

  it('falls back to the whole window where there is no visual viewport', () => {
    vi.stubGlobal('window', { visualViewport: null, innerWidth: 390, innerHeight: 580 });
    // A hidden element: no client rects, so no box.
    const element = {
      getBoundingClientRect: () => ({ x: 0, y: 10, top: 10, width: 0, height: 20 }),
      getClientRects: () => [],
    } as unknown as Element;

    expect(readPlace(element)).toEqual({ box: null, centreY: 20, view: { left: 0, top: 0, width: 390, height: 580 } });
  });
});
