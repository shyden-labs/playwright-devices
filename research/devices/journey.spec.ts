/**
 * The unchanged journey (shyden-labs/playwright-devices#7): the same test on
 * every phone, tablet, simulator and emulator, every input real. One journey,
 * all its assertions, soft so one failure does not hide the rest.
 */
import { expect, test } from './journey-fixture.ts';

/** One real tap's budget on a long page (shyden-labs/playwright-devices#161). */
const TAP_BUDGET_MS = 5_000;

test('a page is read, tapped, typed into and scrolled by real input', async ({
  page,
  nativeChoose,
  nativeChooseFile,
  nativeChoosePhoto,
  fingerScroll,
}) => {
  await test.step('open the page', async () => {
    await page.goto('/journey.html');
    await expect(page.getByRole('heading', { name: 'Device journey' })).toBeVisible();
  });

  await test.step('tap', async () => {
    await page.getByRole('button', { name: 'Tap me' }).tap();
    await expect.soft(page.getByTestId('tap-result')).toHaveText('Tapped');
  });

  await test.step('type', async () => {
    await page.getByLabel('Name').tap();
    await page.keyboard.type('Ana');
    await expect.soft(page.getByTestId('typed-result')).toHaveText('Hello, Ana');
  });

  // shyden-labs/playwright-devices#67: the rest of Playwright's text, checkbox and key input, routed to the phone's own.
  await test.step('type into a field in one go', async () => {
    await page.getByLabel('Email').pressSequentially('ana@example.test');
    await expect.soft(page.getByTestId('email-result')).toHaveText('ana@example.test');
  });

  await test.step('tick and untick a box', async () => {
    await page.getByLabel('Agree').check();
    await expect.soft(page.getByTestId('agree-result')).toHaveText('Agreed');
    await expect.soft(page.getByLabel('Agree')).toBeChecked();
    await page.getByLabel('Agree').uncheck();
    await expect.soft(page.getByTestId('agree-result')).toHaveText('Not agreed');
  });

  await test.step('press Enter', async () => {
    await page.getByLabel('Search').tap();
    await page.keyboard.type('tea');
    await page.getByLabel('Search').press('Enter');
    await expect.soft(page.getByTestId('search-result')).toHaveText('Searched tea');
  });

  await test.step('choose a colour', async () => {
    await page.getByLabel('Colour').tap();
    await nativeChoose('Green');
    await expect.soft(page.getByTestId('colour-result')).toHaveText('Green');
  });

  await test.step('choose a file', async () => {
    await page.getByLabel('File').tap();
    await nativeChooseFile();
    await expect.soft(page.getByTestId('file-result')).toHaveText('device-journey.txt');
  });

  await test.step('choose a photo', async () => {
    await page.getByLabel('Photo').tap();
    await nativeChoosePhoto();
    await expect.soft(page.getByTestId('photo-result')).toHaveText(/^image\/.+/);
  });

  await test.step('finger scroll', async () => {
    await fingerScroll();
    await expect.soft(page.getByTestId('scroll-result')).toHaveText('Scrolled');
  });

  // Scrolling goes on while each drag moves the page, however long it is (shyden-labs/playwright-devices#163). The
  // page keeps where it was as each finger landed, so the report holds how far each drag moved it.
  await test.step('tap a button beyond page y 20,000', async () => {
    await page.goto('/journey.html?far');
    const button = page.getByRole('button', { name: 'Far down', exact: true });
    await expect(button).toBeVisible();
    const pageY = await button.evaluate((element) => Math.round(element.getBoundingClientRect().top + scrollY));
    expect(pageY).toBeGreaterThan(20_000);
    try {
      await button.tap();
    } finally {
      const touches = await page.getByTestId('far-touches').innerText();
      await test.info().attach('page y as each finger landed', { body: `button at ${pageY}: ${touches}`, contentType: 'text/plain' });
    }
    await expect.soft(page.getByTestId('far-result')).toHaveText('Tapped far down');
  });

  // One tap on a 15 by 15 px target far down a long page with a large accessibility tree, as on Hands-On's calendar,
  // where it took ~20 s on the iPhone (shyden-labs/playwright-devices#161). The budget: a few seconds, 5 s at most.
  await test.step('tap a small target far down a long page within 5 s', async () => {
    await page.goto('/journey.html?long');
    await expect(page.getByRole('heading', { name: 'A year of days' })).toBeVisible();
    const started = performance.now();
    await page.getByRole('button', { name: 'Day 300', exact: true }).tap();
    const took = Math.round(performance.now() - started);
    await expect.soft(page.getByTestId('day-result')).toHaveText('Day 300');
    expect.soft(took, `one tap took ${took} ms`).toBeLessThanOrEqual(TAP_BUDGET_MS);
  });
});
