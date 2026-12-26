/**
 * Page coordinates to screen points on iOS (shyden-labs/playwright-devices#7).
 *
 * Safari's toolbar and zoom sit between the page and the screen, so the page
 * draws a square marker and WebDriverAgent reads where it landed: that
 * gives the page's origin on the screen and its scale.
 */

/** The marker's side, in CSS pixels. */
export const MARKER_CSS_SIZE = 100;

/** A rectangle: Playwright's `boundingBox()` or WebDriverAgent's element rect. */
export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Where the marker was drawn on the page, in CSS pixels from the viewport's top left. */
export interface MarkerPlace {
  cssLeft: number;
  cssTop: number;
}

/**
 * WebDriverAgent reports whole points and rounds a fractional rectangle
 * outward, adding up to a point at each edge: with the keyboard up the iPhone
 * Air read the marker as 100 by 102 (2026-11-20). The iPhone Duo simulator pads
 * it by up to 3: 100 by 103 at every height tried, far from Safari's bar too
 * (shyden-labs/playwright-devices#103, measured 2026-11-30).
 */
const ROUNDING_POINTS = 3;

export function screenMap(place: MarkerPlace, onScreen: Box) {
  if (Math.abs(onScreen.width - onScreen.height) > ROUNDING_POINTS) {
    throw new Error(
      `the marker read back ${onScreen.width} by ${onScreen.height} points at (${onScreen.x}, ${onScreen.y}), not square: the page is zoomed or the marker is clipped`,
    );
  }
  const scale = Math.min(onScreen.width, onScreen.height) / MARKER_CSS_SIZE;
  const originX = onScreen.x - place.cssLeft * scale;
  const originY = onScreen.y - place.cssTop * scale;
  return {
    /** The screen point at the centre of a page box. */
    centreOf(box: Box) {
      return { x: originX + (box.x + box.width / 2) * scale, y: originY + (box.y + box.height / 2) * scale };
    },
  };
}

/**
 * What a screen map is read for: `drag` takes a kept map whose offset may be stale, as long as it still moves the
 * page the same distance; with none given it is where the page sits now, for a tap (shyden-labs/playwright-devices#161).
 */
export type ScreenMapUse = 'drag';
