/**
 * Page boxes to Android screen pixels (shyden-labs/playwright-devices#7).
 *
 * Chrome's page content is not in the uiautomator dump (measured on the
 * OnePlus CPH2653, 2026-11-20), so no marker can be found there. Instead Chrome's
 * own views give its page area, whose bottom edge is the page's; the page
 * reports its visual viewport; and the content's top is the area's bottom less
 * the viewport's height on screen. Both are read afresh for every action, and
 * again within one when what shows changes size, as Chrome's toolbar hides and
 * shows while the page scrolls.
 */
import type { Box } from './screen-map.ts';
import type { ScreenPoint, ScreenRect, WdaClock } from './wda-client.ts';
import { realClock } from './clock.ts';

/** The page's visual viewport, as the page reports it. */
export interface PageViewport {
  devicePixelRatio: number;
  offsetLeft: number;
  offsetTop: number;
  scale: number;
  height: number;
}

/**
 * The centre of `box` in the phone's pixels. Playwright's box on Android Chrome is already measured from what
 * shows, the visual viewport's offset taken off (OnePlus CPH2653, 2026-11-27: panned 279.43 px under the
 * keyboard, a box at page y 454.23 read 174.80), so the offset is not taken off again
 * (shyden-labs/playwright-devices#67).
 */
export function androidPagePoint(box: Box, viewport: PageViewport, area: ScreenRect): ScreenPoint {
  const pixels = viewport.scale * viewport.devicePixelRatio;
  const contentTop = area.y + area.height - viewport.height * pixels;
  return {
    x: area.x + (box.x + box.width / 2) * pixels,
    y: contentTop + (box.y + box.height / 2) * pixels,
  };
}

/** The part of Playwright's `Page` the map needs. */
export interface ViewportPage {
  evaluate(fn: () => PageViewport): Promise<PageViewport>;
}

/** The part of the Android screen the map needs. */
export interface PageAreaReader {
  pageArea(): Promise<ScreenRect>;
}

function readViewport(): PageViewport {
  const viewport = window.visualViewport;
  return {
    devicePixelRatio: window.devicePixelRatio,
    offsetLeft: viewport?.offsetLeft ?? 0,
    offsetTop: viewport?.offsetTop ?? 0,
    scale: viewport?.scale ?? 1,
    height: viewport?.height ?? window.innerHeight,
  };
}

/** How long the page may take to settle after a keyboard shows or hides, or the toolbar moves. */
const SETTLE_CEILING_MS = 5_000;

/**
 * How far apart two reads must agree before the page counts as settled: the screen showed the keyboard up to 130 ms
 * before the page's viewport shrank (OnePlus, 2026-12-19, shyden-labs/playwright-devices#161), so this is well past it.
 */
const SETTLE_POLL_MS = 500;

/** What the map rests on, as the page reports it: where a drag pans what shows to does not count, its size does. */
const sizeOf = ({ devicePixelRatio, scale, height }: PageViewport): string => JSON.stringify([devicePixelRatio, scale, height]);

/**
 * The Android page stand-in's `readScreenMap`: reads where the page sits on
 * the screen, then maps any number of page boxes to the screen points
 * at their centres. The page's viewport and Chrome's page area are read until two
 * reads in a row agree: right after typing, the page still reported the old
 * viewport while the screen already showed the keyboard (measured 2026-11-20),
 * and a tap from that mix landed 1,127 pixels too high.
 *
 * Settling takes half a second, so the map is
 * kept while what shows keeps its size, but only within one action: its
 * `beforeInput` forgets it, as the page can report an old size right after
 * typing (shyden-labs/playwright-devices#161).
 */
export function androidScreenMapOf(
  page: ViewportPage,
  screen: PageAreaReader,
  clock: WdaClock = realClock,
): { readScreenMap: () => Promise<(box: Box) => ScreenPoint>; beforeInput: () => Promise<void> } {
  let kept: { size: string; toScreen: (box: Box) => ScreenPoint } | undefined;
  const read = async () => JSON.stringify({ viewport: await page.evaluate(readViewport), area: await screen.pageArea() });
  const readScreenMap = async (): Promise<(box: Box) => ScreenPoint> => {
    if (kept !== undefined && sizeOf(await page.evaluate(readViewport)) === kept.size) return kept.toScreen;
    const deadline = clock.now() + SETTLE_CEILING_MS;
    // Each read waits for the one before: a recursive wait, not a loop.
    const settle = async (previous: string): Promise<(box: Box) => ScreenPoint> => {
      const current = await read();
      if (current === previous) {
        const { viewport, area } = JSON.parse(current) as { viewport: PageViewport; area: ScreenRect };
        const toScreen = (box: Box) => androidPagePoint(box, viewport, area);
        kept = { size: sizeOf(viewport), toScreen };
        return toScreen;
      }
      if (clock.now() >= deadline) {
        throw new Error(`the page did not settle within ${SETTLE_CEILING_MS} ms; last two reads: ${previous} then ${current}`);
      }
      await clock.sleep(SETTLE_POLL_MS);
      return settle(current);
    };
    const first = await read();
    await clock.sleep(SETTLE_POLL_MS);
    return settle(first);
  };
  return {
    readScreenMap,
    beforeInput: () => {
      kept = undefined;
      return Promise.resolve();
    },
  };
}
