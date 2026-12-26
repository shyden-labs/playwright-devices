/**
 * The phone session's desktop equivalents (shyden-labs/playwright-devices#68), so one spec runs on the
 * phones and on every desktop browser. A desktop browser's own input is real, so the page is Playwright's
 * own; each native step becomes what a person does there:
 * - a tap is a click (a desktop browser has no touch), failing at once when something covers its target;
 * - the file and photo steps set the shipped file in the file chooser the previous click opened;
 * - a native choice moves through the focused select by arrow keys, then Enter;
 * - a finger scroll is the mouse wheel.
 */
import type { FileChooser, Locator, Page } from '@playwright/test';
import type { DeviceSession } from './device-session.ts';
import type { PhoneFiles } from './phone-connect.ts';
import { createPopups, withPopups } from './popups.ts';

/** The phones' native picker ceiling: the slowest measured opened in 26 s. */
const CHOOSER_CEILING_MS = 60_000;

/** One wheel turn: 30% of an 800 px tall page, the share of the screen a finger scroll moves. */
const WHEEL_PX = 240;

/** Locator methods that make a locator, so the result keeps tap as a click. */
const LOCATOR_MAKERS = new Set([
  'locator',
  'getByRole',
  'getByLabel',
  'getByTestId',
  'getByText',
  'getByPlaceholder',
  'getByAltText',
  'getByTitle',
  'first',
  'last',
  'nth',
  'filter',
  'and',
  'or',
]);

/** `target`'s property `prop`: a method bound to it, with any locator it makes wrapped by `wrap`. */
function passThrough(target: object, prop: string | symbol, wrap: (locator: Locator) => Locator): unknown {
  const value: unknown = Reflect.get(target, prop, target);
  if (typeof value !== 'function') return value;
  if (typeof prop === 'string' && LOCATOR_MAKERS.has(prop)) {
    return (...args: unknown[]) => wrap((value as (...a: unknown[]) => Locator).apply(target, args));
  }
  return (value as (...a: unknown[]) => unknown).bind(target);
}

/**
 * What is at `element`'s centre point, and whether a click there reaches it: the element, something inside it, or its
 * own label, whose click the browser passes on. Run in the page by `locator.evaluate`; `at` and `view` are the page's
 * own `document.elementFromPoint` and window size there.
 */
export function landingAt(
  element: Element,
  at: (x: number, y: number) => Element | null = (x, y) => document.elementFromPoint(x, y),
  view: { width: number; height: number } = { width: window.innerWidth, height: window.innerHeight },
): { hit: boolean; on: string } {
  // The centre of what shows: a target taller or wider than the window has its own centre out of sight.
  const box = element.getBoundingClientRect();
  const left = Math.max(box.left, 0);
  const top = Math.max(box.top, 0);
  const right = Math.min(box.left + box.width, view.width);
  const bottom = Math.min(box.top + box.height, view.height);
  const on = at((left + right) / 2, (top + bottom) / 2);
  if (on === null) return { hit: false, on: 'nothing' };
  const named = (name: string): string => {
    const value = on.getAttribute(name);
    return value ? ` ${name}="${value}"` : '';
  };
  return {
    hit: element.contains(on) || ('control' in on && on.control === element),
    on: `<${on.tagName.toLowerCase()}${named('id')}${named('aria-label')}>`,
  };
}

/**
 * A desktop tap: a click, failing at once, naming what covers the target, when the click would land on something else,
 * as a tap on a phone does (shyden-labs/playwright-devices#162). Playwright's click waits while another element takes the
 * pointer, so a covered tap ran to the test's timeout (shyden-labs/playwright-devices#218).
 */
async function desktopTap(locator: Locator): Promise<void> {
  await locator.scrollIntoViewIfNeeded();
  // Handed over as itself, to run in the page with its own defaults: a wrapping arrow function would not reach the page.
  const inPage: (element: Element) => ReturnType<typeof landingAt> = landingAt;
  const landed = await locator.evaluate(inPage);
  if (!landed.hit) throw new Error(`the tap on ${locator.toString()} landed on ${landed.on} instead`);
  await locator.click();
}

/** Playwright's own desktop page, with a locator's tap made a click, on each popup too (shyden-labs/playwright-devices#158). */
export function desktopPage(page: Page): Page {
  const wrapLocator = (locator: Locator): Locator =>
    new Proxy(locator, {
      get: (target, prop) => (prop === 'tap' ? () => desktopTap(target) : passThrough(target, prop, wrapLocator)),
    });
  const popups = createPopups(() => {
    page.on('popup', (popup) => {
      popups.emit(desktopPage(popup));
    });
  });
  return withPopups(new Proxy(page, { get: (target, prop) => passThrough(target, prop, wrapLocator) }), popups);
}

/** The focused select's option labels and selected index, null when what has focus is not a select; run in the page. */
export function focusedSelect(
  view: { activeElement: unknown; isSelect: (element: unknown) => boolean } = {
    activeElement: document.activeElement,
    isSelect: (element) => element instanceof HTMLSelectElement,
  },
): { labels: string[]; selected: number } | null {
  if (!view.isSelect(view.activeElement)) return null;
  const select = view.activeElement as { options: ArrayLike<{ label: string }>; selectedIndex: number };
  return { labels: Array.from(select.options, (option) => option.label), selected: select.selectedIndex };
}

export interface DesktopSessionOptions {
  page: Page;
  files: PhoneFiles;
}

/** The session a desktop project's test gets: the phone's steps as a person takes them at a desktop browser. */
export function desktopSession({ page, files }: DesktopSessionOptions): DeviceSession {
  // A chooser that opened before its step asks for it is kept: the click that opens it comes first.
  const opened: FileChooser[] = [];
  const keep = (chooser: FileChooser) => {
    opened.push(chooser);
  };
  page.on('filechooser', keep);

  async function nextChooser(): Promise<FileChooser> {
    const waiting = opened.shift();
    if (waiting !== undefined) return waiting;
    try {
      const chooser = await page.waitForEvent('filechooser', { timeout: CHOOSER_CEILING_MS });
      // `keep` was handed this chooser too; left queued, the next step would take it again (CI run 45993980442).
      opened.splice(0, opened.length, ...opened.filter((kept) => kept !== chooser));
      return chooser;
    } catch (error) {
      throw new Error(`no file chooser opened within ${CHOOSER_CEILING_MS} ms: click the file field before nativeChooseFile`, {
        cause: error,
      });
    }
  }

  return {
    page,
    nativeChooseFile: async () => {
      await (await nextChooser()).setFiles(files.document);
    },
    nativeChoosePhoto: async () => {
      await (await nextChooser()).setFiles(files.photo);
    },
    nativeChoose: async (option) => {
      const select = await page.evaluate(focusedSelect, undefined);
      if (select === null) throw new Error(`no select has focus: click the select before nativeChoose("${option}")`);
      const target = select.labels.indexOf(option);
      if (target === -1) throw new Error(`the focused select has no option "${option}"; it offers: ${select.labels.join(', ')}`);
      const key = target > select.selected ? 'ArrowDown' : 'ArrowUp';
      for (let moved = 0; moved < Math.abs(target - select.selected); moved++) await page.keyboard.press(key);
      await page.keyboard.press('Enter');
    },
    fingerScroll: async () => {
      const size = page.viewportSize() ?? { width: 1280, height: 800 };
      await page.mouse.move(size.width / 2, size.height / 2);
      await page.mouse.wheel(0, WHEEL_PX);
    },
    screenshot: () => page.screenshot(),
    close: () => {
      page.off('filechooser', keep);
      return Promise.resolve();
    },
  };
}
