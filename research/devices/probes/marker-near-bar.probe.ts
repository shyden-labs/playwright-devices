// Probe (shyden-labs/playwright-devices#103): on the iPhone Duo simulator the journey's Photo tap read the
// screen marker back 100 by 103 points at (16, 502), its bottom (605) reaching Safari's lowered address
// capsule (its Address field at y 610), in two rounds. The bar alone is ruled out (every marker 100 x 100
// down to y 630, comment 7263637660), so this replays the journey's real input up to its Photo tap (typing,
// Enter, the colour and file pickers), then draws the marker as the tap does (box.y + scrollY, absolute)
// at the Photo field and either side, and keeps where WebDriverAgent lists each. Run by the iOS simulator
// job only: WebDriverAgent reads the marker.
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

test('where WebDriverAgent lists the marker after the journey has typed, chosen and scrolled', async ({
  page,
  nativeChoose,
  nativeChooseFile,
}, testInfo) => {
  // The journey's state at its Photo tap, reached by the same real input (journey.spec.ts, steps up to the file).
  await page.goto('/journey.html');
  await page.getByRole('button', { name: 'Tap me' }).tap();
  await page.getByLabel('Name').tap();
  await page.keyboard.type('Ana');
  await page.getByLabel('Email').pressSequentially('ana@example.test');
  await page.getByLabel('Agree').check();
  await page.getByLabel('Agree').uncheck();
  await page.getByLabel('Search').tap();
  await page.keyboard.type('tea');
  await page.getByLabel('Search').press('Enter');
  await page.getByLabel('Colour').tap();
  await nativeChoose('Green');
  await page.getByLabel('File').tap();
  await nativeChooseFile();

  const view = await page.evaluate(() => {
    const visual = window.visualViewport;
    return {
      scrollY: window.scrollY,
      pageTop: visual?.pageTop ?? 0,
      offsetTop: visual?.offsetTop ?? 0,
      height: visual?.height ?? window.innerHeight,
      innerHeight: window.innerHeight,
      scale: visual?.scale ?? 1,
    };
  });
  const photo = await page.getByLabel('Photo').evaluate((el) => {
    const { x, y, width, height } = el.getBoundingClientRect();
    return { x, y, width, height };
  });
  // Playwright's box too: the journey's tap draws the marker at box.y + scrollY (src/devices/screen-marker.ts).
  const box = await page.getByLabel('Photo').boundingBox();
  testInfo.annotations.push({ type: 'view', description: JSON.stringify({ view, photo, box }) });

  const reads: unknown[] = [];
  // Marker tops in layout-viewport points: at the Photo field, then stepped either side of it.
  for (const top of [photo.y, photo.y - 200, photo.y - 100, photo.y - 50, photo.y + 50, photo.y + 100]) {
    const drawn = await page.evaluate(
      ({ label, top: at }) => {
        const marker = document.createElement('div');
        marker.setAttribute('role', 'img');
        marker.setAttribute('aria-label', label);
        Object.assign(marker.style, {
          position: 'absolute',
          left: `${16 + window.scrollX}px`,
          top: `${at + window.scrollY}px`,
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
    reads.push({ top, drawn, listed });
    await page.evaluate((label) => {
      for (const marker of document.querySelectorAll(`[aria-label="${label}"]`)) marker.remove();
    }, MARKER_LABEL);
  }
  testInfo.annotations.push({ type: 'marker reads', description: JSON.stringify(reads) });
});
