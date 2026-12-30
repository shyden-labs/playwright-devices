import { afterEach, describe, expect, it, vi } from 'vitest';
import { connectWda, type WdaClock } from '../../src/devices/wda-client.ts';

/** One HTTP call the client made to WebDriverAgent. */
interface Call {
  method: string;
  path: string;
  body: unknown;
}

/** A WebDriverAgent stand-in: answers by `METHOD path`, records every call. */
function fakeWda(answers: Record<string, (call: Call) => unknown>) {
  const calls: Call[] = [];
  const fetchFn = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input);
    const call: Call = {
      method: init?.method ?? 'GET',
      path: decodeURIComponent(url.pathname),
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    const answer = answers[`${call.method} ${call.path}`];
    if (!answer) return Promise.resolve(new Response(JSON.stringify({ value: { error: 'unknown command' } }), { status: 404 }));
    const value = answer(call);
    return Promise.resolve(value instanceof Response ? value : new Response(JSON.stringify({ value }), { status: 200 }));
  };
  return { calls, fetchFn };
}

/** WebDriverAgent's refusal, giving `message`, as an answer. */
const refusal = (message: string) => Response.json({ value: { error: 'no such element', message } }, { status: 404 });

/** No wait in the client is longer than this, so a fake clock past it means a wait without a ceiling. */
const LONGEST_CEILING_MS = 60_000;

/** A clock that only moves when the client sleeps. */
function fakeClock(): WdaClock {
  let t = 0;
  return {
    now: () => t,
    sleep: (ms: number) => {
      t += ms;
      if (t > LONGEST_CEILING_MS)
        return Promise.reject(new Error(`the client waited past ${LONGEST_CEILING_MS} ms: a wait has no ceiling`));
      return Promise.resolve();
    },
  };
}

const session = {
  'POST /session': () => ({ sessionId: 's1', capabilities: {} }),
  'POST /session/s1/appium/settings': () => ({}),
};

describe('pressKey (shyden-labs/playwright-devices#67)', () => {
  it("presses the on-screen keyboard's return key for Enter, once the keyboard is listed", async () => {
    const wda = fakeWda({ ...session, 'POST /session/s1/elements': () => [{ ELEMENT: 'kb' }], 'POST /session/s1/wda/keys': () => null });
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock: fakeClock() });

    await client.pressKey('Enter');

    expect(wda.calls.find((c) => c.path === '/session/s1/wda/keys')?.body).toEqual({ value: ['\n'] });
  });

  it('refuses Escape, which the iPhone has no key for, and any other key, naming it and sending nothing', async () => {
    const wda = fakeWda({ ...session, 'POST /session/s1/elements': () => [{ ELEMENT: 'kb' }], 'POST /session/s1/wda/keys': () => null });
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock: fakeClock() });

    await expect(client.pressKey('Escape')).rejects.toThrow(
      'the iPhone has no Escape key: its on-screen keyboard has none; close what Escape would close by a real tap instead',
    );
    await expect(client.pressKey('Tab')).rejects.toThrow(
      'the iPhone has no Tab key: its on-screen keyboard has none; move focus by a real tap instead',
    );
    await expect(client.pressKey('F5')).rejects.toThrow('no real key on the iPhone for "F5"; keys routed: Enter, Space, a single letter');
    expect(wda.calls.filter((c) => c.path === '/session/s1/wda/keys')).toEqual([]);
  });

  it('presses Space and a letter on the on-screen keyboard (shyden-labs/playwright-devices#104)', async () => {
    const wda = fakeWda({ ...session, 'POST /session/s1/elements': () => [{ ELEMENT: 'kb' }], 'POST /session/s1/wda/keys': () => null });
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock: fakeClock() });

    await client.pressKey('Space');
    await client.pressKey(' ');
    await client.pressKey('a');
    await client.pressKey('Z');

    expect(wda.calls.filter((c) => c.path === '/session/s1/wda/keys').map((c) => c.body)).toEqual([
      { value: [' '] },
      { value: [' '] },
      { value: ['a'] },
      { value: ['Z'] },
    ]);
  });
});

describe('typeText', () => {
  it('sends the keys only once the on-screen keyboard is listed', async () => {
    let keyboardLooks = 0;
    const wda = fakeWda({
      ...session,
      'POST /session/s1/elements': () => {
        keyboardLooks += 1;
        return keyboardLooks < 3 ? [] : [{ ELEMENT: 'kb' }];
      },
      'POST /session/s1/wda/keys': () => null,
    });
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock: fakeClock() });

    await client.typeText('héllo');

    const keys = wda.calls.findIndex((c) => c.path === '/session/s1/wda/keys');
    const looks = wda.calls.filter((c) => c.path === '/session/s1/elements');
    expect(looks).toHaveLength(3);
    expect(looks[0]?.body).toEqual({ using: 'class name', value: 'XCUIElementTypeKeyboard' });
    expect(keys).toBeGreaterThan(wda.calls.lastIndexOf(looks[2] as Call));
    expect(wda.calls[keys]?.body).toEqual({ value: ['h', 'é', 'l', 'l', 'o'] });
  });

  it('fails at 15 s naming the keyboard when it never shows, and sends no keys', async () => {
    const wda = fakeWda({ ...session, 'POST /session/s1/elements': () => [], 'POST /session/s1/wda/keys': () => null });
    const clock = fakeClock();
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock });

    await expect(client.typeText('a')).rejects.toThrow('the on-screen keyboard did not show within 15000 ms; no keys were sent');
    expect(clock.now()).toBe(15_000);
    expect(wda.calls.some((c) => c.path.endsWith('/wda/keys'))).toBe(false);
  });
});

describe('a refused command', () => {
  it('throws naming the method, the path, the status and WebDriverAgent’s message', async () => {
    const wda = fakeWda(session);
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock: fakeClock() });

    await expect(client.typeText('a')).rejects.toThrow('WebDriverAgent refused POST /session/s1/elements (404): unknown command');
  });
});

/** WebDriverAgent answering everything but a tap, which it holds until the client gives up (iPad simulator, 2026-11-20 run 2: 152 s). */
function tapNeverAnswered() {
  const answered = fakeWda({ ...session });
  return (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    if (init?.method !== 'POST' || !path.endsWith('/actions')) return answered.fetchFn(input, init);
    return new Promise((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => {
        reject(init.signal?.reason as Error);
      });
    });
  };
}

describe('a command WebDriverAgent never answers', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('fails at the request ceiling naming the method and the path', async () => {
    const client = await connectWda({
      url: 'http://127.0.0.1:8100',
      fetchFn: tapNeverAnswered(),
      clock: fakeClock(),
      requestCeilingMs: 20,
    });

    await expect(client.tapAt({ x: 1, y: 1 })).rejects.toThrow('WebDriverAgent did not answer POST /session/s1/actions within 20 ms');
  });

  it('gives up after 30 s by default, not before', async () => {
    vi.useFakeTimers();
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: tapNeverAnswered(), clock: fakeClock() });
    let settled = false;
    const tap = client.tapAt({ x: 1, y: 1 }).finally(() => {
      settled = true;
    });
    const failure = expect(tap).rejects.toThrow('WebDriverAgent did not answer POST /session/s1/actions within 30000 ms');

    await vi.advanceTimersByTimeAsync(29_999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await failure;
  });
});

/** The W3C touch a real finger makes: down at (x, y), a short hold, then up. */
function touchTap(x: number, y: number) {
  return {
    actions: [
      {
        type: 'pointer',
        id: 'finger',
        parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, x, y },
          { type: 'pointerDown', button: 0 },
          { type: 'pause', duration: 50 },
          { type: 'pointerUp', button: 0 },
        ],
      },
    ],
  };
}

describe('tapAt', () => {
  /** What was sent after the session began. */
  const sent = (calls: Call[]) => calls.slice(2).map((c) => [c.path.replace('/session/s1', ''), c.body]);
  const settings = (set: object) => ['/appium/settings', { settings: set }];
  const SHALLOW = settings({ snapshotMaxDepth: 10 });
  const DEEP = settings({ snapshotMaxDepth: 50 });

  it('waits for the app to settle after a tap that raises the keyboard, or a cold one loses the last letter typed (shyden-labs/playwright-devices#187)', async () => {
    // Real iPhone Air, 2026-12-19: 'Ana' arrived as 'An' in 3 of 12 WebDriverAgent starts with no wait, 0 of 12 with it.
    const wda = fakeWda({ ...session, 'POST /session/s1/actions': () => null });
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock: fakeClock() });

    await client.tapAt({ x: 120, y: 301 }, { raisesKeyboard: true });

    expect(sent(wda.calls)).toEqual([
      settings({ snapshotMaxDepth: 10, animationCoolOffTimeout: 2 }),
      ['/actions', touchTap(120, 301)],
      settings({ snapshotMaxDepth: 50, animationCoolOffTimeout: 0 }),
    ]);
  });

  it('turns the wait off again when that tap is refused, so the next one is not slowed', async () => {
    const wda = fakeWda(session);
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock: fakeClock() });

    await expect(client.tapAt({ x: 1, y: 1 }, { raisesKeyboard: true })).rejects.toThrow('WebDriverAgent refused POST /session/s1/actions');

    expect(sent(wda.calls).at(-1)).toEqual(settings({ snapshotMaxDepth: 50, animationCoolOffTimeout: 0 }));
  });

  it('looks only ten levels deep while it touches, then as deep as before, and waits after no other tap (shyden-labs/playwright-devices#161)', async () => {
    const wda = fakeWda({ ...session, 'POST /session/s1/actions': () => null });
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock: fakeClock() });

    await client.tapAt({ x: 1, y: 1 }, { raisesKeyboard: false });

    // Real iPhone Air, 2026-12-19: 1.18 s a tap at WebDriverAgent's own 50 levels, 0.40 s at 10.
    expect(sent(wda.calls)).toEqual([SHALLOW, ['/actions', touchTap(1, 1)], DEEP]);
  });

  it('sends one W3C touch tap at the screen point, rounded to whole points', async () => {
    const wda = fakeWda({ ...session, 'POST /session/s1/actions': () => null });
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock: fakeClock() });

    await client.tapAt({ x: 120.4, y: 300.6 });

    expect(wda.calls.filter((c) => c.path === '/session/s1/actions').map((c) => c.body)).toEqual([touchTap(120, 301)]);
  });
});

describe('swipe', () => {
  it('drags one finger from the start point to the end point over 300 ms', async () => {
    const wda = fakeWda({ ...session, 'POST /session/s1/actions': () => null });
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock: fakeClock() });

    await client.swipe({ x: 200, y: 600 }, { x: 200, y: 200 });

    expect(wda.calls.filter((c) => c.path === '/session/s1/actions').map((c) => c.body)).toEqual([
      {
        actions: [
          {
            type: 'pointer',
            id: 'finger',
            parameters: { pointerType: 'touch' },
            actions: [
              { type: 'pointerMove', duration: 0, x: 200, y: 600 },
              { type: 'pointerDown', button: 0 },
              { type: 'pointerMove', duration: 300, x: 200, y: 200 },
              { type: 'pointerUp', button: 0 },
            ],
          },
        ],
      },
    ]);
  });

  it('looks only ten levels deep while it drags, then as deep as before, even when the drag is refused (shyden-labs/playwright-devices#161)', async () => {
    // Real iPhone Air, 2026-12-19: 2.4 s a drag at WebDriverAgent's own 50 levels, 0.77 s at 10.
    const wda = fakeWda(session);
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock: fakeClock() });

    await expect(client.swipe({ x: 1, y: 2 }, { x: 1, y: 1 })).rejects.toThrow('WebDriverAgent refused POST /session/s1/actions');

    const depths = wda.calls.filter((c) => c.path === '/session/s1/appium/settings').slice(1);
    expect(depths.map((c) => c.body)).toEqual([{ settings: { snapshotMaxDepth: 10 } }, { settings: { snapshotMaxDepth: 50 } }]);
  });

  it('crawls the last ten points when asked, so the page stops where the finger lifts (shyden-labs/playwright-devices#194, shyden-labs/playwright-devices#161)', async () => {
    const wda = fakeWda({ ...session, 'POST /session/s1/actions': () => null });
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock: fakeClock() });

    await client.swipe({ x: 200, y: 600 }, { x: 200, y: 200 }, { hold: true });

    const [sent] = wda.calls.filter((c) => c.path === '/session/s1/actions').map((c) => c.body as { actions: { actions: object[] }[] });
    expect(sent?.actions[0]?.actions).toEqual([
      { type: 'pointerMove', duration: 0, x: 200, y: 600 },
      { type: 'pointerDown', button: 0 },
      { type: 'pointerMove', duration: 200, x: 200, y: 210 },
      { type: 'pointerMove', duration: 100, x: 200, y: 200 },
      { type: 'pointerUp', button: 0 },
    ]);
  });

  it('crawls the whole of a drag no longer than that, never starting back behind the finger', async () => {
    const wda = fakeWda({ ...session, 'POST /session/s1/actions': () => null });
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock: fakeClock() });

    await client.swipe({ x: 200, y: 200 }, { x: 200, y: 206 }, { hold: true });

    const [sent] = wda.calls.filter((c) => c.path === '/session/s1/actions').map((c) => c.body as { actions: { actions: object[] }[] });
    expect(sent?.actions[0]?.actions.slice(2, 4)).toEqual([
      { type: 'pointerMove', duration: 200, x: 200, y: 200 },
      { type: 'pointerMove', duration: 100, x: 200, y: 206 },
    ]);
  });

  it('crawls the last ten points of a drag down the screen too', async () => {
    const wda = fakeWda({ ...session, 'POST /session/s1/actions': () => null });
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock: fakeClock() });

    await client.swipe({ x: 200, y: 200 }, { x: 200, y: 600 }, { hold: true });

    const [sent] = wda.calls.filter((c) => c.path === '/session/s1/actions').map((c) => c.body as { actions: { actions: object[] }[] });
    expect(sent?.actions[0]?.actions.slice(2, 4)).toEqual([
      { type: 'pointerMove', duration: 200, x: 200, y: 590 },
      { type: 'pointerMove', duration: 100, x: 200, y: 600 },
    ]);
  });
});

describe('tapFirstShown', () => {
  /** WebDriverAgent listing only the labels in `shown`, the n-th look onwards. */
  function screenWith(shown: string[], fromLook = 1) {
    let looks = 0;
    return fakeWda({
      ...session,
      'POST /session/s1/elements': (call) => {
        looks += 1;
        const label = /^label == "(.*)"$/.exec((call.body as { value: string }).value)?.[1] ?? '';
        return looks >= fromLook && shown.includes(label) ? [{ ELEMENT: `el-${label}` }] : [];
      },
      'POST /session/s1/element/el-On My iPad/click': () => null,
      'POST /session/s1/element/el-Browse/click': () => null,
    });
  }

  it('taps whichever of the labels shows, so one step serves the iPhone and the iPad', async () => {
    const wda = screenWith(['On My iPad']);
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock: fakeClock() });

    const tapped = await client.tapFirstShown(['Browse', 'On My iPhone', 'On My iPad']);

    expect(tapped).toBe('On My iPad');
    expect(wda.calls.filter((c) => c.path.endsWith('/click')).map((c) => c.path)).toEqual(['/session/s1/element/el-On My iPad/click']);
    expect(wda.calls.find((c) => c.path === '/session/s1/elements')?.body).toEqual({
      using: 'predicate string',
      value: 'label == "Browse"',
    });
  });

  it('prefers the earlier label when several show', async () => {
    const wda = screenWith(['On My iPad', 'Browse']);
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock: fakeClock() });

    expect(await client.tapFirstShown(['Browse', 'On My iPad'])).toBe('Browse');
  });

  it('keeps looking while a slow picker opens (listed at t+26 s on the simulator)', async () => {
    const wda = screenWith(['Browse'], 200);
    const clock = fakeClock();
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock });

    expect(await client.tapFirstShown(['Browse'])).toBe('Browse');
    expect(clock.now()).toBeGreaterThan(9_000);
  });

  it('fails at 60 s naming every label it looked for, and taps nothing', async () => {
    const wda = screenWith([]);
    const clock = fakeClock();
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock });

    await expect(client.tapFirstShown(['Browse', 'On My iPad'])).rejects.toThrow(
      'none of "Browse", "On My iPad" showed within 60000 ms; nothing was tapped',
    );
    expect(clock.now()).toBe(60_000);
    expect(wda.calls.some((c) => c.path.endsWith('/click'))).toBe(false);
  });
});

describe('close', () => {
  // A test that timed out mid-tap reported, after its time-out, "WebDriverAgent refused POST .../appium/settings (404):
  // Session does not exist" from the tap still in flight, 11 of 24 times (real iPhone Air, 2026-12-28,
  // shyden-labs/playwright-devices#238).
  const CLOSED = "the iPhone's WebDriverAgent session was closed as its test ended: POST /session/s1/appium/settings came after the close";

  it('fails an input asked for after the close naming the close, and sends nothing', async () => {
    const wda = fakeWda({ ...session, 'DELETE /session/s1': () => null, 'POST /session/s1/actions': () => null });
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock: fakeClock() });

    await client.close();

    await expect(client.tapAt({ x: 10, y: 10 })).rejects.toThrow(new Error(CLOSED));
    expect(wda.calls.map((c) => `${c.method} ${c.path}`).at(-1)).toBe('DELETE /session/s1');
  });

  it("names the close, not WebDriverAgent's refusal, when a call in flight is refused because the close went first", async () => {
    // The test's teardown closing the session while the call waits for its answer.
    const teardown: { client?: Awaited<ReturnType<typeof connectWda>> } = {};
    const wda = fakeWda({
      ...session,
      'DELETE /session/s1': () => null,
      'GET /session/s1/window/size': () => {
        void teardown.client?.close();
        return refusal('Session does not exist');
      },
    });
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock: fakeClock() });
    teardown.client = client;

    await expect(client.windowSize()).rejects.toThrow(
      new Error("the iPhone's WebDriverAgent session was closed as its test ended: GET /session/s1/window/size was in flight at the close"),
    );
  });

  it("still names WebDriverAgent's refusal when nothing closed the session", async () => {
    const wda = fakeWda({ ...session, 'POST /session/s1/actions': () => refusal('Session does not exist') });
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock: fakeClock() });

    await expect(client.tapAt({ x: 10, y: 10 })).rejects.toThrow(
      'WebDriverAgent refused POST /session/s1/actions (404): Session does not exist',
    );
  });

  it('deletes the session it created, and nothing else', async () => {
    const wda = fakeWda({ ...session, 'DELETE /session/s1': () => null });
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock: fakeClock() });

    await client.close();

    expect(wda.calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'POST /session',
      'POST /session/s1/appium/settings',
      'DELETE /session/s1',
    ]);
  });
});

describe('the session (shyden-labs/playwright-devices#161)', () => {
  it("turns off XCTest's idle waits once, right after it is created, so an input returns when its gesture ends", async () => {
    const wda = fakeWda(session);
    await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock: fakeClock() });

    expect(wda.calls.map((c) => ({ call: `${c.method} ${c.path}`, body: c.body }))).toEqual([
      { call: 'POST /session', body: { capabilities: {} } },
      { call: 'POST /session/s1/appium/settings', body: { settings: { waitForIdleTimeout: 0, animationCoolOffTimeout: 0 } } },
    ]);
  });
});

/** Safari's tab button as a look lists it: its label is the word shown, never its name (iPhone Duo simulator, round 51914540230). */
const TAB_BUTTON_LISTED = { ELEMENT: 't1', label: 'Tabs', rect: { x: 394, y: 596, width: 48, height: 48 } };

describe('rectOf', () => {
  /** The one look that lists the element named `label` and Safari's tab button together (shyden-labs/playwright-devices#228). */
  const BOTH = (label: string) => `name IN {"${label}", "TabOverviewButton"}`;

  /** A screen whose element `label` is listed from the `shownFromLook`th look on, after anything else in `others`. */
  function screenWithRect(label: string, rect: object, shownFromLook = 1, others: object[] = []) {
    let looks = 0;
    return fakeWda({
      ...session,
      'POST /session/s1/elements': (call) => {
        looks += 1;
        const body = call.body as { using: string; value: string };
        if (body.using !== 'predicate string' || body.value !== BOTH(label)) return [];
        return [...others, ...(looks >= shownFromLook ? [{ ELEMENT: 'm1', label, rect }] : [])];
      },
    });
  }

  it("answers the rectangle of the element with that name, found in one look with Safari's tab button, asked for with the look, then not any more (shyden-labs/playwright-devices#161, shyden-labs/playwright-devices#228)", async () => {
    // Real iPhone Air, 2026-12-19: 0.41 s with the rectangle in the answer, 0.63 s asking for it afterwards.
    // 2026-12-28: the look for both took 395 to 418 ms, the marker's alone 403 to 470 ms, the tab button's 211 to
    // 215 ms more (.superpowers/sdd/228/lookup-probe.log).
    const wda = screenWithRect('marker', { x: 0, y: 68, width: 100, height: 100 }, 1, [TAB_BUTTON_LISTED]);
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock: fakeClock() });

    expect(await client.rectOf('marker')).toEqual({ x: 0, y: 68, width: 100, height: 100 });
    expect(wda.calls.slice(2).map((c) => [c.path.replace('/session/s1', ''), c.body])).toEqual([
      ['/appium/settings', { settings: { shouldUseCompactResponses: false, elementResponseAttributes: 'label,rect' } }],
      ['/elements', { using: 'predicate string', value: BOTH('marker') }],
      ['/appium/settings', { settings: { shouldUseCompactResponses: true } }],
    ]);
  });

  it('keeps looking while the element is not yet listed', async () => {
    const wda = screenWithRect('marker', { x: 0, y: 68, width: 100, height: 100 }, 4);
    const clock = fakeClock();
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock });

    expect(await client.rectOf('marker')).toEqual({ x: 0, y: 68, width: 100, height: 100 });
    expect(wda.calls.filter((c) => c.path === '/session/s1/elements')).toHaveLength(4);
  });

  it('fails at 5 s naming the element when it is never listed, and puts the answers back as they were', async () => {
    const wda = screenWithRect('marker', {}, Number.POSITIVE_INFINITY);
    const clock = fakeClock();
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock });

    await expect(client.rectOf('marker')).rejects.toThrow('no element named "marker" showed within 5000 ms');
    expect(clock.now()).toBe(5_000);
    expect(wda.calls.at(-1)?.body).toEqual({ settings: { shouldUseCompactResponses: true } });
  });

  it('fails naming the element when WebDriverAgent leaves its rectangle out', async () => {
    const wda = fakeWda({ ...session, 'POST /session/s1/elements': () => [{ ELEMENT: 'm1', label: 'marker' }] });
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock: fakeClock() });

    await expect(client.rectOf('marker')).rejects.toThrow(
      'WebDriverAgent listed "marker" with no rectangle: {"ELEMENT":"m1","label":"marker"}',
    );
  });
});

describe('windowSize', () => {
  it('answers the screen size in points', async () => {
    const wda = fakeWda({ ...session, 'GET /session/s1/window/size': () => ({ width: 420, height: 912 }) });
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock: fakeClock() });

    expect(await client.windowSize()).toEqual({ width: 420, height: 912 });
  });
});

describe("coverAt: Safari's floating bottom bar over a screen point (shyden-labs/playwright-devices#229)", () => {
  /**
   * Safari 27 on the iPhone Duo simulator (round 51914540230): the tab button's top stayed at y 596 while the address
   * capsule beside it grew from y 609 to y 596, and the failed tap at (138.5, 603.3) lay under the capsule.
   */
  const TAB_BUTTON = { ELEMENT: 't1', rect: { x: 394, y: 596, width: 48, height: 48 } };
  const screen = (listed: object[] = [TAB_BUTTON]) =>
    fakeWda({
      ...session,
      'POST /session/s1/elements': (call) => {
        const body = call.body as { using: string; value: string };
        return body.using === 'accessibility id' && body.value === 'TabOverviewButton' ? listed : [];
      },
    });

  it('looks once for the tab button by accessibility id, with its rectangle, then goes back to compact answers', async () => {
    // A predicate look for every control took 1.7 to 3.6 s a tap on the long page, against 0.3 to 0.5 s by
    // accessibility id (round 51954346415), and pushed the journey past its 300 s.
    const wda = screen();
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock: fakeClock() });

    await client.coverAt({ x: 10, y: 10 });

    expect(wda.calls.slice(2).map((c) => [c.path.replace('/session/s1', ''), c.body])).toEqual([
      ['/appium/settings', { settings: { shouldUseCompactResponses: false, elementResponseAttributes: 'rect' } }],
      ['/elements', { using: 'accessibility id', value: 'TabOverviewButton' }],
      ['/appium/settings', { settings: { shouldUseCompactResponses: true } }],
    ]);
  });

  it("names the bottom bar for the Duo's failed tap at (138.5, 603.3) and for a point on the bar's top edge", async () => {
    const wda = screen();
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock: fakeClock() });

    expect(await client.coverAt({ x: 138.5, y: 603.3 })).toBe("Safari's bottom bar (from screen y 596, the top of its tab button)");
    expect(await client.coverAt({ x: 0, y: 596 })).toBe("Safari's bottom bar (from screen y 596, the top of its tab button)");
  });

  it('answers undefined above the bar', async () => {
    const wda = screen();
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock: fakeClock() });

    expect(await client.coverAt({ x: 138.5, y: 595.9 })).toBeUndefined();
  });

  it('answers undefined at once when the tab button is not listed, without waiting for it', async () => {
    const wda = screen([]);
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock: fakeClock() });

    expect(await client.coverAt({ x: 138.5, y: 620 })).toBeUndefined();
    expect(wda.calls.filter((c) => c.path === '/session/s1/elements')).toHaveLength(1);
  });

  it('answers undefined when the tab button comes with no rectangle', async () => {
    const wda = screen([{ ELEMENT: 't1' }]);
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock: fakeClock() });

    expect(await client.coverAt({ x: 138.5, y: 620 })).toBeUndefined();
  });

  it('goes back to compact answers when the look fails', async () => {
    const wda = fakeWda({
      ...session,
      'POST /session/s1/elements': () => {
        throw new Error('WebDriverAgent is gone');
      },
    });
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock: fakeClock() });

    await expect(client.coverAt({ x: 10, y: 10 })).rejects.toThrow('WebDriverAgent is gone');
    expect(wda.calls.at(-1)?.body).toEqual({ settings: { shouldUseCompactResponses: true } });
  });
  it('answers from the look just made for the marker, with no look of its own, while no input went in since (shyden-labs/playwright-devices#228)', async () => {
    const wda = fakeWda({
      ...session,
      'GET /session/s1/window/size': () => ({ width: 466, height: 678 }),
      'POST /session/s1/elements': () => [
        TAB_BUTTON_LISTED,
        { ELEMENT: 'm1', label: 'marker', rect: { x: 0, y: 68, width: 100, height: 100 } },
      ],
    });
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock: fakeClock() });

    await client.rectOf('marker');
    const looks = wda.calls.filter((c) => c.path === '/session/s1/elements').length;

    expect(await client.coverAt({ x: 138.5, y: 603.3 })).toBe("Safari's bottom bar (from screen y 596, the top of its tab button)");
    // A read of the screen is no input: the bar is where the look saw it.
    expect(await client.windowSize()).toEqual({ width: 466, height: 678 });
    expect(await client.coverAt({ x: 138.5, y: 595.9 })).toBeUndefined();
    expect(wda.calls.filter((c) => c.path === '/session/s1/elements')).toHaveLength(looks);
  });

  it("answers undefined with no look of its own when the marker's look listed no tab button", async () => {
    const wda = fakeWda({
      ...session,
      'POST /session/s1/elements': () => [{ ELEMENT: 'm1', label: 'marker', rect: { x: 0, y: 68, width: 100, height: 100 } }],
    });
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock: fakeClock() });

    await client.rectOf('marker');

    expect(await client.coverAt({ x: 138.5, y: 620 })).toBeUndefined();
    expect(wda.calls.filter((c) => c.path === '/session/s1/elements')).toHaveLength(1);
  });

  it('looks again once an input has gone in since the marker was read, as a touch can move the bar', async () => {
    let tabButton: object[] = [TAB_BUTTON_LISTED];
    const wda = fakeWda({
      ...session,
      'POST /session/s1/actions': () => {
        tabButton = [];
        return null;
      },
      'POST /session/s1/elements': (call) => {
        const body = call.body as { using: string; value: string };
        if (body.using === 'accessibility id') return tabButton;
        return [...tabButton, { ELEMENT: 'm1', label: 'marker', rect: { x: 0, y: 68, width: 100, height: 100 } }];
      },
    });
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock: fakeClock() });

    await client.rectOf('marker');
    await client.tapAt({ x: 10, y: 10 });

    expect(await client.coverAt({ x: 138.5, y: 620 })).toBeUndefined();
    expect(wda.calls.filter((c) => c.path === '/session/s1/elements').map((c) => (c.body as { using: string }).using)).toEqual([
      'predicate string',
      'accessibility id',
    ]);
  });

  it("takes the bar from the marker's look, with no look of its own, after an input when the aim's map is the one kept since, as what shows has not moved (shyden-labs/playwright-devices#228)", async () => {
    const wda = fakeWda({
      ...session,
      'POST /session/s1/actions': () => null,
      'POST /session/s1/elements': () => [
        TAB_BUTTON_LISTED,
        { ELEMENT: 'm1', label: 'marker', rect: { x: 0, y: 68, width: 100, height: 100 } },
      ],
    });
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock: fakeClock() });

    await client.rectOf('marker');
    await client.tapAt({ x: 10, y: 10 });

    expect(await client.coverAt({ x: 138.5, y: 620 }, { mapKept: true })).toBe(
      "Safari's bottom bar (from screen y 596, the top of its tab button)",
    );
    expect(wda.calls.filter((c) => c.path === '/session/s1/elements').map((c) => (c.body as { using: string }).using)).toEqual([
      'predicate string',
    ]);
  });

  it('looks for the tab button when the map is kept but no marker look has listed the bar yet', async () => {
    const wda = fakeWda({ ...session, 'POST /session/s1/elements': () => [TAB_BUTTON_LISTED] });
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock: fakeClock() });

    expect(await client.coverAt({ x: 138.5, y: 620 }, { mapKept: true })).toBe(
      "Safari's bottom bar (from screen y 596, the top of its tab button)",
    );
    expect(wda.calls.filter((c) => c.path === '/session/s1/elements').map((c) => (c.body as { using: string }).using)).toEqual([
      'accessibility id',
    ]);
  });
});

describe('tapTopLeftOf', () => {
  const grid = "type == 'XCUIElementTypeImage' AND name == 'PXGGridLayout-Info'";
  /** Three grid images; listed from the `shownFromLook`th look on. */
  function photoGrid(shownFromLook = 1) {
    let looks = 0;
    return fakeWda({
      ...session,
      'POST /session/s1/elements': () => {
        looks += 1;
        return looks >= shownFromLook ? [{ ELEMENT: 'a' }, { ELEMENT: 'c' }, { ELEMENT: 'b' }] : [];
      },
      'GET /session/s1/element/a/rect': () => ({ x: 200, y: 100, width: 100, height: 100 }),
      'GET /session/s1/element/b/rect': () => ({ x: 100, y: 100, width: 100, height: 100 }),
      'GET /session/s1/element/c/rect': () => ({ x: 0, y: 200, width: 100, height: 100 }),
      'POST /session/s1/actions': () => null,
    });
  }

  it('taps the centre of the topmost, then leftmost, element the predicate matches', async () => {
    const wda = photoGrid();
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock: fakeClock() });

    await client.tapTopLeftOf(grid);

    expect(wda.calls.find((c) => c.path === '/session/s1/elements')?.body).toEqual({ using: 'predicate string', value: grid });
    const tap = wda.calls.find((c) => c.path === '/session/s1/actions')?.body as { actions: { actions: object[] }[] };
    expect(tap.actions[0]?.actions[0]).toEqual({ type: 'pointerMove', duration: 0, x: 150, y: 150 });
  });

  it('keeps looking while the picker opens', async () => {
    const wda = photoGrid(5);
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock: fakeClock() });

    await client.tapTopLeftOf(grid);

    expect(wda.calls.filter((c) => c.path === '/session/s1/elements')).toHaveLength(5);
  });

  it('fails at 60 s naming the predicate, and taps nothing', async () => {
    const wda = photoGrid(Number.POSITIVE_INFINITY);
    const clock = fakeClock();
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock });

    await expect(client.tapTopLeftOf(grid)).rejects.toThrow(`nothing matching ${grid} showed within 60000 ms; nothing was tapped`);
    expect(clock.now()).toBe(60_000);
    expect(wda.calls.some((c) => c.path.endsWith('/actions'))).toBe(false);
  });
});

describe('tapIfShown', () => {
  /** WebDriverAgent listing only the labels in `shown`. */
  function screenWith(shown: string[]) {
    return fakeWda({
      ...session,
      'POST /session/s1/elements': (call) => {
        const label = /^label == "(.*)"$/.exec((call.body as { value: string }).value)?.[1] ?? '';
        return shown.includes(label) ? [{ ELEMENT: `el-${label}` }] : [];
      },
      'POST /session/s1/element/el-Cancel/click': () => null,
    });
  }

  it('taps the label when the screen lists it, and answers the label', async () => {
    const wda = screenWith(['Cancel']);
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock: fakeClock() });

    expect(await client.tapIfShown(['Done', 'Cancel'])).toBe('Cancel');
    expect(wda.calls.filter((c) => c.path.endsWith('/click')).map((c) => c.path)).toEqual(['/session/s1/element/el-Cancel/click']);
  });

  it('looks once, without waiting, and taps nothing when no label shows', async () => {
    const wda = screenWith([]);
    const clock = fakeClock();
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock });

    expect(await client.tapIfShown(['Cancel', 'Done'])).toBeUndefined();
    expect(clock.now()).toBe(0);
    expect(wda.calls.filter((c) => c.path === '/session/s1/elements')).toHaveLength(2);
    expect(wda.calls.some((c) => c.path.endsWith('/click'))).toBe(false);
  });
});

describe('dismissSafariBanners (shyden-labs/playwright-devices#170)', () => {
  /** WebDriverAgent listing Safari's banner button by its own id when `shown`. */
  function screenWith(shown: boolean) {
    return fakeWda({
      ...session,
      'POST /session/s1/elements': (call) => {
        const { using, value } = call.body as { using: string; value: string };
        return shown && using === 'accessibility id' && value === 'DismissAutoDarkModeBannerButton' ? [{ ELEMENT: 'el-banner' }] : [];
      },
      'POST /session/s1/element/el-banner/click': () => null,
    });
  }

  it("taps Not Now on Safari's adaptive dark mode banner by Safari's own id, never a page label, and answers what it dismissed", async () => {
    const wda = screenWith(true);
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock: fakeClock() });

    expect(await client.dismissSafariBanners()).toEqual(['DismissAutoDarkModeBannerButton']);
    expect(wda.calls.filter((c) => c.path.endsWith('/click')).map((c) => c.path)).toEqual(['/session/s1/element/el-banner/click']);
  });

  it('looks once, without waiting, and taps nothing when no banner shows', async () => {
    const wda = screenWith(false);
    const clock = fakeClock();
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock });

    expect(await client.dismissSafariBanners()).toEqual([]);
    expect(clock.now()).toBe(0);
    expect(wda.calls.some((c) => c.path.endsWith('/click'))).toBe(false);
  });
});

describe('showTab (shyden-labs/playwright-devices#158)', () => {
  const ITEMS = 'name BEGINSWITH "TabOverviewItemView"';
  const SMALL_ADDRESS = 'name == "TabBarItemTitle" AND type == "XCUIElementTypeOther"';
  const KEYBOARD_DONE = '**/XCUIElementTypeToolbar[`name == "Toolbar"`]/**/XCUIElementTypeButton[`name == "Done"`]';

  /**
   * Safari with `tabs` open, `front` showing: its tab button opens the overview, and a tab tapped there comes to the
   * front. `hidden` says what took its tab button away; under the keyboard it can still be listed, and a tap there
   * only puts the keyboard away (real iPhone Air, 2026-12-19).
   */
  function safariWith(tabs: string[], front: number, hidden?: 'scroll' | 'keyboard', doneRefused?: string) {
    let hiddenBy = hidden;
    // What was tapped away is still listed for two looks while it slides off (same phone and day).
    let leaving: string | undefined;
    let looksLeft = 2;
    let refused = doneRefused;
    const listed = (name: string, shown: boolean) => {
      const still = leaving === name && looksLeft-- > 0;
      return shown || still ? [{ ELEMENT: name }] : [];
    };
    let overview = false;
    let showing = front;
    const taps: string[] = [];
    const idsOf = (wanted: (title: string) => boolean) => tabs.flatMap((title, i) => (wanted(title) ? [{ ELEMENT: `tab-${i}` }] : []));
    const wda = fakeWda({
      ...session,
      'POST /session/s1/elements': ({ body }) => {
        const { using, value } = body as { using: string; value: string };
        if (using === 'accessibility id' && value === 'TabOverviewButton')
          return overview || hiddenBy === 'scroll' ? [] : [{ ELEMENT: 'button' }];
        if (value === SMALL_ADDRESS) return listed('address', hiddenBy === 'scroll');
        if (using === 'class chain' && value === KEYBOARD_DONE) return listed('done', hiddenBy === 'keyboard');
        if (!overview || !value.startsWith(ITEMS)) return [];
        const title = / AND label == (".*")$/.exec(value)?.[1];
        return idsOf((each) => title === undefined || each === JSON.parse(title));
      },
      'POST /session/s1/element/address/click': () => {
        taps.push('small address');
        hiddenBy = undefined;
        leaving = 'address';
        return null;
      },
      'POST /session/s1/element/done/click': () => {
        hiddenBy = undefined;
        if (refused !== undefined) {
          const message = refused;
          refused = undefined;
          return refusal(message);
        }
        taps.push('Done');
        leaving = 'done';
        return null;
      },
      'POST /session/s1/element/button/click': () => {
        taps.push('button');
        overview = hiddenBy === undefined;
        hiddenBy = undefined;
        return null;
      },
      ...Object.fromEntries(
        tabs.map((_title, i) => [
          `POST /session/s1/element/tab-${i}/click`,
          () => {
            taps.push(`tab ${i}`);
            overview = false;
            showing = i;
            return null;
          },
        ]),
      ),
    });
    const isFront = (tab: number) => () => Promise.resolve(showing === tab);
    return { taps, isFront, client: () => connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock: fakeClock() }) };
  }

  it("opens Safari's tab overview by its button and taps the tab with the page's title", async () => {
    const safari = safariWith(['Home', 'Say "hi"'], 0);
    await (await safari.client()).showTab('Say "hi"', safari.isFront(1));
    expect(safari.taps).toEqual(['button', 'tab 1']);
  });

  it('taps the small address first, as a person does, when a scroll has shrunk the toolbar and taken its tab button away', async () => {
    const safari = safariWith(['Home', 'Account'], 0, 'scroll');
    await (await safari.client()).showTab('Account', safari.isFront(1));
    expect(safari.taps).toEqual(['small address', 'button', 'tab 1']);
  });

  it("puts the keyboard away first by its own Done button, as it covers Safari's toolbar", async () => {
    const safari = safariWith(['Home', 'Account'], 0, 'keyboard');
    await (await safari.client()).showTab('Account', safari.isFront(1));
    expect(safari.taps).toEqual(['Done', 'button', 'tab 1']);
  });

  it('goes on when the keyboard went by itself before its Done button was tapped', async () => {
    const gone = 'The previously found element ""Done" Button" is not present in the current view anymore.';
    const safari = safariWith(['Home', 'Account'], 0, 'keyboard', gone);
    await (await safari.client()).showTab('Account', safari.isFront(1));
    expect(safari.taps).toEqual(['button', 'tab 1']);
  });

  it('fails with the reason when WebDriverAgent refuses that tap for another', async () => {
    const safari = safariWith(['Home', 'Account'], 0, 'keyboard', 'the session is gone');
    await expect((await safari.client()).showTab('Account', safari.isFront(1))).rejects.toThrow('the session is gone');
  });

  it('taps nothing when the tab is already in front', async () => {
    const safari = safariWith(['Home', 'Account'], 1);
    await (await safari.client()).showTab('Account', safari.isFront(1));
    expect(safari.taps).toEqual([]);
  });

  it("tries the next tab of the same title when the first was not the page's", async () => {
    const safari = safariWith(['Home', 'Home', 'Account'], 2);
    await (await safari.client()).showTab('Home', safari.isFront(1));
    expect(safari.taps).toEqual(['button', 'tab 0', 'button', 'tab 1']);
  });

  it('looks through the other tabs when Safari names the tab something other than its title', async () => {
    const safari = safariWith(['Home', 'Untitled'], 0);
    await (await safari.client()).showTab('', safari.isFront(1));
    expect(safari.taps.at(-1)).toBe('tab 1');
  });

  it('fails naming the title when no tab tapped is the page', async () => {
    const safari = safariWith(['Home', 'Account'], 0);
    await expect((await safari.client()).showTab('Home', () => Promise.resolve(false))).rejects.toThrow(
      'none of Safari\'s 2 tabs was the page titled "Home"',
    );
  });
});

describe('tapCellIcon', () => {
  /** WebDriverAgent listing the Files grid as measured on the iPhone Air (2026-11-20), from the n-th look onwards. */
  function filesGrid(fromLook = 1) {
    let looks = 0;
    return fakeWda({
      ...session,
      'POST /session/s1/elements': (call) => {
        looks += 1;
        const { value } = call.body as { value: string };
        return looks >= fromLook && value === "type == 'XCUIElementTypeCell' AND label BEGINSWITH 'WebDriverAgentRunner-Runner, '"
          ? [{ ELEMENT: 'cell-1' }]
          : [];
      },
      'GET /session/s1/element/cell-1/rect': () => ({ x: 282, y: 200, width: 128, height: 176 }),
      'POST /session/s1/actions': () => null,
    });
  }

  it('taps the icon of the cell named so (a quarter down the cell): Files ignores a tap on the name', async () => {
    const wda = filesGrid();
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock: fakeClock() });

    await client.tapCellIcon('WebDriverAgentRunner-Runner');

    expect(wda.calls.find((c) => c.path === '/session/s1/actions')?.body).toEqual(touchTap(346, 244));
  });

  it('taps only once the cell has stopped moving: a view sliding in moves its cells (CI, 2026-11-21)', async () => {
    // On a fast runner the folder cell was found 0.4 s after On My iPhone opened, still sliding in, and
    // the tap at its first position opened nothing (devices-sim run 44882233599, shyden-labs/playwright-devices#38).
    const positions = [{ x: 700 }, { x: 420 }, { x: 282 }, { x: 282 }];
    let reads = 0;
    const wda = fakeWda({
      ...session,
      'POST /session/s1/elements': () => [{ ELEMENT: 'cell-1' }],
      'GET /session/s1/element/cell-1/rect': () => ({
        ...positions[Math.min(reads++, positions.length - 1)],
        y: 200,
        width: 128,
        height: 176,
      }),
      'POST /session/s1/actions': () => null,
    });
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock: fakeClock() });

    await client.tapCellIcon('WebDriverAgentRunner-Runner');

    const taps = wda.calls.filter((c) => c.path === '/session/s1/actions');
    expect(taps.map((c) => c.body)).toEqual([touchTap(346, 244)]);
  });

  it('fails naming the cell when it never stops moving within 10 s, tapping nothing', async () => {
    let reads = 0;
    const wda = fakeWda({
      ...session,
      'POST /session/s1/elements': () => [{ ELEMENT: 'cell-1' }],
      'GET /session/s1/element/cell-1/rect': () => ({ x: (reads += 1), y: 200, width: 128, height: 176 }),
    });
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock: fakeClock() });

    await expect(client.tapCellIcon('device-journey')).rejects.toThrow(
      'the cell named "device-journey" was still moving after 10000 ms; nothing was tapped',
    );
    expect(wda.calls.some((c) => c.path.endsWith('/actions'))).toBe(false);
  });

  it('waits while the folder lists, and fails at 60 s naming the cell, tapping nothing', async () => {
    const slow = filesGrid(50);
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: slow.fetchFn, clock: fakeClock() });
    await client.tapCellIcon('WebDriverAgentRunner-Runner');

    const never = fakeWda({ ...session, 'POST /session/s1/elements': () => [] });
    const clock = fakeClock();
    const stuck = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: never.fetchFn, clock });
    await expect(stuck.tapCellIcon('device-journey')).rejects.toThrow(
      'no cell named "device-journey" showed within 60000 ms; nothing was tapped',
    );
    expect(clock.now()).toBe(60_000);
    expect(never.calls.some((c) => c.path.endsWith('/actions'))).toBe(false);
  });
});

describe('a look while the view changes', () => {
  /** Measured on the iPad simulator, 2026-11-20: the look right after tapping Browse. */
  const STALE =
    'The previously found element ""Browse" Button" is not present in the current view anymore. Make sure the application UI has the expected state.';

  it('counts WebDriverAgent’s stale-view refusal as nothing shown yet, and keeps waiting', async () => {
    let looks = 0;
    const calls: string[] = [];
    const fetchFn = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const path = decodeURIComponent(new URL(input instanceof Request ? input.url : input).pathname);
      calls.push(`${init?.method ?? 'GET'} ${path}`);
      if (path === '/session') return Promise.resolve(Response.json({ value: { sessionId: 's1' } }));
      if (path === '/session/s1/elements') {
        looks += 1;
        if (looks === 1) return Promise.resolve(Response.json({ value: { error: 'no such element', message: STALE } }, { status: 404 }));
        return Promise.resolve(Response.json({ value: [{ ELEMENT: 'el-ipad' }] }));
      }
      return Promise.resolve(Response.json({ value: null }));
    };
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn, clock: fakeClock() });

    expect(await client.tapFirstShown(['On My iPad'])).toBe('On My iPad');
    expect(calls.at(-1)).toBe('POST /session/s1/element/el-ipad/click');
  });

  it('still fails on any other refusal, naming it', async () => {
    const fetchFn = (input: string | URL | Request): Promise<Response> => {
      const path = new URL(input instanceof Request ? input.url : input).pathname;
      if (path === '/session') return Promise.resolve(Response.json({ value: { sessionId: 's1' } }));
      if (path === '/session/s1/appium/settings') return Promise.resolve(Response.json({ value: {} }));
      return Promise.resolve(Response.json({ value: { error: 'invalid selector', message: 'bad predicate' } }, { status: 400 }));
    };
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn, clock: fakeClock() });

    await expect(client.tapFirstShown(['On My iPad'])).rejects.toThrow(
      'WebDriverAgent refused POST /session/s1/elements (400): bad predicate',
    );
  });
});

describe('screenshot', () => {
  it('answers the screen as PNG bytes', async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    const wda = fakeWda({ ...session, 'GET /session/s1/screenshot': () => png.toString('base64') });
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock: fakeClock() });

    expect(await client.screenshot()).toEqual(png);
  });
});

describe('source', () => {
  it("answers WebDriverAgent's description of the whole screen", async () => {
    const wda = fakeWda({ ...session, 'GET /session/s1/source': () => '<XCUIElementTypeApplication/>' });
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock: fakeClock() });

    expect(await client.source()).toBe('<XCUIElementTypeApplication/>');
  });
});

describe('waitGone', () => {
  it('waits until nothing matches the predicate: a picker still closing swallows the next swipe', async () => {
    let looks = 0;
    const wda = fakeWda({
      ...session,
      'POST /session/s1/elements': () => {
        looks += 1;
        return looks < 4 ? [{ ELEMENT: 'done' }] : [];
      },
    });
    const clock = fakeClock();
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock });

    await client.waitGone('label == "Done"');

    expect(looks).toBe(4);
    expect(wda.calls.find((c) => c.path === '/session/s1/elements')?.body).toEqual({ using: 'predicate string', value: 'label == "Done"' });
  });

  it('fails at 60 s naming what stayed', async () => {
    const wda = fakeWda({ ...session, 'POST /session/s1/elements': () => [{ ELEMENT: 'done' }] });
    const clock = fakeClock();
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock });

    await expect(client.waitGone('label == "Done"')).rejects.toThrow('label == "Done" was still on the screen after 60000 ms');
    expect(clock.now()).toBe(60_000);
  });
});

describe('an element listed with no id', () => {
  it('fails naming what WebDriverAgent listed, and taps nothing', async () => {
    const wda = fakeWda({ ...session, 'POST /session/s1/elements': () => [{ rect: 'no id here' }] });
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock: fakeClock() });

    await expect(client.tapFirstShown(['Browse'])).rejects.toThrow('WebDriverAgent listed an element with no id: {"rect":"no id here"}');
    expect(wda.calls.filter((c) => c.path.endsWith('/click'))).toEqual([]);
  });
});

describe("WebDriverAgent's answers in their other shapes", () => {
  /** WebDriverAgent answering `path` with `status` and `value`, and everything else as `fakeWda(session)` does. */
  function answering(path: string, status: number, value: unknown) {
    const rest = fakeWda(session);
    return (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.pathname === path) return Promise.resolve(Response.json({ value }, { status }));
      return rest.fetchFn(input, init);
    };
  }

  it('names the error WebDriverAgent gives when its refusal has no message', async () => {
    const fetchFn = answering('/session/s1/elements', 500, { error: 'unknown error' });
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn, clock: fakeClock() });
    await expect(client.typeText('a')).rejects.toThrow('WebDriverAgent refused POST /session/s1/elements (500): unknown error');
  });

  it('says "no message" when the refusal carries neither a message nor an error', async () => {
    const fetchFn = answering('/session/s1/elements', 500, null);
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn, clock: fakeClock() });
    await expect(client.typeText('a')).rejects.toThrow('WebDriverAgent refused POST /session/s1/elements (500): no message');
  });

  it('reads an element id given under the W3C key', async () => {
    const wda = fakeWda({
      ...session,
      'POST /session/s1/elements': () => [{ 'element-6066-11e4-a52e-4f735466cecf': 'w3c-1' }],
      'POST /session/s1/element/w3c-1/click': () => null,
    });
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock: fakeClock() });
    expect(await client.tapFirstShown(['Done'])).toBe('Done');
    expect(wda.calls.at(-1)?.path).toBe('/session/s1/element/w3c-1/click');
  });

  it('fails naming it when WebDriverAgent lists an element with no id', async () => {
    const wda = fakeWda({ ...session, 'POST /session/s1/elements': () => [{}] });
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock: fakeClock() });
    await expect(client.typeText('a')).rejects.toThrow('WebDriverAgent listed an element with no id: {}');
  });
});

describe('call log (shyden-labs/playwright-devices#55)', () => {
  // Round 51885507603's Duo paused 63 s mid far tap with nothing in WebDriverAgent's log or the page's touches to
  // say which side held it. Each call's time, kept in the round, says whether WebDriverAgent did.
  /** A clock that moves `ms` forward while each `elements` call is out. */
  function slowElements(ms: number) {
    let t = 0;
    const clock: WdaClock = { now: () => t, sleep: (wait: number) => Promise.resolve(void (t += wait)) };
    const wda = fakeWda({
      ...session,
      'POST /session/s1/elements': () => ((t += ms), [{ ELEMENT: 'kb' }]),
      'POST /session/s1/wda/keys': () => null,
    });
    return { clock, wda };
  }

  it('writes each call with how long WebDriverAgent took to answer it', async () => {
    const { clock, wda } = slowElements(1200);
    const lines: string[] = [];
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock, log: (line) => lines.push(line) });

    await client.pressKey('Enter');

    expect(lines).toContain('POST /session/s1/elements answered 200 after 1200 ms');
    expect(lines).toContain('POST /session/s1/wda/keys answered 200 after 0 ms');
  });

  it('writes a call that got no answer, naming it and how long it waited', async () => {
    const lines: string[] = [];
    const wda = fakeWda({ ...session, 'POST /session/s1/elements': () => [{ ELEMENT: 'kb' }] });
    const fetchFn: typeof fetch = (input, init) =>
      input instanceof URL && input.pathname.endsWith('/wda/keys') ? Promise.reject(new Error('socket hang up')) : wda.fetchFn(input, init);
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn, clock: fakeClock(), log: (line) => lines.push(line) });

    await expect(client.pressKey('Enter')).rejects.toThrow('socket hang up');

    expect(lines).toContain('POST /session/s1/wda/keys got no answer after 0 ms: Error: socket hang up');
  });
});

describe('restartApp (shyden-labs/playwright-devices#252)', () => {
  it('ends the app, then launches it again, naming its bundle id each time', async () => {
    const wda = fakeWda({ ...session, 'POST /session/s1/wda/apps/terminate': () => true, 'POST /session/s1/wda/apps/launch': () => null });
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock: fakeClock() });

    await client.restartApp('com.apple.mobilesafari');

    expect(wda.calls.slice(2)).toEqual([
      { method: 'POST', path: '/session/s1/wda/apps/terminate', body: { bundleId: 'com.apple.mobilesafari' } },
      { method: 'POST', path: '/session/s1/wda/apps/launch', body: { bundleId: 'com.apple.mobilesafari' } },
    ]);
  });

  it('does not launch the app when WebDriverAgent refuses to end it, and names the refusal', async () => {
    const wda = fakeWda({
      ...session,
      'POST /session/s1/wda/apps/terminate': () => refusal('app not running'),
      'POST /session/s1/wda/apps/launch': () => null,
    });
    const client = await connectWda({ url: 'http://127.0.0.1:8100', fetchFn: wda.fetchFn, clock: fakeClock() });

    await expect(client.restartApp('com.apple.mobilesafari')).rejects.toThrow(
      'WebDriverAgent refused POST /session/s1/wda/apps/terminate (404): app not running',
    );
    expect(wda.calls.map((c) => c.path)).not.toContain('/session/s1/wda/apps/launch');
  });
});
