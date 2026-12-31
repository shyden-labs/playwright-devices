import { PNG } from 'pngjs';
import { describe, expect, it } from 'vitest';
import { markerInShot, shotMarkerReader } from '../../src/devices/marker-in-shot.ts';
import { MARKER_LABEL } from '../../src/devices/screen-marker.ts';

/** A screen of `width` by `height` pixels in grey, with a magenta block at the given pixel box. */
function screen(width: number, height: number, block?: { x: number; y: number; width: number; height: number }) {
  const image = new PNG({ width, height });
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      const inside = block !== undefined && x >= block.x && x < block.x + block.width && y >= block.y && y < block.y + block.height;
      image.data[i] = inside ? 255 : 128;
      image.data[i + 1] = inside ? 0 : 128;
      image.data[i + 2] = inside ? 255 : 128;
      image.data[i + 3] = 255;
    }
  }
  return image;
}

describe('markerInShot', () => {
  it('finds the magenta marker and gives its box in points, as the real Air showed it at origin 68 (shyden-labs/playwright-devices#228)', () => {
    // Three pixels a point, as on the Air; the screen is kept small enough for a unit test's second.
    const image = screen(60, 240, { x: 3, y: 204, width: 30, height: 30 });
    expect(markerInShot(image, 20)).toEqual({ x: 1, y: 68, width: 10, height: 10 });
  });

  it('takes the colour as the Air drew it, a shade off pure magenta', () => {
    const image = screen(200, 200, { x: 0, y: 50, width: 100, height: 100 });
    for (let i = 0; i < image.data.length; i += 4) {
      if (image.data[i + 1] === 0) {
        image.data[i] = 236;
        image.data[i + 1] = 30;
        image.data[i + 2] = 241;
      }
    }
    expect(markerInShot(image, 200)).toEqual({ x: 0, y: 50, width: 100, height: 100 });
  });

  // A screenshot whose bytes end partway through its last pixel: the missing colour is never read as magenta.
  it('never counts a pixel with no bytes at all as the marker', () => {
    const image = { width: 2, height: 1, data: Uint8Array.from([128, 128, 128, 255]) };
    expect(() => markerInShot(image, 2)).toThrow('the marker did not show in the screenshot (2 by 1 pixels, 2 points wide)');
  });

  it('never counts a pixel cut short after its red byte as the marker', () => {
    const image = { width: 2, height: 1, data: Uint8Array.from([128, 128, 128, 255, 255]) };
    expect(() => markerInShot(image, 2)).toThrow('the marker did not show in the screenshot (2 by 1 pixels, 2 points wide)');
  });

  it('never counts a pixel cut short after its green byte as the marker', () => {
    const image = { width: 2, height: 1, data: Uint8Array.from([128, 128, 128, 255, 255, 0]) };
    expect(() => markerInShot(image, 2)).toThrow('the marker did not show in the screenshot (2 by 1 pixels, 2 points wide)');
  });

  it('fails naming the screenshot when no marker shows in it', () => {
    expect(() => markerInShot(screen(100, 100), 100)).toThrow(
      'the marker did not show in the screenshot (100 by 100 pixels, 100 points wide): something covers the top of the page',
    );
  });
});

describe('shotMarkerReader', () => {
  it("reads the marker from WebDriverAgent's screenshot, not from its accessibility tree, which put it 21 pt low (shyden-labs/playwright-devices#228)", async () => {
    const calls: string[] = [];
    const reader = shotMarkerReader({
      screenshot: () => {
        calls.push('screenshot');
        return Promise.resolve(PNG.sync.write(screen(60, 240, { x: 3, y: 204, width: 30, height: 30 })));
      },
      windowSize: () => {
        calls.push('windowSize');
        return Promise.resolve({ width: 20, height: 80 });
      },
    });
    await expect(reader.rectOf(MARKER_LABEL)).resolves.toEqual({ x: 1, y: 68, width: 10, height: 10 });
    await reader.rectOf(MARKER_LABEL);
    expect(calls).toEqual(['screenshot', 'windowSize', 'screenshot']);
  });

  it('refuses to read any element but the marker: only the marker is painted magenta', async () => {
    const reader = shotMarkerReader({
      screenshot: () => Promise.reject(new Error('not asked')),
      windowSize: () => Promise.reject(new Error('not asked')),
    });
    await expect(reader.rectOf('Day 300')).rejects.toThrow('only the screen marker can be read from a screenshot; asked for "Day 300"');
  });
});
