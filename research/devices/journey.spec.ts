/**
 * The unchanged journey (shyden-labs/playwright-devices#7): the same test on
 * every phone, tablet, simulator and emulator, every input real. One journey,
 * all its assertions, soft so one failure does not hide the rest.
 */
import { farTapLimit } from './far-tap-limit.ts';
import { expect, test } from './journey-fixture.ts';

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

  // As a gallery is swiped: the mouse's own calls, made by one real finger on a phone (shyden-labs/playwright-devices#116).
  await test.step('swipe a card to the left with the mouse', async () => {
    await page.goto('/journey.html?swipe');
    const card = page.getByTestId('swipe-card');
    await expect(card).toBeVisible();
    const place = () =>
      card.evaluate((element) => {
        const { left, top, width, height } = element.getBoundingClientRect();
        return { left, top, width, height };
      });
    const before = await place();
    const y = before.top + before.height / 2;
    await page.mouse.move(before.left + before.width * 0.9, y);
    await page.mouse.down();
    await page.mouse.move(before.left + before.width * 0.3, y, { steps: 5 });
    await page.mouse.up();
    await expect.soft(page.getByTestId('swipe-result')).toHaveText('Swiped left');
    // 0.6 of its width, less what the browser keeps back before it calls a touch a drag.
    expect.soft(before.left - (await place()).left).toBeGreaterThan(before.width * 0.4);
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
  // where it took ~20 s on the iPhone (shyden-labs/playwright-devices#161). Its time is kept in the report, and on a
  // real phone it is held to the limit; elsewhere the report says why it is not (research/devices/far-tap-limit.ts).
  await test.step('tap a small target far down a long page', async () => {
    await page.goto('/journey.html?long');
    await expect(page.getByRole('heading', { name: 'A year of days' })).toBeVisible();
    const started = performance.now();
    await page.getByRole('button', { name: 'Day 300', exact: true }).tap();
    const took = Math.round(performance.now() - started);
    await expect.soft(page.getByTestId('day-result')).toHaveText('Day 300');
    await test.info().attach('one tap far down a long page', { body: `${took} ms`, contentType: 'text/plain' });
    const limit = farTapLimit(process.env);
    if ('limitMs' in limit) expect.soft(took, `one far tap took ${took} ms`).toBeLessThanOrEqual(limit.limitMs);
    else test.info().annotations.push({ type: 'far-tap limit not held', description: limit.reason });
  });

  // On the same page, a lost tap on a target this small is what Hands-On measured (shyden-labs/playwright-devices#162).
  await test.step('tap ten small targets in turn, each landing', async () => {
    for (const day of [281, 299, 283, 297, 285, 295, 287, 293, 289, 291]) {
      await page.getByRole('button', { name: `Day ${day}`, exact: true }).tap();
      await expect.soft(page.getByTestId('day-result')).toHaveText(`Day ${day}`);
    }
  });

  await test.step('a tap that lands on something else fails naming it', async () => {
    await expect.soft(page.getByRole('button', { name: 'Covered' }).tap()).rejects.toThrow(/landed on <div id="cover"> instead$/);
    await expect.soft(page.getByTestId('covered-result')).toBeEmpty();
  });

  await test.step('tap a link that leaves the page', async () => {
    await page.getByRole('link', { name: 'Leave the page' }).tap();
    await expect(page).toHaveURL(/\/journey\.html$/);
  });

  await test.step('open a second tab, act on both and close it', async () => {
    const opening = page.waitForEvent('popup');
    await page.getByRole('link', { name: 'Open a second tab' }).tap();
    const second = await opening;
    await expect(second).toHaveURL(/\?second$/);
    await second.getByRole('button', { name: 'Tap me' }).tap();
    await expect.soft(second.getByTestId('tap-result')).toHaveText('Tapped');
    await expect.soft(page.getByTestId('tap-result')).toBeEmpty();

    // Each way a phone's browser hides its tab button: a keyboard over it, then a scroll.
    await second.getByLabel('Name').pressSequentially('Ben');
    await expect.soft(second.getByTestId('typed-result')).toHaveText('Hello, Ben');
    await expect.soft(page.getByTestId('typed-result')).toBeEmpty();
    await page.bringToFront();
    await fingerScroll();
    await second.bringToFront();
    await page.bringToFront();
    await page.getByLabel('Name').pressSequentially('Ana');
    await expect.soft(page.getByTestId('typed-result')).toHaveText('Hello, Ana');
    await expect.soft(second.getByTestId('typed-result')).toHaveText('Hello, Ben');

    await second.close();
    await page.getByRole('button', { name: 'Tap me' }).tap();
    await expect.soft(page.getByTestId('tap-result')).toHaveText('Tapped');
  });

  // Last, as each of these stays with the page until the test ends (shyden-labs/playwright-devices#156).
  await test.step('answer requests, run a script first, fix the clock and hear page errors', async () => {
    const errors: string[] = [];
    page.on('pageerror', ({ name, message }) => errors.push(`${name}: ${message}`));
    await page.route('**/stopped', (route) => route.abort());
    await page.route('**/answered', (route) => route.fulfill({ body: 'from the test', contentType: 'text/plain' }));
    await page.addInitScript((value) => {
      sessionStorage.setItem('first', `${value} while ${document.readyState}`);
    }, 'set');
    await page.clock.setFixedTime('2026-12-09T08:00:00Z');
    await page.goto('/journey.html');

    const fetched = (url: string) =>
      page.evaluate(
        (asked) =>
          fetch(asked).then(
            (response) => response.text(),
            () => 'refused',
          ),
        url,
      );
    expect.soft(await fetched('/stopped')).toBe('refused');
    expect.soft(await fetched('/answered')).toBe('from the test');
    expect.soft(await page.evaluate(() => sessionStorage.getItem('first'))).toBe('set while loading');
    expect.soft(await page.evaluate(() => new Date().toISOString())).toBe('2026-12-09T08:00:00.000Z');
    await page.evaluate(() => {
      const script = document.createElement('script');
      script.textContent = "throw new TypeError('heard')";
      document.body.append(script);
    });
    await expect.soft.poll(() => errors).toEqual(['TypeError: heard']);
  });

  // The very last: the run closes this tab itself, and fails if the phone's browser keeps it (shyden-labs/playwright-devices#158).
  await test.step('leave a second tab open for the run to close', async () => {
    const opening = page.waitForEvent('popup');
    await page.getByRole('link', { name: 'Open a second tab' }).tap();
    await expect(await opening).toHaveURL(/\?second$/);
  });
});
