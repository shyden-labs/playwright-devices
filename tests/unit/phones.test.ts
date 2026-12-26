import { existsSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Fixture = (args: Record<string, unknown>, use: (value: unknown) => Promise<void>, testInfo: object) => Promise<void>;

const step = vi.fn((_name: string, body: () => Promise<void>) => body());
vi.mock('@playwright/test', () => ({
  test: { extend: (definitions: Record<string, unknown>) => ({ definitions }), step },
  expect: 'playwright expect',
}));
const connectPhone = vi.fn();
vi.mock('../../src/devices/phone-connect.ts', () => ({ connectPhone }));
vi.mock('../../src/devices/phone-effects.ts', () => ({ REAL_EFFECTS: 'real effects' }));

const phones = await import('../../src/devices/phones.ts');
const { definitions } = phones.test as unknown as { definitions: Record<string, unknown> };
/** A fixture's function, whether registered bare or as `[fn, options]`. */
const fixture = (name: string): Fixture => {
  const definition = definitions[name];
  return (Array.isArray(definition) ? definition[0] : definition) as Fixture;
};

/** A connected phone whose every step and teardown is recorded. */
function connected(calls: string[]) {
  const session = {
    // The page the journey records each touch it saw on, as `window.touchesSeen`.
    page: { evaluate: () => Promise.resolve(['touch at 12,34', 'touch at 56,78']) as Promise<unknown> },
    nativeChoose: (option: string) => {
      calls.push(`choose ${option}`);
      return Promise.resolve();
    },
    nativeChooseFile: () => Promise.resolve(),
    nativeChoosePhoto: () => Promise.resolve(),
    fingerScroll: () => Promise.resolve(),
    screenshot: () => Promise.resolve(Buffer.from('phone screen')),
    screenSource: () => Promise.resolve('<hierarchy/>'),
    moreEvidence: () => Promise.resolve([{ name: 'touches sent', body: '0 ms tap at 1,2' }]),
    close: () => {
      calls.push('session close');
      return Promise.resolve();
    },
  };
  return {
    session,
    disconnect: () => {
      calls.push('disconnect');
      return Promise.resolve();
    },
  };
}

function testInfo(status: string, expectedStatus = 'passed', project = 'iphone') {
  return { project: { name: project }, status, expectedStatus, attach: vi.fn(() => Promise.resolve()) };
}

beforeEach(() => {
  connectPhone.mockReset();
});

describe('the phones entry point', () => {
  it('exports the fixture, expect, the projects, the group, the LAN address and the default files', () => {
    expect(Object.keys(phones).sort()).toEqual(
      ['DEFAULT_PHONE_FILES', 'PHONE_PROJECTS', 'expect', 'lanBaseURL', 'phoneGroup', 'phoneProjects', 'test'].sort(),
    );
    expect(phones.expect).toBe('playwright expect');
  });

  it('ships the default picker files', () => {
    expect(existsSync(phones.DEFAULT_PHONE_FILES.document)).toBe(true);
    expect(existsSync(phones.DEFAULT_PHONE_FILES.photo)).toBe(true);
  });

  it('offers the picker files as an option defaulting to the shipped ones', () => {
    expect(definitions.phoneFiles).toEqual([phones.DEFAULT_PHONE_FILES, { option: true }]);
  });
});

describe("a test's context (shyden-labs/playwright-devices#132)", () => {
  const own = { addCookies: vi.fn<() => void>(), newPage: vi.fn<() => void>(), clock: { install: 'clock' }, _options: { locale: 'en' } };
  const contextOn = async (project: string): Promise<typeof own> => {
    let handed: unknown;
    await fixture('context')({ context: own }, (value) => Promise.resolve(void (handed = value)), testInfo('passed', 'passed', project));
    return handed as typeof own;
  };

  it("is Playwright's own on a desktop project", async () => {
    expect(await contextOn('chromium')).toBe(own);
  });

  it.each(['iphone', 'android-cdp', 'android-playwright'])(
    'refuses each method by name on %s, reaching no desktop browser',
    async (project) => {
      const context = await contextOn(project);
      expect(() => {
        context.addCookies();
      }).toThrow('not routed to the phone yet: context.addCookies');
      expect(() => {
        context.newPage();
      }).toThrow('not routed to the phone yet: context.newPage');
      expect(own.addCookies).not.toHaveBeenCalled();
      expect(own.newPage).not.toHaveBeenCalled();
    },
  );

  it('refuses the objects a context carries by name too, such as its clock', async () => {
    const context = await contextOn('iphone');
    expect(() => context.clock).toThrow('not routed to the phone yet: context.clock');
  });

  it("can still be handed over with await, and leaves what is not a context's own to read as missing", async () => {
    const context = (await Promise.resolve(await contextOn('iphone'))) as unknown as Record<string, unknown>;
    expect(context.then).toBeUndefined();
    expect(context.nothing).toBeUndefined();
    expect(context._options).toEqual({ locale: 'en' });
  });
});

describe("a test's browser (shyden-labs/playwright-devices#207)", () => {
  const opened = { newPage: vi.fn<() => void>(), close: vi.fn<() => string>(() => 'closed'), on: vi.fn<() => string>(() => 'listening') };
  const own = { newContext: vi.fn(() => Promise.resolve(opened)), newPage: vi.fn<() => void>(), _connection: { headers: [] } };
  const browserOn = async (project: string): Promise<typeof own> => {
    let handed: unknown;
    const worker = { project: { name: project } };
    await fixture('browser')({ browser: own }, (value) => Promise.resolve(void (handed = value)), worker);
    return handed as typeof own;
  };

  it('is registered for the whole worker, as Playwright registers its own', () => {
    expect((definitions.browser as unknown[])[1]).toEqual({ scope: 'worker' });
  });

  it("is Playwright's own on a desktop project", async () => {
    expect(await browserOn('chromium')).toBe(own);
  });

  it.each(['iphone', 'android-cdp', 'android-playwright'])('refuses by name on %s, reaching no desktop browser', async (project) => {
    const browser = await browserOn(project);
    expect(() => {
      browser.newPage();
    }).toThrow('not routed to the phone yet: browser.newPage');
    expect(own.newPage).not.toHaveBeenCalled();
    const context = await browser.newContext();
    expect(() => {
      context.newPage();
    }).toThrow('not routed to the phone yet: context.newPage');
    expect(opened.newPage).not.toHaveBeenCalled();
  });

  it("leaves Playwright what it needs to make and close a test's context, with its options", async () => {
    const browser = await browserOn('iphone');
    expect(browser._connection).toBe(own._connection);
    const context = await (browser.newContext as (options: object) => Promise<typeof opened>)({ locale: 'id-ID' });
    expect(own.newContext).toHaveBeenLastCalledWith({ locale: 'id-ID' });
    expect(context.on()).toBe('listening');
    expect(context.close()).toBe('closed');
  });
});

describe('the phone connection fixture', () => {
  it('connects the project’s phone with the base URL and files, names each native step, then closes and disconnects', async () => {
    const calls: string[] = [];
    connectPhone.mockResolvedValue(connected(calls));
    const files = { document: '/d.txt', photo: '/p.png' };

    await fixture('phoneConnection')(
      { baseURL: 'http://192.168.1.3:4173', phoneFiles: files },
      async (session) => {
        await (session as { nativeChoose: (o: string) => Promise<void> }).nativeChoose('Green');
      },
      testInfo('passed'),
    );

    expect(connectPhone).toHaveBeenCalledWith('iphone', process.env, 'http://192.168.1.3:4173', files, 'real effects');
    expect(step).toHaveBeenCalledWith('native: choose "Green"', expect.any(Function));
    expect(calls).toEqual(['choose Green', 'session close', 'disconnect']);
  });

  it('refuses a run with no base URL, before connecting', async () => {
    await expect(
      fixture('phoneConnection')({ baseURL: undefined, phoneFiles: {} }, () => Promise.resolve(), testInfo('passed')),
    ).rejects.toThrow('set use.baseURL to lanBaseURL(<port>): the phone opens pages there');
    expect(connectPhone).not.toHaveBeenCalled();
  });

  it("attaches the phone's own screen when the test failed, and still tears down", async () => {
    const calls: string[] = [];
    connectPhone.mockResolvedValue(connected(calls));
    const info = testInfo('failed');

    await fixture('phoneConnection')({ baseURL: 'http://192.168.1.3:4173', phoneFiles: {} }, () => Promise.resolve(), info);

    expect(info.attach).toHaveBeenCalledWith('device screen at failure', { body: Buffer.from('phone screen'), contentType: 'image/png' });
    expect(calls).toEqual(['session close', 'disconnect']);
  });

  it("attaches, on failure, the phone's description of its screen, the touches the page saw and the route's further evidence (shyden-labs/playwright-devices#38)", async () => {
    const calls: string[] = [];
    connectPhone.mockResolvedValue(connected(calls));
    const info = testInfo('failed');

    await fixture('phoneConnection')({ baseURL: 'http://192.168.1.3:4173', phoneFiles: {} }, () => Promise.resolve(), info);

    expect(info.attach).toHaveBeenCalledWith('device screen source at failure', { body: '<hierarchy/>', contentType: 'text/xml' });
    expect(info.attach).toHaveBeenCalledWith('touches the page saw', { body: 'touch at 12,34\ntouch at 56,78', contentType: 'text/plain' });
    expect(info.attach).toHaveBeenCalledWith('touches sent', { body: '0 ms tap at 1,2', contentType: 'text/plain' });
    expect(calls).toEqual(['session close', 'disconnect']);
  });

  it('says why when the page could not be read for the touches it saw, and attaches the rest', async () => {
    const calls: string[] = [];
    const phone = connected(calls);
    phone.session.page.evaluate = () => Promise.reject(new Error('Target closed'));
    connectPhone.mockResolvedValue(phone);
    const info = testInfo('failed');

    await fixture('phoneConnection')({ baseURL: 'http://192.168.1.3:4173', phoneFiles: {} }, () => Promise.resolve(), info);

    expect(info.attach).toHaveBeenCalledWith('touches the page saw', {
      body: 'the page could not be read: Error: Target closed',
      contentType: 'text/plain',
    });
    expect(info.attach).toHaveBeenCalledWith('touches sent', { body: '0 ms tap at 1,2', contentType: 'text/plain' });
  });

  it('attaches no evidence when the test passed', async () => {
    connectPhone.mockResolvedValue(connected([]));
    const info = testInfo('passed');

    await fixture('phoneConnection')({ baseURL: 'http://192.168.1.3:4173', phoneFiles: {} }, () => Promise.resolve(), info);

    expect(info.attach).not.toHaveBeenCalled();
  });

  it('disconnects even when closing the session fails', async () => {
    const calls: string[] = [];
    const phone = connected(calls);
    phone.session.close = () => Promise.reject(new Error('picker stuck'));
    connectPhone.mockResolvedValue(phone);

    await expect(
      fixture('phoneConnection')({ baseURL: 'http://192.168.1.3:4173', phoneFiles: {} }, () => Promise.resolve(), testInfo('passed')),
    ).rejects.toThrow('picker stuck');
    expect(calls).toEqual(['disconnect']);
  });

  it('connects nothing on a desktop project, which needs no base URL, and hands no phone (shyden-labs/playwright-devices#68)', async () => {
    const handed: unknown[] = [];

    await fixture('phoneConnection')(
      { baseURL: undefined, phoneFiles: {} },
      (value) => {
        handed.push(value);
        return Promise.resolve();
      },
      testInfo('failed', 'passed', 'chromium'),
    );

    expect(handed).toEqual([undefined]);
    expect(connectPhone).not.toHaveBeenCalled();
  });
});

/** Runs fixture `name` with `args` and answers what it handed the test. */
async function handedBy(name: string, args: Record<string, unknown>, project = 'iphone'): Promise<unknown> {
  let handed: unknown;
  await fixture(name)(
    args,
    (value) => {
      handed = value;
      return Promise.resolve();
    },
    testInfo('passed', 'passed', project),
  );
  return handed;
}

describe('the page fixture (shyden-labs/playwright-devices#68, shyden-labs/playwright-devices#157)', () => {
  it("is the device page, and never asks for Playwright's own page or context, which would launch a desktop browser", async () => {
    expect(await handedBy('page', { devicePage: 'the device page' })).toBe('the device page');
    expect(fixture('page').toString()).not.toMatch(/[{,]\s*(page|context)\s*[,}]/);
  });
});

describe('the device page option (shyden-labs/playwright-devices#157)', () => {
  it('is an option, so phoneProjects() can hand phone projects their own', () => {
    expect((definitions.devicePage as [unknown, unknown])[1]).toEqual({ option: true });
  });

  it("is a new page of Playwright's own context on a desktop project, a tap there being a real click", async () => {
    const calls: string[] = [];
    // Its centre holds the button itself, so the tap clicks (shyden-labs/playwright-devices#218).
    const button = {
      scrollIntoViewIfNeeded: () => Promise.resolve(),
      evaluate: () => Promise.resolve({ hit: true, on: '<button>' }),
      click: () => Promise.resolve(void calls.push('click')),
    };
    const context = { newPage: () => Promise.resolve({ getByRole: () => button }) };
    const page = (await handedBy('devicePage', { context }, 'chromium')) as {
      getByRole: (role: string) => { tap: () => Promise<void> };
    };

    await page.getByRole('button').tap();

    expect(calls).toEqual(['click']);
  });
});

describe('the session fixture (shyden-labs/playwright-devices#68)', () => {
  it("is the phone's session on a phone project", async () => {
    const phone = { page: 'phone page' };
    expect(await handedBy('session', { phoneConnection: phone, page: 'phone page', phoneFiles: {} })).toBe(phone);
  });

  it("is a desktop session on Playwright's page on a desktop project, its file steps using the picker files", async () => {
    const page = { on: () => page, off: () => page };
    const session = (await handedBy(
      'session',
      { phoneConnection: undefined, page, phoneFiles: { document: '/d.txt', photo: '/p.png' } },
      'chromium',
    )) as {
      page: unknown;
      close: () => Promise<void>;
    };

    expect(session.page).toBe(page);
    await expect(session.close()).resolves.toBeUndefined();
  });
});

describe('the fixtures handed to a test', () => {
  it("are the session's steps", async () => {
    const session = { nativeChoose: 'c', nativeChooseFile: 'f', nativeChoosePhoto: 'ph', fingerScroll: 's' };
    const handed: Record<string, unknown> = {};
    for (const [name, key] of [
      ['nativeChoose', 'nativeChoose'],
      ['nativeChooseFile', 'nativeChooseFile'],
      ['nativeChoosePhoto', 'nativeChoosePhoto'],
      ['fingerScroll', 'fingerScroll'],
    ] as const) {
      await fixture(name)(
        { session },
        (value) => {
          handed[name] = value;
          return Promise.resolve();
        },
        testInfo('passed'),
      );
      expect(handed[name]).toBe(session[key]);
    }
  });
});
