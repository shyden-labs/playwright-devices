/**
 * The phone session's desktop equivalents (shyden-labs/playwright-devices#68), so one spec runs on the
 * phones and on every desktop browser. A desktop browser's own input is real, so the page is Playwright's
 * own; each native step becomes what a person does there:
 * - a tap is a click (a desktop browser has no touch), failing at once, naming the cover, when one covers its target;
 * - the file and photo steps set the shipped file in the file chooser the previous click opened;
 * - a native choice moves through the focused select by arrow keys, then Enter;
 * - a finger scroll is the mouse wheel.
 */
import type { FileChooser, Locator, Page } from '@playwright/test';
import type { DeviceSession } from './device-session.ts';
import type { PhoneFiles } from './phone-connect.ts';
import { realClock } from './clock.ts';
import { createPopups, withPopups } from './popups.ts';
import type { WdaClock } from './wda-client.ts';

/** How a landing with no element at its point begins: no cover, the page not yet answering there. */
const NOTHING_AT = 'nothing at';
/** How often a tap that found nothing reads again: about three frames at 60 Hz. */
const NOTHING_POLL_MS = 50;
/** How long a tap waits for the page to answer at its point: a page that has not in 2 s is not about to. */
const NOTHING_CEILING_MS = 2000;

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
 * The element a click on `element` would land on, at the centre of what shows of it, and whether that is a hit: the
 * element, something inside it, or a label of it, whose click the browser hands to it. Runs in the page through
 * `locator.evaluate`, where `at`, `view` and `visibility` default to the page's own `document.elementFromPoint`,
 * window and `document.visibilityState`. Nothing at the point is named with the point, the window and whether the page
 * shows, what Firefox's null right after a tab closed needs to be read by (shyden-labs/playwright-devices#235).
 */
export function landingAt(
  element: Element,
  at: (x: number, y: number) => Element | null = (x, y) => document.elementFromPoint(x, y),
  view: { width: number; height: number } = { width: window.innerWidth, height: window.innerHeight },
  visibility: () => string = () => document.visibilityState,
): { hit: boolean; on: string } {
  // A target larger than the window has its own centre out of sight; a click lands in the part that shows.
  const rect = element.getBoundingClientRect();
  const x = (Math.max(rect.left, 0) + Math.min(rect.left + rect.width, view.width)) / 2;
  const y = (Math.max(rect.top, 0) + Math.min(rect.top + rect.height, view.height)) / 2;
  const on = at(x, y);
  if (on === null) {
    const where = `(${String(x)}, ${String(y)}) of a ${String(view.width)} by ${String(view.height)} window`;
    return { hit: false, on: `${NOTHING_AT} ${where}, the page ${visibility()}` };
  }
  const attribute = (name: string): string => {
    const value = on.getAttribute(name);
    return value ? ` ${name}="${value}"` : '';
  };
  return {
    hit: element.contains(on) || ('control' in on && on.control === element),
    on: `<${on.tagName.toLowerCase()}${attribute('id')}${attribute('aria-label')}>`,
  };
}

/**
 * A tap at a desktop browser: a click, unless something else covers the target, when it fails at once naming it, as a
 * phone's tap does (shyden-labs/playwright-devices#162). Playwright's own click would wait while the cover takes the
 * pointer, to the test's timeout (shyden-labs/playwright-devices#218). Nothing at the point is no cover: the page has
 * not answered there yet, as Firefox's right after a second tab closed (round 52306603457), so the tap reads again
 * every `NOTHING_POLL_MS` until `NOTHING_CEILING_MS`, then fails naming what it read (shyden-labs/playwright-devices#235).
 */
async function desktopTap(locator: Locator, clock: WdaClock): Promise<void> {
  await locator.scrollIntoViewIfNeeded();
  // Handed over as itself, so it runs in the page with the page's own defaults.
  const inPage: (element: Element) => ReturnType<typeof landingAt> = landingAt;
  const deadline = clock.now() + NOTHING_CEILING_MS;
  let landed = await locator.evaluate(inPage);
  while (!landed.hit && landed.on.startsWith(NOTHING_AT)) {
    if (clock.now() >= deadline) {
      throw new Error(`the tap on ${locator.toString()} landed on ${landed.on} for ${String(NOTHING_CEILING_MS)} ms`);
    }
    await clock.sleep(NOTHING_POLL_MS);
    landed = await locator.evaluate(inPage);
  }
  if (!landed.hit) throw new Error(`the tap on ${locator.toString()} landed on ${landed.on} instead`);
  await locator.click();
}

/** Playwright's own desktop page, with a locator's tap made a click, on each popup too (shyden-labs/playwright-devices#158). */
export function desktopPage(page: Page, clock: WdaClock = realClock): Page {
  const wrapLocator = (locator: Locator): Locator =>
    new Proxy(locator, {
      get: (target, prop) => (prop === 'tap' ? () => desktopTap(target, clock) : passThrough(target, prop, wrapLocator)),
    });
  const popups = createPopups(() => {
    page.on('popup', (popup) => {
      popups.emit(desktopPage(popup, clock));
    });
  });
  return withPopups(new Proxy(page, { get: (target, prop) => passThrough(target, prop, wrapLocator) }), popups);
}

/** The focused select's option labels, null when what has focus is not a select; run in the page. */
export function focusedSelect(
  view: { activeElement: unknown; isSelect: (element: unknown) => boolean } = {
    activeElement: document.activeElement,
    isSelect: (element) => element instanceof HTMLSelectElement,
  },
): { labels: string[] } | null {
  if (!view.isSelect(view.activeElement)) return null;
  const select = view.activeElement as { options: ArrayLike<{ label: string }> };
  return { labels: Array.from(select.options, (option) => option.label) };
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
      if (!select.labels.includes(option))
        throw new Error(`the focused select has no option "${option}"; it offers: ${select.labels.join(', ')}`);
      // Its label typed, then Enter: the one keyboard way that picked it in Chromium, Firefox and WebKit on macOS, where
      // arrow keys changed nothing (round 51874333360, shyden-labs/playwright-devices#224).
      await page.keyboard.type(option);
      await page.keyboard.press('Enter');
    },
    fingerScroll: async () => {
      const size = page.viewportSize() ?? { width: 1280, height: 800 };
      await page.mouse.move(size.width / 2, size.height / 2);
      await page.mouse.wheel(0, WHEEL_PX);
    },
    // The page's own HTML stands for the phone's screen description; a desktop browser has no device log.
    screenSource: () => page.content(),
    moreEvidence: () => Promise.resolve([]),
    screenshot: () => page.screenshot(),
    close: () => {
      page.off('filechooser', keep);
      return Promise.resolve();
    },
  };
}
