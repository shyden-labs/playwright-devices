import type { FileChooser, Page } from '@playwright/test';
import { describe, expect, it, vi } from 'vitest';
import { desktopPage, desktopSession, focusedSelect, landingAt } from '../../src/devices/desktop-session.ts';

/** What a stand-in locator's centre lands on: the locator's own button unless a test says otherwise. */
type Landing = { hit: boolean; on: string };
const ON_TARGET: Landing = { hit: true, on: '<button>' };

/** A Playwright locator stand-in; records the calls it answers. */
function fakeLocator(name: string, calls: string[], landing: Landing | Landing[] = ON_TARGET): unknown {
  // A list is answered in turn, its last landing kept for every later read.
  const landings = Array.isArray(landing) ? [...landing] : [landing];
  return {
    name,
    toString: () => `locator(${name})`,
    scrollIntoViewIfNeeded: () => {
      calls.push(`scroll ${name}`);
      return Promise.resolve();
    },
    evaluate: (inPage: unknown) => {
      calls.push(inPage === landingAt ? `landing ${name}` : `evaluate ${name}`);
      return Promise.resolve(landings.length > 1 ? landings.shift() : landings[0]);
    },
    click: () => {
      calls.push(`click ${name}`);
      return Promise.resolve();
    },
    tap: () => {
      calls.push(`playwright tap ${name}`);
      return Promise.resolve();
    },
    textContent: () => Promise.resolve(`text of ${name}`),
    getByText: (text: string) => fakeLocator(`${name} >> text=${text}`, calls, landing),
    first: () => fakeLocator(`${name}.first`, calls, landing),
  };
}

interface FakeSelect {
  labels: string[];
}

/** A desktop page stand-in: its file chooser listener, keyboard, mouse and focused select are recorded or set. */
function fakePage(
  calls: string[],
  select: FakeSelect | null = null,
  chooserOnWait: FileChooser | null = null,
  landing: Landing | Landing[] = ON_TARGET,
) {
  const listeners: ((chooser: FileChooser) => void)[] = [];
  const page = {
    title: () => Promise.resolve('Journey'),
    content: () => Promise.resolve('<html><body>Journey</body></html>'),
    getByRole: (role: string) => fakeLocator(`role=${role}`, calls, landing),
    getByLabel: (label: string) => fakeLocator(`label=${label}`, calls),
    locator: (selector: string) => fakeLocator(selector, calls),
    on: (event: string, listener: (chooser: FileChooser) => void) => {
      calls.push(`on ${event}`);
      listeners.push(listener);
      return page;
    },
    off: (event: string) => {
      calls.push(`off ${event}`);
      return page;
    },
    waitForEvent: (event: string, options: { timeout: number }) => {
      calls.push(`wait for ${event} up to ${String(options.timeout)} ms`);
      if (chooserOnWait === null) return Promise.reject(new Error('Timeout 60000ms exceeded'));
      // As Playwright does, the chooser a wait resolves with is also handed to every 'filechooser' listener.
      for (const listener of listeners) listener(chooserOnWait);
      return Promise.resolve(chooserOnWait);
    },
    evaluate: () => Promise.resolve(select),
    keyboard: {
      press: (key: string) => {
        calls.push(`key ${key}`);
        return Promise.resolve();
      },
      type: (text: string) => {
        calls.push(`type ${text}`);
        return Promise.resolve();
      },
    },
    mouse: {
      move: (x: number, y: number) => {
        calls.push(`mouse move ${String(x)},${String(y)}`);
        return Promise.resolve();
      },
      wheel: (dx: number, dy: number) => {
        calls.push(`mouse wheel ${String(dx)},${String(dy)}`);
        return Promise.resolve();
      },
    },
    viewportSize: () => ({ width: 1280, height: 800 }),
    screenshot: () => Promise.resolve(Buffer.from('desktop screen')),
  };
  return {
    page: page as unknown as Page,
    chooserOpens: (chooser: FileChooser) => {
      for (const listener of listeners) listener(chooser);
    },
  };
}

function fakeChooser(name: string, calls: string[]): FileChooser {
  return {
    setFiles: (files: string) => {
      calls.push(`${name} set ${files}`);
      return Promise.resolve();
    },
  } as unknown as FileChooser;
}

const files = { document: '/files/device-journey.txt', photo: '/files/device-journey.png' };

describe('desktopPage', () => {
  it("makes a locator's tap a real click: a desktop browser has no touch, and a click is its real equivalent (shyden-labs/playwright-devices#68)", async () => {
    const calls: string[] = [];
    const page = desktopPage(fakePage(calls).page);

    await page.getByRole('button').tap();
    await page.getByLabel('Colour').first().tap();
    await page.locator('#list').getByText('Green').tap();

    expect(calls).toEqual(
      ['role=button', 'label=Colour.first', '#list >> text=Green'].flatMap((name) => [
        `scroll ${name}`,
        `landing ${name}`,
        `click ${name}`,
      ]),
    );
  });

  it('answers a popup whose taps are clicks too (shyden-labs/playwright-devices#158)', async () => {
    const calls: string[] = [];
    let opened: (popup: Page) => void = () => undefined;
    const raw = {
      on: (event: string, listener: (popup: Page) => void) => {
        if (event === 'popup') opened = listener;
      },
    } as unknown as Page;
    const opening = desktopPage(raw).waitForEvent('popup');
    opened(fakePage(calls).page);

    await (await opening).getByRole('button').tap();

    expect(calls).toEqual(['scroll role=button', 'landing role=button', 'click role=button']);
  });

  it('fails a tap whose target is covered at once, naming the cover, and clicks nothing (shyden-labs/playwright-devices#218)', async () => {
    // Round 51869796245: Playwright's click waits while another element takes the pointer, so the journey's covered tap
    // ran to the 30-second timeout on every desktop browser; on a phone the same tap fails at once, naming the cover.
    const calls: string[] = [];
    const page = desktopPage(fakePage(calls, null, null, { hit: false, on: '<div id="cover">' }).page);

    await expect(page.getByRole('button').tap()).rejects.toThrow(
      new Error('the tap on locator(role=button) landed on <div id="cover"> instead'),
    );
    expect(calls).toEqual(['scroll role=button', 'landing role=button']);
  });

  /** A clock stand-in: `sleep` moves `now` on at once and records each wait. */
  function fakeClock() {
    const slept: number[] = [];
    let now = 0;
    return { slept, clock: { now: () => now, sleep: (ms: number) => ((now += ms), slept.push(ms), Promise.resolve()) } };
  }
  const NOTHING: Landing = { hit: false, on: 'nothing at (50, 20) of a 1280 by 800 window, the page hidden' };

  it('waits for the page when nothing is at the point yet, then clicks (shyden-labs/playwright-devices#235)', async () => {
    // Round 52306603457: right after a second tab closed, Firefox's elementFromPoint found nothing at the button's
    // centre, though the button was there; nothing is not a cover, so the tap waits for the page to answer.
    const calls: string[] = [];
    const { slept, clock } = fakeClock();
    const page = desktopPage(fakePage(calls, null, null, [NOTHING, NOTHING, ON_TARGET]).page, clock);

    await page.getByRole('button').tap();

    expect(calls).toEqual(['scroll role=button', 'landing role=button', 'landing role=button', 'landing role=button', 'click role=button']);
    expect(slept).toEqual([50, 50]);
  });

  it('fails a tap that still finds nothing at its point after 2 s, naming what it read, and clicks nothing', async () => {
    const calls: string[] = [];
    const { slept, clock } = fakeClock();
    const page = desktopPage(fakePage(calls, null, null, NOTHING).page, clock);

    await expect(page.getByRole('button').tap()).rejects.toThrow(
      new Error(`the tap on locator(role=button) landed on ${NOTHING.on} for 2000 ms`),
    );
    expect(slept).toHaveLength(40);
    expect(calls).not.toContain('click role=button');
  });

  it('never waits on a cover: it fails at its first read', async () => {
    const calls: string[] = [];
    const { slept, clock } = fakeClock();
    const page = desktopPage(fakePage(calls, null, null, [NOTHING, { hit: false, on: '<div id="cover">' }]).page, clock);

    await expect(page.getByRole('button').tap()).rejects.toThrow(
      new Error('the tap on locator(role=button) landed on <div id="cover"> instead'),
    );
    expect(slept).toEqual([50]);
  });

  it('passes everything else through to the page and locator unchanged', async () => {
    const calls: string[] = [];
    const page = desktopPage(fakePage(calls).page);

    expect(await page.title()).toBe('Journey');
    expect(await page.getByRole('heading').textContent()).toBe('text of role=heading');
    await page.getByRole('button').click();
    expect(calls).toEqual(['click role=button']);
  });
});

describe('landingAt', () => {
  const WINDOW = { width: 1280, height: 800 };

  /** An element stand-in whose box is `box`; it contains itself and whatever `inside` lists. */
  function box(rect: { left: number; top: number; width: number; height: number }, inside: unknown[] = []): Element {
    const element: Record<string, unknown> = {
      tagName: 'BUTTON',
      getAttribute: () => null,
      getBoundingClientRect: () => rect,
    };
    element.contains = (other: unknown) => other === element || inside.includes(other);
    return element as unknown as Element;
  }
  const small = () => box({ left: 10, top: 0, width: 80, height: 40 });

  /** A point finder that answers `found` and keeps each point it was asked. */
  function finder(found: Element | null) {
    const asked: string[] = [];
    return { asked, at: (x: number, y: number) => (asked.push(`${String(x)},${String(y)}`), found) };
  }

  function element(tag: string, attributes: Record<string, string> = {}, extra: object = {}): Element {
    return { tagName: tag.toUpperCase(), getAttribute: (name: string) => attributes[name] ?? null, ...extra } as unknown as Element;
  }

  it("asks for the element at the target's centre, and calls the target itself a hit", () => {
    const target = small();
    const point = finder(target);
    expect(landingAt(target, point.at, WINDOW)).toEqual({ hit: true, on: '<button>' });
    expect(point.asked).toEqual(['50,20']);
  });

  it('calls something inside the target a hit', () => {
    const icon = element('svg');
    expect(landingAt(box({ left: 0, top: 0, width: 10, height: 10 }, [icon]), finder(icon).at, WINDOW).hit).toBe(true);
  });

  it("calls the target's own label a hit, as the browser hands that click to its control", () => {
    const target = small();
    expect(landingAt(target, finder(element('label', {}, { control: target })).at, WINDOW).hit).toBe(true);
  });

  it("calls another element's label a miss", () => {
    expect(landingAt(small(), finder(element('label', {}, { control: small() })).at, WINDOW).hit).toBe(false);
  });

  it('names what covers the target by its tag, id and aria-label', () => {
    const cover = element('div', { id: 'cover', 'aria-label': 'Offer' });
    expect(landingAt(small(), finder(cover).at, WINDOW)).toEqual({ hit: false, on: '<div id="cover" aria-label="Offer">' });
  });

  it('says nothing is there when the point holds no element, naming the point, the window and whether the page shows', () => {
    expect(landingAt(small(), finder(null).at, WINDOW, () => 'hidden')).toEqual({
      hit: false,
      on: 'nothing at (50, 20) of a 1280 by 800 window, the page hidden',
    });
  });

  it('asks at the centre of what shows of a target larger than the window, where a click lands', () => {
    const large = box({ left: -200, top: -100, width: 2000, height: 3000 });
    const point = finder(large);
    expect(landingAt(large, point.at, WINDOW).hit).toBe(true);
    expect(point.asked).toEqual(['640,400']);
  });

  it("uses the page's own elementFromPoint and window size when run in the page with neither given", () => {
    const target = small();
    const asked: string[] = [];
    vi.stubGlobal('window', { innerWidth: 60, innerHeight: 30 });
    vi.stubGlobal('document', {
      elementFromPoint: (x: number, y: number) => (asked.push(`${String(x)},${String(y)}`), null),
      visibilityState: 'visible',
    });
    try {
      expect(landingAt(target).on).toBe('nothing at (35, 15) of a 60 by 30 window, the page visible');
    } finally {
      vi.unstubAllGlobals();
    }
    // What shows of the 10-90 by 0-40 box in a 60 by 30 window: 10-60 by 0-30.
    expect(asked).toEqual(['35,15']);
  });
});

describe('desktopSession', () => {
  it('sets the shipped document in the file chooser the previous click opened', async () => {
    const calls: string[] = [];
    const fake = fakePage(calls);
    const session = desktopSession({ page: fake.page, files });

    fake.chooserOpens(fakeChooser('chooser', calls));
    await session.nativeChooseFile();

    expect(calls).toEqual(['on filechooser', 'chooser set /files/device-journey.txt']);
  });

  it('sets the shipped photo in the file chooser the previous click opened', async () => {
    const calls: string[] = [];
    const fake = fakePage(calls);
    const session = desktopSession({ page: fake.page, files });

    fake.chooserOpens(fakeChooser('chooser', calls));
    await session.nativeChoosePhoto();

    expect(calls).toEqual(['on filechooser', 'chooser set /files/device-journey.png']);
  });

  it('uses each file chooser once, waiting up to 60 s for the next when none has opened yet', async () => {
    const calls: string[] = [];
    const fake = fakePage(calls, null, fakeChooser('late chooser', calls));
    const session = desktopSession({ page: fake.page, files });

    fake.chooserOpens(fakeChooser('first chooser', calls));
    await session.nativeChooseFile();
    await session.nativeChoosePhoto();

    expect(calls).toEqual([
      'on filechooser',
      'first chooser set /files/device-journey.txt',
      'wait for filechooser up to 60000 ms',
      'late chooser set /files/device-journey.png',
    ]);
  });

  it('never hands a waited-for chooser on again: the next step gets the chooser its own click opened', async () => {
    // CI run 45993980442 (Chromium, Chrome, Edge): the photo was set on the file field's chooser, the one the
    // document step had waited for, so the photo field's change never ran.
    const calls: string[] = [];
    const fake = fakePage(calls, null, fakeChooser('file chooser', calls));
    const session = desktopSession({ page: fake.page, files });

    await session.nativeChooseFile();
    fake.chooserOpens(fakeChooser('photo chooser', calls));
    await session.nativeChoosePhoto();

    expect(calls).toEqual([
      'on filechooser',
      'wait for filechooser up to 60000 ms',
      'file chooser set /files/device-journey.txt',
      'photo chooser set /files/device-journey.png',
    ]);
  });

  it('fails by name when no file chooser opened, setting nothing', async () => {
    const calls: string[] = [];
    const session = desktopSession({ page: fakePage(calls).page, files });

    await expect(session.nativeChooseFile()).rejects.toThrow(
      'no file chooser opened within 60000 ms: click the file field before nativeChooseFile',
    );
  });

  it("types the option's label into the focused select, then Enter (shyden-labs/playwright-devices#224)", async () => {
    // Round 51874333360: typing the label then Enter picked the option in Chromium, Firefox and WebKit on macOS; the arrow
    // keys used before changed nothing in WebKit on macOS.
    const calls: string[] = [];
    const session = desktopSession({ page: fakePage(calls, { labels: ['Red', 'Green', 'Blue'] }).page, files });

    await session.nativeChoose('Green');

    expect(calls).toEqual(['on filechooser', 'type Green', 'key Enter']);
  });

  it('fails by name when no select has focus, pressing nothing', async () => {
    const calls: string[] = [];
    const session = desktopSession({ page: fakePage(calls).page, files });

    await expect(session.nativeChoose('Green')).rejects.toThrow('no select has focus: click the select before nativeChoose("Green")');
    expect(calls).toEqual(['on filechooser']);
  });

  it('fails by name when the focused select has no such option, pressing nothing', async () => {
    const calls: string[] = [];
    const session = desktopSession({ page: fakePage(calls, { labels: ['Red', 'Blue'] }).page, files });

    await expect(session.nativeChoose('Green')).rejects.toThrow('the focused select has no option "Green"; it offers: Red, Blue');
    expect(calls).toEqual(['on filechooser']);
  });

  it('scrolls with the mouse wheel over the middle of the page, the desktop equivalent of a finger scroll', async () => {
    const calls: string[] = [];
    const session = desktopSession({ page: fakePage(calls).page, files });

    await session.fingerScroll();

    expect(calls).toEqual(['on filechooser', 'mouse move 640,400', 'mouse wheel 0,240']);
  });

  it('scrolls over the middle of a 1280 by 800 page where the page has no fixed viewport', async () => {
    const calls: string[] = [];
    const fake = fakePage(calls);
    (fake.page as unknown as { viewportSize: () => null }).viewportSize = () => null;

    await desktopSession({ page: fake.page, files }).fingerScroll();

    expect(calls).toEqual(['on filechooser', 'mouse move 640,400', 'mouse wheel 0,240']);
  });

  it("keeps the browser's screenshot as the failure evidence, and stops listening for choosers on close", async () => {
    const calls: string[] = [];
    const session = desktopSession({ page: fakePage(calls).page, files });

    expect(await session.screenshot()).toEqual(Buffer.from('desktop screen'));
    await session.close();

    expect(calls).toEqual(['on filechooser', 'off filechooser']);
  });

  it("describes its screen with the page's own HTML and has no further evidence: a desktop browser has no device log (shyden-labs/playwright-devices#38)", async () => {
    const session = desktopSession({ page: fakePage([]).page, files });

    expect(await session.screenSource()).toBe('<html><body>Journey</body></html>');
    expect(await session.moreEvidence()).toEqual([]);
  });

  it('hands the page it was given', () => {
    const { page } = fakePage([]);
    expect(desktopSession({ page, files }).page).toBe(page);
  });
});

describe('focusedSelect', () => {
  it("reads the focused select's option labels, in the page", () => {
    const select = { options: [{ label: 'Red' }, { label: 'Green' }], selectedIndex: 1 };
    expect(focusedSelect({ activeElement: select, isSelect: (element) => element === select })).toEqual({
      labels: ['Red', 'Green'],
    });
  });

  it("reads the page's own focused element, a select being an HTMLSelectElement, when run in the page with no view given", () => {
    class HTMLSelectElement {
      options = [{ label: 'Red' }];
      selectedIndex = 0;
    }
    vi.stubGlobal('HTMLSelectElement', HTMLSelectElement);
    vi.stubGlobal('document', { activeElement: new HTMLSelectElement() });

    expect(focusedSelect()).toEqual({ labels: ['Red'] });
    vi.unstubAllGlobals();
  });

  it('answers null when what has focus is not a select', () => {
    expect(focusedSelect({ activeElement: {}, isSelect: () => false })).toBeNull();
  });
});
