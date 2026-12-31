/**
 * The screen marker, read from a screenshot (shyden-labs/playwright-devices#228).
 *
 * On the real iPhone Air, WebDriverAgent's accessibility tree put the marker 21 pt below where the screen drew it,
 * so every tap aimed from the tree landed low. The marker is painted magenta, so its box is read from the pixels
 * the screen actually shows, then turned from pixels into points by the screenshot's scale.
 */
import { PNG } from 'pngjs';
import type { Box } from './screen-map.ts';
import { MARKER_LABEL, type MarkerReader } from './screen-marker.ts';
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

/** A pixel counts as the marker's magenta within the probe's threshold: the Air drew it a shade off pure. */
function isMarkerColour(data: Uint8Array, i: number): boolean {
  return (data[i] ?? 0) > 230 && (data[i + 1] ?? 255) < 40 && (data[i + 2] ?? 0) > 230;
}

/** The marker's box in points: the bounding box of its magenta pixels, divided by the screenshot's scale. */
export function markerInShot(image: ScreenImage, pointsWide: number): Box {
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (let y = 0; y < image.height; y += 1) {
    for (let x = 0; x < image.width; x += 1) {
      if (isMarkerColour(image.data, (y * image.width + x) * 4)) {
        left = Math.min(left, x);
        top = Math.min(top, y);
        right = Math.max(right, x);
        bottom = Math.max(bottom, y);
      }
    }
  }
  if (left === Infinity) {
    throw new Error(
      `the marker did not show in the screenshot (${image.width} by ${image.height} pixels, ${pointsWide} points wide): something covers the top of the page`,
    );
  }
  const scale = image.width / pointsWide;
  return {
    x: left / scale,
    y: top / scale,
    width: (right - left + 1) / scale,
    height: (bottom - top + 1) / scale,
  };
}

/** Reads the marker from WebDriverAgent's screenshot; the window's width in points is read once and kept. */
export function shotMarkerReader(wda: ScreenShooter): MarkerReader {
  let size: ScreenSize | undefined;
  return {
    async rectOf(label: string): Promise<Box> {
      if (label !== MARKER_LABEL) {
        throw new Error(`only the screen marker can be read from a screenshot; asked for "${label}"`);
      }
      const image = PNG.sync.read(await wda.screenshot());
      size ??= await wda.windowSize();
      return markerInShot(image, size.width);
    },
  };
}
