import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import type { ScreenPoint, WdaClock } from '../../src/devices/wda-client.ts';
import { MARKER_LABEL, screenMapOf, type MarkerPage } from '../../src/devices/screen-marker.ts';
import { MARKER_CSS_SIZE, type Box } from '../../src/devices/screen-map.ts';

/** The screen point at a box's centre, from one read of the screen. */
const pointOf = (read: () => Promise<(box: Box) => ScreenPoint>, box: Box) => read().then((map) => map(box));

/** Where the page is scrolled, and where the marker's own client rect says it sits. */
interface FakeView {
  scrollX: number;
  scrollY: number;
  markerClient: { x: number; y: number };
  /** What shows: Safari's toolbar and the keyboard change it. */
  innerHeight?: number;
  /** The page's width, which turning the phone changes. */
  innerWidth?: number;
  /** The zoom. */
  scale?: number;
}

const UNSCROLLED: FakeView = { scrollX: 0, scrollY: 0, markerClient: { x: 0, y: 0 } };

/** A tiny fake DOM holding what is drawn, recording each draw and removal in `log`. */
function fakeDocument(log: string[], view: FakeView) {
  const body = {
    children: [] as Record<string, unknown>[],
    append(el: Record<string, unknown>) {
      this.children.push(el);
      log.push(`drawn ${String(el.ariaLabel)} ${JSON.stringify(el.style)} role=${String(el.role)}`);
    },
  };
  return {
    body,
    createElement: () => {
      const el: Record<string, unknown> = {
        style: {},
        getBoundingClientRect: () => ({ ...view.markerClient, width: MARKER_CSS_SIZE, height: MARKER_CSS_SIZE }),
      };
      el.setAttribute = (name: string, value: string) => {
        el[name === 'aria-label' ? 'ariaLabel' : name] = value;
      };
      el.remove = () => {
        body.children.splice(body.children.indexOf(el), 1);
        log.push(`removed ${String(el.ariaLabel)}`);
      };
      return el;
    },
    querySelectorAll: () => body.children,
  };
}

/** The page's globals as the view stands now, around a document. */
function pageGlobals(document: ReturnType<typeof fakeDocument>, view: FakeView) {
  const innerHeight = view.innerHeight ?? 800;
  const innerWidth = view.innerWidth ?? 400;
  return {
    document,
    window: { scrollX: view.scrollX, scrollY: view.scrollY, innerWidth, innerHeight },
    visualViewport: { offsetLeft: 0, offsetTop: 0, width: innerWidth, height: innerHeight, scale: view.scale ?? 1 },
  };
}

/** A page stand-in: runs each evaluated function against a tiny fake DOM and records what it did. */
function fakePage(log: string[], view: FakeView = UNSCROLLED): MarkerPage {
  const document = fakeDocument(log, view);
  return {
    isClosed: () => false,
    evaluate: <R, A>(fn: (arg: A) => R, arg: A) => {
      // First built from its source against a scratch copy of the page, as Playwright sends it: a function that
      // calls a helper of its module fails here as it did in Safari (shyden-labs/playwright-devices#161).
      (runInNewContext(`(${fn.toString()})`, pageGlobals(fakeDocument([], view), view)) as (arg: A) => R)(arg);
      // Then run here, against the page itself, so what it did is recorded.
      const g = globalThis as Record<string, unknown>;
      const before = { document: g.document, window: g.window, visualViewport: g.visualViewport };
      Object.assign(g, pageGlobals(document, view));
      try {
        return Promise.resolve(fn(arg));
      } finally {
        Object.assign(g, before);
      }
    },
  };
}

const box: Box = { x: 16, y: 92, width: 96, height: 48 };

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

describe('screenMapOf', () => {
  it('draws the marker at the scroll position, reads it back through WebDriverAgent, removes it, and maps the box centre', async () => {
    const log: string[] = [];
    const reader = {
      rectOf: (label: string) => {
        log.push(`read ${label}`);
        return Promise.resolve({ x: 0, y: 68, width: 100, height: 100 });
      },
    };

    const point = await pointOf(screenMapOf(fakePage(log), reader), box);

    expect(point).toEqual({ x: 64, y: 184 });
    expect(log).toEqual([
      `drawn ${MARKER_LABEL} ${JSON.stringify({
        position: 'absolute',
        left: '0px',
        top: '0px',
        width: `${MARKER_CSS_SIZE}px`,
        height: `${MARKER_CSS_SIZE}px`,
        zIndex: '2147483647',
        pointerEvents: 'none',
        background: 'rgb(255, 0, 255)',
      })} role=img`,
      // Read once: the page held still across the read, so the read is where it rests.
      `read ${MARKER_LABEL}`,
      `removed ${MARKER_LABEL}`,
    ]);
  });

  it('taps where the page is after typing scrolled it: a fixed marker sat 49 px off on the iPhone Air', async () => {
    // Measured 2026-11-26 (research/devices/evidence/probe-type-then-file-*): with the keyboard up Safari
    // scrolled the page by 49 px and drew a fixed marker at screen y 19, so the tap landed on the line
    // above the file input. The marker drawn at the scroll position read back at screen y 68.
    const log: string[] = [];
    const reader = { rectOf: () => Promise.resolve({ x: 0, y: 68, width: 100, height: 100 }) };
    const view = { scrollX: 0, scrollY: 49, markerClient: { x: 0, y: 0 } };
    const fileInput: Box = { x: 69.59375, y: 301.59375, width: 266, height: 20 };

    expect(await pointOf(screenMapOf(fakePage(log, view), reader), fileInput)).toEqual({ x: 202.59375, y: 379.59375 });
    expect(log[0]).toContain('"position":"absolute","left":"0px","top":"49px"');
  });

  it('maps by the client rect the marker reports, not by where it was asked to sit', async () => {
    const reader = { rectOf: () => Promise.resolve({ x: 0, y: 68, width: 100, height: 100 }) };
    const view = { scrollX: 30, scrollY: 200, markerClient: { x: -4, y: 12 } };

    expect(await pointOf(screenMapOf(fakePage([], view), reader), box)).toEqual({ x: 68, y: 172 });
  });

  it('reads the marker once while what shows is unchanged, as each read searches the whole page (shyden-labs/playwright-devices#161)', async () => {
    const log: string[] = [];
    const reader = { rectOf: () => Promise.resolve({ x: 0, y: 68, width: 100, height: 100 }) };
    const readScreenMap = screenMapOf(fakePage(log), reader);

    expect(await pointOf(readScreenMap, box)).toEqual({ x: 64, y: 184 });
    expect(await pointOf(readScreenMap, box)).toEqual({ x: 64, y: 184 });
    expect(log.filter((entry) => entry.startsWith('drawn'))).toHaveLength(1);
  });

  it('measures again once what shows changes, so a Safari toolbar that moved after a scroll is followed', async () => {
    const log: string[] = [];
    const view: FakeView = { ...UNSCROLLED };
    const rects = [
      { x: 0, y: 68, width: 100, height: 100 },
      { x: 0, y: 20, width: 100, height: 100 },
    ];
    const reader = { rectOf: () => Promise.resolve(rects.shift() as Box) };
    const readScreenMap = screenMapOf(fakePage(log, view), reader);

    expect(await pointOf(readScreenMap, box)).toEqual({ x: 64, y: 184 });
    view.innerHeight = 848;
    expect(await pointOf(readScreenMap, box)).toEqual({ x: 64, y: 136 });
  });

  it('keeps the map for a drag after the toolbar moved: that shifts where a drag starts, not how far it moves the page (shyden-labs/playwright-devices#161)', async () => {
    const log: string[] = [];
    const view: FakeView = { ...UNSCROLLED };
    const reader = { rectOf: () => Promise.resolve({ x: 0, y: 68, width: 100, height: 100 }) };
    const readScreenMap = screenMapOf(fakePage(log, view), reader);

    await readScreenMap();
    view.innerHeight = 848;
    expect((await readScreenMap('drag'))(box)).toEqual({ x: 64, y: 184 });
    expect(log.filter((entry) => entry.startsWith('drawn'))).toHaveLength(1);
  });

  it('measures again to aim after a drag, as Safari can move the page on the screen while what shows reads the same (shyden-labs/playwright-devices#228)', async () => {
    // Round 51908660317's iPhone Duo: the map kept from before the drags put the page 21 px lower than it sat by then,
    // with the page's own view unchanged, and the tap on Day 300 landed on Day 319, one row lower.
    const log: string[] = [];
    const rects = [
      { x: 0, y: 68, width: 100, height: 100 },
      { x: 0, y: 47, width: 100, height: 100 },
    ];
    const reader = { rectOf: () => Promise.resolve(rects.shift() as Box) };
    const readScreenMap = screenMapOf(fakePage(log), reader);

    expect(await pointOf(readScreenMap, box)).toEqual({ x: 64, y: 184 });
    expect((await readScreenMap('drag'))(box)).toEqual({ x: 64, y: 184 });
    expect(await pointOf(readScreenMap, box)).toEqual({ x: 64, y: 163 });
    expect(log.filter((entry) => entry.startsWith('drawn'))).toHaveLength(2);
  });

  it('measures again to aim after a drag that read the map itself (shyden-labs/playwright-devices#228)', async () => {
    const log: string[] = [];
    const rects = [
      { x: 0, y: 68, width: 100, height: 100 },
      { x: 0, y: 47, width: 100, height: 100 },
    ];
    const reader = { rectOf: () => Promise.resolve(rects.shift() as Box) };
    const readScreenMap = screenMapOf(fakePage(log), reader);

    expect((await readScreenMap('drag'))(box)).toEqual({ x: 64, y: 184 });
    expect(await pointOf(readScreenMap, box)).toEqual({ x: 64, y: 163 });
  });

  it('measures again for a drag once the zoom changed, as a drag then moves the page another distance', async () => {
    const log: string[] = [];
    const view: FakeView = { ...UNSCROLLED };
    const reader = { rectOf: () => Promise.resolve({ x: 0, y: 68, width: 100, height: 100 }) };
    const readScreenMap = screenMapOf(fakePage(log, view), reader);

    await readScreenMap();
    view.scale = 2;
    await readScreenMap('drag');
    expect(log.filter((entry) => entry.startsWith('drawn'))).toHaveLength(2);
  });

  it('measures again for a drag once the page turned, as its width changed', async () => {
    const log: string[] = [];
    const view: FakeView = { ...UNSCROLLED };
    const reader = { rectOf: () => Promise.resolve({ x: 0, y: 68, width: 100, height: 100 }) };
    const readScreenMap = screenMapOf(fakePage(log, view), reader);

    await readScreenMap();
    view.innerWidth = 800;
    await readScreenMap('drag');
    expect(log.filter((entry) => entry.startsWith('drawn'))).toHaveLength(2);
  });

  it('measures for a drag when nothing is kept yet', async () => {
    const log: string[] = [];
    const reader = { rectOf: () => Promise.resolve({ x: 0, y: 68, width: 100, height: 100 }) };

    expect((await screenMapOf(fakePage(log), reader)('drag'))(box)).toEqual({ x: 64, y: 184 });
    expect(log.filter((entry) => entry.startsWith('drawn'))).toHaveLength(1);
  });

  it('waits for the page to stop moving: a read taken while the keyboard moved it is not used', async () => {
    // Measured on the iPhone Air, 2026-11-20: right after typing, the marker read back 100 by 102.
    const rects = [
      { x: 0, y: 320, width: 100, height: 102 },
      { x: 0, y: 300, width: 100, height: 102 },
      { x: 0, y: 68, width: 100, height: 100 },
      { x: 0, y: 68, width: 100, height: 100 },
    ];
    const reader = { rectOf: () => Promise.resolve(rects.shift() as Box) };

    expect(await pointOf(screenMapOf(fakePage([]), reader, fakeClock()), box)).toEqual({ x: 64, y: 184 });
  });

  it('reads until two reads agree when the page scrolled during the read, as a page still coasting after a drag does (shyden-labs/playwright-devices#161)', async () => {
    const view: FakeView = { ...UNSCROLLED };
    const rects = [
      { x: 0, y: 90, width: 100, height: 100 },
      { x: 0, y: 68, width: 100, height: 100 },
      { x: 0, y: 68, width: 100, height: 100 },
    ];
    let reads = 0;
    const reader = {
      rectOf: () => {
        reads += 1;
        if (reads === 1) view.scrollY = 22;
        return Promise.resolve(rects.shift() as Box);
      },
    };

    expect(await pointOf(screenMapOf(fakePage([], view), reader, fakeClock()), box)).toEqual({ x: 64, y: 184 });
    expect(reads).toBe(3);
  });

  it('reads until two reads agree when what shows changed during the read, as the keyboard and the toolbar change it', async () => {
    const view: FakeView = { ...UNSCROLLED };
    const rects = [
      { x: 0, y: 20, width: 100, height: 100 },
      { x: 0, y: 68, width: 100, height: 100 },
      { x: 0, y: 68, width: 100, height: 100 },
    ];
    let reads = 0;
    const reader = {
      rectOf: () => {
        reads += 1;
        if (reads === 1) view.innerHeight = 848;
        return Promise.resolve(rects.shift() as Box);
      },
    };

    expect(await pointOf(screenMapOf(fakePage([], view), reader, fakeClock()), box)).toEqual({ x: 64, y: 184 });
    expect(reads).toBe(3);
  });

  it('fails at 5 s when the marker never reads the same twice, naming the last two reads, and removes it', async () => {
    const log: string[] = [];
    const view: FakeView = { ...UNSCROLLED };
    let y = 0;
    // The page keeps scrolling, so no single read can be trusted.
    const reader = { rectOf: () => Promise.resolve({ x: 0, y: (view.scrollY = y += 1), width: 100, height: 100 }) };
    const clock = fakeClock();

    await expect(pointOf(screenMapOf(fakePage(log, view), reader, clock), box)).rejects.toThrow(
      /^the marker did not settle within 5000 ms; last two reads: \{"x":0,"y":\d+,"width":100,"height":100\} then \{/,
    );
    expect(clock.now()).toBe(5_000);
    expect(log.at(-1)).toBe(`removed ${MARKER_LABEL}`);
  });

  it("leaves the marker to a page that closed mid-read, with no 'Target closed' from removing it (shyden-labs/playwright-devices#161)", async () => {
    // Hands-On on the iPhone: a test timed out mid-tap, Playwright closed the page, and removing the marker failed
    // with 'Target closed' on top of the timeout.
    const log: string[] = [];
    const open = fakePage(log);
    let closed = false;
    const page: MarkerPage = {
      evaluate: (fn, arg) =>
        closed ? Promise.reject(new Error('Target page, context or browser has been closed')) : open.evaluate(fn, arg),
      isClosed: () => closed,
    };
    const reader = { rectOf: () => ((closed = true), Promise.resolve({ x: 0, y: 68, width: 100, height: 100 })) };

    expect(await pointOf(screenMapOf(page, reader), box)).toEqual({ x: 64, y: 184 });
    expect(log.filter((entry) => entry.startsWith('removed'))).toEqual([]);
  });

  it.each([
    [1, 'draws the marker'],
    [2, 'reads what shows'],
    [3, 'removes the marker'],
  ])("says the page closed, with no 'Target closed', when it closes as call %i %s (shyden-labs/playwright-devices#161)", async (fatal) => {
    // Real iPhone Air, 2026-12-19: one of eight tests timed out mid-tap added 'Target page, context or browser has
    // been closed' from the read in flight, before the page itself said it was closed.
    const open = fakePage([]);
    let calls = 0;
    const page: MarkerPage = {
      evaluate: (fn, arg) =>
        ++calls === fatal
          ? Promise.reject(new Error('page.evaluate: Target page, context or browser has been closed'))
          : open.evaluate(fn, arg),
      isClosed: () => false,
    };
    const reader = { rectOf: () => Promise.resolve({ x: 0, y: 68, width: 100, height: 100 }) };

    await expect(pointOf(screenMapOf(page, reader), box)).rejects.toThrow(/^the page closed while a tap was being aimed$/);
  });

  it('still passes on a failure to remove the marker while the page is open', async () => {
    const log: string[] = [];
    const open = fakePage(log);
    const page: MarkerPage = {
      evaluate: (fn, arg) => (log.length > 0 ? Promise.reject(new Error('removal failed')) : open.evaluate(fn, arg)),
      isClosed: () => false,
    };
    const reader = { rectOf: () => Promise.resolve({ x: 0, y: 68, width: 100, height: 100 }) };

    await expect(pointOf(screenMapOf(page, reader), box)).rejects.toThrow('removal failed');
  });

  it('removes the marker even when WebDriverAgent cannot find it, and passes the failure on', async () => {
    const log: string[] = [];
    const reader = { rectOf: () => Promise.reject(new Error('no element showed')) };

    await expect(pointOf(screenMapOf(fakePage(log), reader), box)).rejects.toThrow('no element showed');
    expect(log.at(-1)).toBe(`removed ${MARKER_LABEL}`);
  });
});
