/**
 * Chrome's own views, read from `dumpsys activity top` (shyden-labs/playwright-devices#161).
 *
 * `uiautomator dump` gives the same boxes but waits for the screen to go idle: 2.1 s a read against 0.07 s on the
 * OnePlus CPH2653 (2026-12-19). This listing is indented by parent, gives each view's box relative to its parent's,
 * and keeps listing hidden views, which a dump leaves out.
 */
import type { ScreenRect } from './wda-client.ts';

/** One view's row: its indentation, whether it is visible, its box relative to its parent, and the rest with its id. */
const VIEW = /^( *)\S+\{\S+ ([VIG])\S* \S+ (-?\d+),(-?\d+)-(-?\d+),(-?\d+)(.*)\}/;

const FOCUSED = /\bmHasWindowFocus=true\b/;

const HIERARCHY = 'View Hierarchy:';

/** A view around the rows that follow it: where it starts on the screen, and whether it and all around it show. */
interface Parent {
  indent: number;
  x: number;
  y: number;
  shown: boolean;
}

/** Chrome's part of the listing, when its window is the one in front; undefined when it is not. */
function chromeInFront(listing: string): string | undefined {
  return listing
    .split(/^ {2}ACTIVITY /m)
    .find((activity) => activity.startsWith('com.android.chrome/') && FOCUSED.test(activity.split(HIERARCHY, 1)[0] as string));
}

/**
 * Where each of `ids` shows on the screen, by view id (`compositor_view_holder`). A view that is hidden, or inside a
 * hidden one, is left out, as is everything while Chrome is not the window in front.
 */
export function chromeViews(listing: string, ids: readonly string[]): Map<string, ScreenRect> {
  const found = new Map<string, ScreenRect>();
  const chrome = chromeInFront(listing);
  if (chrome === undefined) return found;
  const parents: Parent[] = [];
  for (const row of chrome.slice(chrome.indexOf(HIERARCHY)).split('\n')) {
    const view = VIEW.exec(row);
    if (view === null) continue;
    const [, indentation, visibility, ...rest] = view as unknown as [string, string, string, ...string[]];
    const [left, top, right, bottom] = rest.slice(0, 4).map(Number) as [number, number, number, number];
    const indent = indentation.length;
    while ((parents.at(-1)?.indent ?? -1) >= indent) parents.pop();
    const parent = parents.at(-1) ?? { x: 0, y: 0, shown: true };
    const here = { indent, x: parent.x + left, y: parent.y + top, shown: parent.shown && visibility === 'V' };
    parents.push(here);
    const id = / app:id\/(\S+)/.exec(rest[4] as string)?.[1];
    if (here.shown && id !== undefined && ids.includes(id)) {
      found.set(id, { x: here.x, y: here.y, width: right - left, height: bottom - top });
    }
  }
  return found;
}
