// Probe (shyden-labs/playwright-devices#103): on the iPhone Duo simulator the journey's Photo tap read the
// screen marker back 100 by 103 points at (16, 502), its bottom (605) reaching Safari's lowered address
// capsule (its Address field at y 610), in two rounds. Draws the marker at stepped heights up to the
// bottom of what shows, as the journey does (absolute, on the page), and keeps where WebDriverAgent lists
// each one, so whether the bar's region changes the marker's frame is measured, not assumed. Run by the
// iOS simulator job only: WebDriverAgent reads the marker.
import { test } from '../journey-fixture.ts';
import { MARKER_LABEL } from '../../../src/devices/screen-marker.ts';

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

async function wdaRectOf(label: string): Promise<Rect | string> {
  // The fixture's WebDriverAgent session, reused: opening another would end it.
  const wdaUrl = process.env.WDA_URL ?? 'http://127.0.0.1:8100';
  const call = async (method: string, path: string, body?: object): Promise<unknown> => {
    const response = await fetch(new URL(path, wdaUrl), {
      method,
      headers: { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(30_000),
    });
    return ((await response.json()) as { value: unknown }).value;
  };
  const { sessionId } = (await (await fetch(new URL('/status', wdaUrl))).json()) as { sessionId: string };
  const found = (await call('POST', `/session/${sessionId}/elements`, { using: 'accessibility id', value: label })) as {
    ELEMENT: string;
  }[];
  const [first] = found;
  if (first === undefined) return `WebDriverAgent lists no "${label}"`;
  return (await call('GET', `/session/${sessionId}/element/${first.ELEMENT}/rect`)) as Rect;
}

test('where WebDriverAgent lists the marker at each height down to the bottom of what shows', async ({ page }, testInfo) => {
  await page.goto('/journey.html');
  // Not scrolled: the capsule sits at the bottom of what shows whatever the scroll, as the failure's screen showed.
  const view = await page.evaluate(() => {
    const visual = window.visualViewport;
    return {
      scrollY: window.scrollY,
      pageTop: visual?.pageTop ?? 0,
      offsetTop: visual?.offsetTop ?? 0,
      height: visual?.height ?? window.innerHeight,
      scale: visual?.scale ?? 1,
    };
  });
  testInfo.annotations.push({ type: 'view', description: JSON.stringify(view) });
  const reads: unknown[] = [];
  // Marker tops, in points above the bottom of what shows: well clear of the bar, then into it.
  for (const above of [300, 200, 150, 130, 120, 110, 100, 90, 70, 50]) {
    const top = view.height - above;
    const drawn = await page.evaluate(
      ({ label, top: at }) => {
        const marker = document.createElement('div');
        marker.setAttribute('role', 'img');
        marker.setAttribute('aria-label', label);
        Object.assign(marker.style, {
          position: 'absolute',
          left: `${16 + window.scrollX}px`,
          top: `${at + (window.visualViewport?.pageTop ?? window.scrollY)}px`,
          width: '100px',
          height: '100px',
          zIndex: '2147483647',
          pointerEvents: 'none',
          background: 'rgb(255, 0, 255)',
        });
        document.body.append(marker);
        const { x, y, width, height } = marker.getBoundingClientRect();
        return { x, y, width, height };
      },
      { label: MARKER_LABEL, top },
    );
    const listed = await wdaRectOf(MARKER_LABEL).catch(String);
    reads.push({ above, drawn, listed });
    await page.evaluate((label) => {
      for (const marker of document.querySelectorAll(`[aria-label="${label}"]`)) marker.remove();
    }, MARKER_LABEL);
  }
  testInfo.annotations.push({ type: 'marker reads', description: JSON.stringify(reads) });
});
