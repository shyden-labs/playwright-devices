import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Box } from '../../src/devices/screen-map.ts';
import type { ScreenPoint, WdaClock } from '../../src/devices/wda-client.ts';
import { androidPagePoint, androidScreenMapOf, type PageViewport } from '../../src/devices/android-page-map.ts';

/** The screen point at a box's centre, from one read of the screen. */
const pointOf = ({ readScreenMap }: ReturnType<typeof androidScreenMapOf>, box: Box): Promise<ScreenPoint> =>
  readScreenMap().then((toScreen) => toScreen(box));

/** Chrome's page area on the OnePlus CPH2653 (2026-11-20): its top is under the toolbar. */
const AREA = { x: 0, y: 160, width: 1440, height: 2854 };

/** The page as Chrome reported it there: density 560 / 160, no zoom, toolbar shown. */
const VIEWPORT: PageViewport = { devicePixelRatio: 3.5, offsetLeft: 0, offsetTop: 0, scale: 1, height: 758.29 };

describe('androidPagePoint', () => {
  it("answers a box's centre in the phone's pixels, the page starting where the visual viewport's height ends at the area's bottom", () => {
    const point = androidPagePoint({ x: 16, y: 100, width: 200, height: 40 }, VIEWPORT, AREA);
    // content top = 3014 - 758.29 * 3.5 = 360 (the toolbar's bottom edge)
    expect(point.x).toBeCloseTo(116 * 3.5, 6);
    expect(point.y).toBeCloseTo(360 + 120 * 3.5, 1);
  });

  it('follows the toolbar when it hides after a scroll: the viewport grows and the content starts higher', () => {
    const point = androidPagePoint({ x: 0, y: 0, width: 0, height: 0 }, { ...VIEWPORT, height: 815.43 }, AREA);
    expect(point.y).toBeCloseTo(3014 - 815.43 * 3.5, 6);
  });

  it('takes the box as Playwright gives it on Android, already measured from what shows: a visual viewport panned under the keyboard is not subtracted again (shyden-labs/playwright-devices#67)', () => {
    // OnePlus CPH2653, Chrome, 2026-11-27 (evidence/probe-agree-tap-android-cdp-*): after a finger drag the
    // visual viewport sat 279.43 px down the page, and Agree's box read y 174.80, its page y 454.23 less that
    // offset. Subtracting the offset again put the tap 279 px too high, off the page, and the box stayed unticked.
    const panned: PageViewport = { devicePixelRatio: 3.5, offsetLeft: 0, offsetTop: 279.43, scale: 1, height: 437.43 };
    const point = androidPagePoint({ x: 16, y: 174.8, width: 265.6, height: 16 }, panned, AREA);
    expect(point.x).toBeCloseTo((16 + 132.8) * 3.5, 6);
    expect(point.y).toBeCloseTo(3014 - 437.43 * 3.5 + (174.8 + 8) * 3.5, 6);
  });

  it('allows for pinch zoom, the box again measured from what shows', () => {
    const point = androidPagePoint(
      { x: 50, y: 60, width: 0, height: 0 },
      { devicePixelRatio: 2, offsetLeft: 10, offsetTop: 20, scale: 2, height: 400 },
      { x: 0, y: 200, width: 1600, height: 1800 },
    );
    expect(point).toEqual({ x: 50 * 2 * 2, y: 2000 - 400 * 2 * 2 + 60 * 2 * 2 });
  });

  it("aims at the part of a box above where Chrome's keyboard accessory covers the page", () => {
    // pixel_tablet emulator, run 45040015654: Colour ran 709.5 to 795.5 on the screen, the accessory view
    // covered from 752, and the box's centre (752.5) went to Chrome; the uncovered part's centre is 730.8.
    const point = androidPagePoint(
      { x: 16, y: 234.765625, width: 873.59375, height: 43 },
      { devicePixelRatio: 2, offsetLeft: 0, offsetTop: 116.5, scale: 1, height: 264 },
      { x: 0, y: 48, width: 2560, height: 720, coveredFrom: 752 },
    );
    expect(point.x).toBeCloseTo(905.59, 2);
    expect(point.y).toBeCloseTo((240 + 234.765625 * 2 + 752) / 2, 6);
  });

  it('aims at the centre when the covered part starts below the box', () => {
    const point = androidPagePoint(
      { x: 16, y: 100, width: 200, height: 40 },
      { devicePixelRatio: 2, offsetLeft: 0, offsetTop: 0, scale: 1, height: 264 },
      { x: 0, y: 48, width: 2560, height: 720, coveredFrom: 752 },
    );
    expect(point.y).toBeCloseTo(240 + 120 * 2, 6);
  });

  it('aims at Colour on the pixel_tablet emulator after a finger drag panned the page 176.5 px', () => {
    // Run 44993134413: the box read centre y 196.25 with offsetTop 176.5; subtracting the pan again aimed
    // at screen y 279.5 and the touch landed on the label at client y 197, 175 px above Colour.
    const point = androidPagePoint(
      { x: 16, y: 174.75, width: 873.59, height: 43 },
      { devicePixelRatio: 2, offsetLeft: 0, offsetTop: 176.5, scale: 1, height: 312 },
      { x: 0, y: 48, width: 2560, height: 816 },
    );
    expect(point.y).toBeCloseTo(240 + 196.25 * 2, 6);
  });

  it("never starts the page above Chrome's toolbar while the keyboard bar shows: Chrome 159 runs the viewport below the bar's top (shyden-labs/playwright-devices#240)", () => {
    // pixel_tablet emulator, Chrome 159, round 52405167678: the bar's top was 736 and the viewport 280 CSS px, so
    // counting up from the bar put the page's top at 176; the touches the page saw put it at 240, under the toolbar
    // ending at 242, the same as with no keyboard. Agree (visual y 216 to 232) took the touch at 192, on <output>.
    const point = androidPagePoint(
      { x: 16, y: 216.0625, width: 873.59375, height: 16 },
      { devicePixelRatio: 2, offsetLeft: 0, offsetTop: 255, scale: 1, height: 280 },
      {
        x: 0,
        y: 48,
        width: 2560,
        height: 688,
        toolbar: { x: 0, y: 48, width: 2560, height: 194 },
        bar: { x: 0, y: 736, width: 2560, height: 128 },
        coveredFrom: 720,
      },
    );
    expect(point.y).toBeCloseTo(242 + (216.0625 + 8) * 2, 6);
  });

  it('keeps counting up from the bar when that already starts the page under the toolbar, as on Chrome 133', () => {
    // pixel_tablet emulator, Chrome 133, run 45040015654's geometry with the toolbar listed: 768 - 264 * 2 = 240.
    const point = androidPagePoint(
      { x: 16, y: 100, width: 200, height: 40 },
      { devicePixelRatio: 2, offsetLeft: 0, offsetTop: 0, scale: 1, height: 264 },
      {
        x: 0,
        y: 48,
        width: 2560,
        height: 720,
        toolbar: { x: 0, y: 48, width: 2560, height: 192 },
        bar: { x: 0, y: 768, width: 2560, height: 128 },
      },
    );
    expect(point.y).toBeCloseTo(240 + 120 * 2, 6);
  });

  it("starts the page under Chrome's toolbar whenever the toolbar is listed, with no keyboard bar too (shyden-labs/playwright-devices#240)", () => {
    // pixel_9 emulator, Chrome 159, round 52405167678: the toolbar came back (listed 142 to 292) and the viewport
    // shrank to 789.33 CSS px, so counting up from the area's bottom put the page's top at 352; the touch the page saw
    // (sent to 907, seen at 235.43) put it at 289. "Open a second tab" (202 to 220.7) took the touch 24 px low, on a
    // label. While the toolbar hides it is not listed at all (the same run's earlier aims).
    const point = androidPagePoint(
      { x: 16, y: 202.06548, width: 132.94643, height: 18.66667 },
      { devicePixelRatio: 2.625, offsetLeft: 0, offsetTop: 0, scale: 1, height: 789.33331 },
      { x: 0, y: 142, width: 1080, height: 2282, toolbar: { x: 0, y: 142, width: 1080, height: 150 } },
    );
    expect(point.y).toBeCloseTo(292 + (202.06548 + 18.66667 / 2) * 2.625, 6);
  });
});

/** A clock that only moves when the code sleeps; past 5 s means a wait without its ceiling. */
function fakeClock(): WdaClock {
  let t = 0;
  return {
    now: () => t,
    sleep: (ms: number) => {
      t += ms;
      if (t > 5_000) return Promise.reject(new Error('waited past 5000 ms: a wait has no ceiling'));
      return Promise.resolve();
    },
  };
}

/** Answers each value in turn, the last one repeating. */
function inTurn<T>(values: T[]): () => Promise<T> {
  let i = 0;
  return () => Promise.resolve(values[Math.min(i++, values.length - 1)] as T);
}

describe('androidScreenMapOf', () => {
  it('waits for the keyboard to finish resizing the page: a read mixing the old viewport and the new area is not used', async () => {
    // Measured 2026-11-20: right after typing, the page still said 759 while the dump already showed the shrunk area.
    // Reads: before the keyboard; the mix (old viewport, shrunk area); then settled, twice.
    const page = { evaluate: inTurn([VIEWPORT, VIEWPORT, { ...VIEWPORT, height: 437.43 }]) };
    const shrunk = { ...AREA, height: 1727 };
    const screen = { pageArea: inTurn([AREA, shrunk]) };

    const point = await pointOf(androidScreenMapOf(page, screen, fakeClock()), { x: 16, y: 355, width: 265.6, height: 44.3 });

    expect(point.y).toBeCloseTo(160 + 1727 - 437.43 * 3.5 + (355 + 22.15) * 3.5, 1);
  });

  it('does not take two quick reads of the same mix for a settled page (shyden-labs/playwright-devices#161)', async () => {
    // OnePlus, 2026-12-19 (settle-run1.log): the screen showed the keyboard 60 to 130 ms before the page's viewport shrank.
    const clock = fakeClock();
    const shrunk = { ...AREA, height: 1727 };
    const page = { evaluate: () => Promise.resolve(clock.now() < 200 ? VIEWPORT : { ...VIEWPORT, height: 437.43 }) };

    const point = await pointOf(androidScreenMapOf(page, { pageArea: inTurn([shrunk]) }, clock), {
      x: 16,
      y: 355,
      width: 265.6,
      height: 44.3,
    });

    expect(point.y).toBeCloseTo(160 + 1727 - 437.43 * 3.5 + (355 + 22.15) * 3.5, 1);
  });

  it('notes the box, viewport and page area each aim used, so a failed tap shows what it was aimed from', async () => {
    // pixel_tablet emulator, run 45035234085: the Colour tap went to 906,753 and the page saw nothing; the
    // failure's dump came 60 s later, after the viewport changed, so the aim could not be rebuilt.
    const notes: string[] = [];
    const page = { evaluate: inTurn([VIEWPORT]) };
    const screen = { pageArea: inTurn([AREA]), note: (what: string) => notes.push(what) };

    await pointOf(androidScreenMapOf(page, screen, fakeClock()), { x: 16, y: 355, width: 265.6, height: 44.3 });

    expect(notes).toEqual([
      `aim at box ${JSON.stringify({ x: 16, y: 355, width: 265.6, height: 44.3 })} from viewport ${JSON.stringify(VIEWPORT)} and page area ${JSON.stringify(AREA)}`,
    ]);
  });

  it('fails at 5 s when the page never settles, naming the last two reads', async () => {
    let height = 400;
    const page = {
      evaluate: () => {
        height += 1;
        return Promise.resolve({ ...VIEWPORT, height });
      },
    };
    const clock = fakeClock();
    const toScreen = (box: Box) => pointOf(androidScreenMapOf(page, { pageArea: inTurn([AREA]) }, clock), box);

    await expect(toScreen({ x: 0, y: 0, width: 0, height: 0 })).rejects.toThrow(
      /the page did not settle within 5000 ms; last two reads: \{/,
    );
    expect(clock.now()).toBe(5_000);
  });

  /** A page and screen that count their reads; `viewport` is what the page reports now. */
  function counted() {
    const seen = { viewport: VIEWPORT, looks: 0 };
    const page = { evaluate: () => Promise.resolve(seen.viewport) };
    const screen = { pageArea: () => ((seen.looks += 1), Promise.resolve(AREA)) };
    return { seen, map: androidScreenMapOf(page, screen, fakeClock()) };
  }
  const BOX = { x: 16, y: 100, width: 200, height: 40 };

  it('reads the screen once for one action while what shows keeps its size, however many drags it takes (shyden-labs/playwright-devices#161)', async () => {
    // OnePlus, android-cdp-3b402284-2026-12-19-0351: each read is two screen dumps, ~4 s of the ~5.3 s of each drag.
    const { seen, map } = counted();

    await map.beforeInput();
    await pointOf(map, BOX);
    // A drag can pan what shows without moving the page area.
    seen.viewport = { ...VIEWPORT, offsetTop: 280 };
    const second = await pointOf(map, BOX);

    // Two agreeing reads: the layout is still.
    expect(seen.looks).toBe(2);
    expect(second.y).toBeCloseTo(780, 1);
  });

  it("reads the screen again when what shows changes size mid-action, as Chrome's toolbar hiding does", async () => {
    const { seen, map } = counted();

    await pointOf(map, BOX);
    seen.viewport = { ...VIEWPORT, height: 815.43 };
    const second = await pointOf(map, BOX);

    expect(seen.looks).toBe(4);
    expect(second.y).toBeCloseTo(3014 - 815.43 * 3.5 + 120 * 3.5, 1);
  });

  it('reads the screen again for the next action: right after typing the page can still report the old size', async () => {
    const { seen, map } = counted();

    await pointOf(map, BOX);
    await map.beforeInput();
    await pointOf(map, BOX);

    expect(seen.looks).toBe(4);
  });
});

describe('the viewport read Chrome runs in the page', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** Runs the read the way Chrome does: in the page, against its window. */
  const runInPage = { evaluate: (read: () => PageViewport) => Promise.resolve(read()) };
  const screen = { pageArea: () => Promise.resolve(AREA) };

  it('reads the visual viewport: its offsets, zoom and height, and the device pixel ratio', async () => {
    vi.stubGlobal('window', {
      devicePixelRatio: 2,
      innerHeight: 999,
      visualViewport: { offsetLeft: 10, offsetTop: 20, scale: 2, height: 400 },
    });
    const point = await pointOf(androidScreenMapOf(runInPage, screen, fakeClock()), { x: 50, y: 60, width: 0, height: 0 });
    expect(point).toEqual(
      androidPagePoint(
        { x: 50, y: 60, width: 0, height: 0 },
        { devicePixelRatio: 2, offsetLeft: 10, offsetTop: 20, scale: 2, height: 400 },
        AREA,
      ),
    );
  });

  it('falls back to no offset, no zoom and the window height when the page has no visual viewport', async () => {
    vi.stubGlobal('window', { devicePixelRatio: 3, innerHeight: 700, visualViewport: null });
    const point = await pointOf(androidScreenMapOf(runInPage, screen, fakeClock()), { x: 5, y: 6, width: 0, height: 0 });
    expect(point).toEqual(
      androidPagePoint(
        { x: 5, y: 6, width: 0, height: 0 },
        { devicePixelRatio: 3, offsetLeft: 0, offsetTop: 0, scale: 1, height: 700 },
        AREA,
      ),
    );
  });
});
