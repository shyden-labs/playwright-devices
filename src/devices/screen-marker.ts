/**
 * Page boxes to screen points, measured afresh for every tap
 * (shyden-labs/playwright-devices#7).
 *
 * The page draws a 100x100 marker at its scroll position, reads the marker's
 * own client rect, the phone's accessibility tree says where it landed
 * (WebDriverAgent on iOS, a uiautomator dump on Android), and the marker is
 * removed again. Measuring on every call follows the browser's toolbar, which
 * can move after a scroll.
 *
 * The marker is absolute, not fixed: with the keyboard up the iPhone Air
 * scrolled the page by 49 px and drew a fixed marker 49 px above the page's
 * own coordinates, so a tap after typing landed on the line above its target
 * (shyden-labs/playwright-devices#54, 2026-11-26).
 */
import { MARKER_CSS_SIZE, screenMap, type Box, type MarkerPlace, type ScreenMapUse } from './screen-map.ts';
import type { ScreenPoint, WdaClock } from './wda-client.ts';
import { realClock } from './clock.ts';

/** The marker's accessibility label: the name the phone lists it by. */
export const MARKER_LABEL = 'playwright-devices screen marker';

/** The part of Playwright's `Page` the marker needs. */
export interface MarkerPage {
  evaluate<R, A>(fn: (arg: A) => R, arg: A): Promise<R>;
  isClosed(): boolean;
}

/** Where the phone lists an element, by its accessibility label. */
export interface MarkerReader {
  rectOf(accessibilityId: string): Promise<Box>;
}

interface MarkerSpec {
  label: string;
  size: number;
}

/** Draws the marker at the page's scroll position and answers where its own client rect says it is. */
function drawMarker({ label, size }: MarkerSpec): MarkerPlace {
  const marker = document.createElement('div');
  marker.setAttribute('role', 'img');
  marker.setAttribute('aria-label', label);
  Object.assign(marker.style, {
    position: 'absolute',
    left: `${window.scrollX}px`,
    top: `${window.scrollY}px`,
    width: `${size}px`,
    height: `${size}px`,
    zIndex: '2147483647',
    pointerEvents: 'none',
    background: 'rgb(255, 0, 255)',
  });
  document.body.append(marker);
  const { x, y } = marker.getBoundingClientRect();
  return { cssLeft: x, cssTop: y };
}

/**
 * What shows of the page: Safari's toolbar, the keyboard and zoom each change it, and with it where the page sits
 * on the screen. Scrolling alone does not: page boxes are read relative to what shows.
 */
function whatShows(): string {
  const view = visualViewport;
  return JSON.stringify([window.innerWidth, window.innerHeight, view?.offsetLeft, view?.offsetTop, view?.width, view?.height, view?.scale]);
}

/**
 * Where the page is scrolled, and what shows of it: unchanged across a read means the page held still. It runs in
 * the page, sent as its source, so it repeats `whatShows` rather than calling it.
 */
function pageAt(): string {
  const view = visualViewport;
  return JSON.stringify([
    window.scrollX,
    window.scrollY,
    window.innerWidth,
    window.innerHeight,
    view?.offsetLeft,
    view?.offsetTop,
    view?.width,
    view?.height,
    view?.scale,
  ]);
}

/** A `whatShows` reading's page width and zoom: its first and last entries. */
function widthAndZoom(shows: string): string {
  const list = JSON.parse(shows) as unknown[];
  return JSON.stringify([list[0], list.at(-1)]);
}

/** Whether two `whatShows` readings have the same page width and zoom. */
function sameZoomAndWidth(a: string, b: string): boolean {
  return widthAndZoom(a) === widthAndZoom(b);
}

function removeMarker({ label }: MarkerSpec): void {
  for (const marker of document.querySelectorAll(`[aria-label="${label}"]`)) marker.remove();
}

/** Playwright's error for a call in flight when a page closes, as when its test times out. */
const PAGE_CLOSED = /has been closed/;

/** How long the page may take to stop moving after a keyboard shows or hides, or the toolbar moves. */
const SETTLE_CEILING_MS = 5_000;

/** Pause between reads while the page settles. */
const SETTLE_POLL_MS = 100;

/**
 * Where the marker rests. One read is enough when the page held still across it: its scroll and what shows were
 * the same before and after, and the marker read back square, as a read taken while the page moves did not
 * (100 by 102 on the iPhone Air, 2026-11-20). Each read searches the page's accessibility tree, about 0.45 s on
 * the iPhone Air, and a far tap took four (shyden-labs/playwright-devices#161). Otherwise the marker is read
 * until two reads in a row agree.
 */
async function restingRect(page: MarkerPage, reader: MarkerReader, clock: WdaClock): Promise<Box> {
  const before = await page.evaluate(pageAt, undefined);
  const first = await reader.rectOf(MARKER_LABEL);
  // A page that closed mid-read has nothing left to move, and asking it would only fail.
  if (first.width === first.height && (page.isClosed() || (await page.evaluate(pageAt, undefined)) === before)) return first;
  return settledRect(reader, clock, first);
}

/** Reads the marker until two reads in a row agree, failing at the ceiling naming the last two. */
async function settledRect(reader: MarkerReader, clock: WdaClock, first: Box): Promise<Box> {
  const deadline = clock.now() + SETTLE_CEILING_MS;
  // Each read waits for the one before: a recursive wait, not a loop.
  const settle = async (previous: Box): Promise<Box> => {
    const current = await reader.rectOf(MARKER_LABEL);
    if (JSON.stringify(current) === JSON.stringify(previous)) return current;
    if (clock.now() >= deadline) {
      throw new Error(
        `the marker did not settle within ${SETTLE_CEILING_MS} ms; last two reads: ${JSON.stringify(previous)} then ${JSON.stringify(current)}`,
      );
    }
    await clock.sleep(SETTLE_POLL_MS);
    return settle(current);
  };
  return settle(first);
}

/**
 * A `readScreenMap` for the page stand-in: reads where the page sits on the
 * screen, then maps any number of page boxes to screen points. The marker
 * is read where it rests (`restingRect`): right after typing on the iPhone Air it
 * read back 100 by 102 points while the keyboard moved the page (2026-11-20). Each
 * read is a search of the page's accessibility tree, 1.95 s on a large page
 * (shyden-labs/playwright-devices#161), so the map is kept, and read again only
 * once what shows has changed. For a drag it is kept while the zoom and the page's
 * width hold: a toolbar or keyboard that moved shifts where the drag starts, still
 * inside what shows, but not how far it moves the page.
 */
export function screenMapOf(
  page: MarkerPage,
  reader: MarkerReader,
  clock: WdaClock = realClock,
): (use?: ScreenMapUse) => Promise<(box: Box) => ScreenPoint> {
  const spec: MarkerSpec = { label: MARKER_LABEL, size: MARKER_CSS_SIZE };
  // `dragged`: the map has served a drag since it was read. Safari can then have moved the page on the screen while
  // what shows reads the same (iPhone Duo simulator, round 51908660317: 21 px), so the next aim reads it afresh
  // (shyden-labs/playwright-devices#228).
  let kept: { shows: string; toScreen: (box: Box) => ScreenPoint; dragged: boolean } | undefined;
  const read = async (use?: ScreenMapUse): Promise<(box: Box) => ScreenPoint> => {
    if (kept !== undefined) {
      const shows = await page.evaluate(whatShows, undefined);
      if (use === 'drag' && (shows === kept.shows || sameZoomAndWidth(shows, kept.shows))) {
        kept.dragged = true;
        return kept.toScreen;
      }
      if (use !== 'drag' && shows === kept.shows && !kept.dragged) return kept.toScreen;
    }
    const place = await page.evaluate(drawMarker, spec);
    try {
      const map = screenMap(place, await restingRect(page, reader, clock));
      const toScreen = (box: Box) => map.centreOf(box);
      // A page that closed mid-read, as when its test timed out, keeps nothing.
      if (page.isClosed()) return toScreen;
      // Read once the marker has settled, so the map is kept against what shows once the page stopped moving.
      kept = { shows: await page.evaluate(whatShows, undefined), toScreen, dragged: use === 'drag' };
      return toScreen;
    } finally {
      // The marker goes with a closed page: removing it there would only add 'Target closed' to the test's own
      // failure (Hands-On on the iPhone, shyden-labs/playwright-devices#161).
      if (!page.isClosed()) await page.evaluate(removeMarker, spec);
    }
  };
  return async (use) => {
    const toScreen = await read(use).catch((error: unknown) => {
      if (PAGE_CLOSED.test(String(error))) return undefined;
      throw error;
    });
    // Its own words: Playwright's would read as a second failure of the test, beside its time-out.
    if (toScreen === undefined) throw new Error('the page closed while a tap was being aimed');
    return toScreen;
  };
}
