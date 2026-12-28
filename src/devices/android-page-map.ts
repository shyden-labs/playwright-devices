/**
 * Page boxes to Android screen pixels (shyden-labs/playwright-devices#7).
 *
 * Chrome's page content is not in the uiautomator dump (measured on the
 * OnePlus CPH2653, 2026-11-20), so no marker can be found there. Instead Chrome's
 * own views give its page area, whose bottom edge is the page's; the page
 * reports its visual viewport; and the content's top is the area's bottom less
 * the viewport's height on screen, never above Chrome's toolbar while the keyboard
 * bar shows (shyden-labs/playwright-devices#240). Both are read afresh for every action, and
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
 * The centre of `box` in the phone's pixels. Chrome's boxes are already relative to what shows (the visual
 * viewport): after a finger drag panned the pixel_tablet emulator's page 176.5 px, subtracting the pan again
 * put the touch 175 px above its target (run 44993134413).
 */
export function androidPagePoint(box: Box, viewport: PageViewport, area: PageArea): ScreenPoint {
  const pixels = viewport.scale * viewport.devicePixelRatio;
  const fromBottom = area.y + area.height - viewport.height * pixels;
  // With the keyboard bar up, Chrome 159 runs the viewport below the bar's top while the page stays under the toolbar
  // (pixel_tablet, round 52405167678: 176 counted up from the bar, 240 measured, the toolbar ending at 242), so the
  // toolbar's bottom bounds it. Without the bar the toolbar slides away on a scroll, so it is left out there.
  const toolbarBottom = area.bar === undefined || area.toolbar === undefined ? undefined : area.toolbar.y + area.toolbar.height;
  const contentTop = toolbarBottom === undefined ? fromBottom : Math.max(fromBottom, toolbarBottom);
  const top = contentTop + box.y * pixels;
  const bottom = top + box.height * pixels;
  // Only the part above Chrome's keyboard accessory view takes a touch for the page.
  const reachable = area.coveredFrom !== undefined && area.coveredFrom > top ? Math.min(bottom, area.coveredFrom) : bottom;
  return {
    x: area.x + (box.x + box.width / 2) * pixels,
    y: (top + reachable) / 2,
  };
}

/** Where Chrome draws the page, and where on the screen its keyboard accessory view starts covering it, if it does. */
export interface PageArea extends ScreenRect {
  coveredFrom?: number;
  /** Chrome's bar above the keyboard, when it shows: kept for the notes, not used to aim. */
  bar?: ScreenRect;
  /** Chrome's whole page view, before the cut at the bar, when the bar shows: kept for the notes, not used to aim. */
  whole?: ScreenRect;
  /** Chrome's toolbar above the page, when listed: with the keyboard bar up the page never starts above its bottom. */
  toolbar?: ScreenRect;
}

/** The part of Playwright's `Page` the map needs. */
export interface ViewportPage {
  evaluate(fn: () => PageViewport): Promise<PageViewport>;
}

/** The part of the Android screen the map needs. */
export interface PageAreaReader {
  pageArea(): Promise<PageArea>;
  /** Kept beside the touches sent, when the screen keeps them. */
  note?(what: string): void;
}

/** The page's viewport, read inside the page (passed to `page.evaluate`). */
export function readViewport(): PageViewport {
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
        const { viewport, area } = JSON.parse(current) as { viewport: PageViewport; area: PageArea };
        const toScreen = (box: Box) => {
          screen.note?.(
            `aim at box ${JSON.stringify(box)} from viewport ${JSON.stringify(viewport)} and page area ${JSON.stringify(area)}`,
          );
          return androidPagePoint(box, viewport, area);
        };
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
