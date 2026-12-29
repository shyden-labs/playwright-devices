/**
 * The screen marker, read from a screenshot (shyden-labs/playwright-devices#228). Stub: not built yet.
 */
import type { Box } from './screen-map.ts';
import type { MarkerReader } from './screen-marker.ts';
import type { ScreenSize } from './wda-client.ts';

/** A decoded screenshot: RGBA bytes, row by row. */
export interface ScreenImage {
  width: number;
  height: number;
  data: Uint8Array;
}

/** What reading the marker from the screen needs of WebDriverAgent. */
export interface ScreenShooter {
  screenshot(): Promise<Buffer>;
  windowSize(): Promise<ScreenSize>;
}

export function markerInShot(image: ScreenImage, pointsWide: number): Box {
  throw new Error(`not built yet: ${image.width} by ${image.height}, ${pointsWide} points wide`);
}

export function shotMarkerReader(wda: ScreenShooter): MarkerReader {
  return { rectOf: () => Promise.reject(new Error(`not built yet: ${typeof wda}`)) };
}
