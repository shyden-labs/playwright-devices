// Probe (shyden-labs/playwright-devices#170 AC1): with Safari's one-time "Try Adaptive Dark Mode" banner showing on
// the real iPhone, what WebDriverAgent lists for the banner, and what a real tap into the journey's Name field does:
// which element has focus in the page, and whether the on-screen keyboard is listed. It never touches the banner,
// which must stay to be reproduced. Measurement only: no retry. Run through run-journey.zsh with PROBE= (iphone).
import { fileURLToPath } from 'node:url';
import { connectPhone } from '../../../src/devices/phone-connect.ts';
import { REAL_EFFECTS } from '../../../src/devices/phone-effects.ts';
import { DEFAULT_PHONE_FILES } from '../../../src/devices/phones.ts';
import { startJourneyServer } from '../serve.ts';

const WDA = process.env.WDA_URL ?? 'http://127.0.0.1:8100';
const source = async (): Promise<string> => {
  const answer = (await (await fetch(`${WDA}/source?format=xml`)).json()) as { value: string };
  return answer.value;
};
/** Each element line naming one of `needles`, with its type, label and rect. */
const listed = (xml: string, needles: string[]): string[] =>
  xml
    .split('\n')
    .filter((line) => needles.some((needle) => line.includes(needle)))
    .map((line) => line.trim().replace(/\s+(enabled|visible|accessible|index)="[^"]*"/g, ''))
    .slice(0, 12);

const server = await startJourneyServer(fileURLToPath(new URL('../journey.html', import.meta.url)));
const connection = await connectPhone('iphone', process.env, server.baseURL, DEFAULT_PHONE_FILES, REAL_EFFECTS);
try {
  const { page } = connection.session;
  const loaded = Date.now();
  await page.goto('/journey.html');
  console.log(`goto took ${Date.now() - loaded} ms`);
  // When the banner first shows after the page loads: WebDriverAgent asked every 250 ms, 10 s at most.
  const appeared = async (since: number): Promise<number | undefined> => {
    if ((await source()).includes('DismissAutoDarkModeBannerButton')) return Date.now() - since;
    if (Date.now() - since > 10_000) return undefined;
    await new Promise((done) => setTimeout(done, 250));
    return appeared(since);
  };
  const shownAfter = await appeared(Date.now());
  console.log(`banner shown ${shownAfter === undefined ? 'not within 10 s' : `${shownAfter} ms after the page loaded`}`);
  const before = await source();
  console.log(`banner listed before the tap:\n  ${listed(before, ['Adaptive Dark', 'Not Now']).join('\n  ') || '(none)'}`);
  const t0 = Date.now();
  await page.getByRole('textbox', { name: 'Name' }).tap();
  console.log(`tap returned after ${Date.now() - t0} ms`);
  await new Promise((done) => setTimeout(done, 3000));
  const focus = await page.evaluate(() => {
    const active = document.activeElement;
    return active === null ? 'none' : `${active.tagName.toLowerCase()}#${active.id} (label: ${active.getAttribute('aria-label') ?? ''})`;
  });
  console.log(`page focus 3 s after the tap: ${focus}`);
  const after = await source();
  console.log(`keyboard listed 3 s after the tap: ${after.includes('XCUIElementTypeKeyboard') ? 'yes' : 'no'}`);
  console.log(`banner listed after the tap:\n  ${listed(after, ['Adaptive Dark', 'Not Now']).join('\n  ') || '(none)'}`);
} finally {
  await connection.disconnect();
  await server.close();
}
