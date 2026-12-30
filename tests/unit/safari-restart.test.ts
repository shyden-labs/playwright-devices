import { afterEach, describe, expect, it, vi } from 'vitest';
import { REAL_EFFECTS } from '../../src/devices/phone-effects.ts';
import { restartSafari, type RestartableWda } from '../../src/devices/safari-restart.ts';
import type { WdaClock } from '../../src/devices/wda-client.ts';

const WDA = 'http://127.0.0.1:8100';
const PROXY = 'http://127.0.0.1:9222';

/** A clock that only moves when the restart sleeps. */
function fakeClock(): WdaClock & { t: number } {
  const clock = {
    t: 0,
    now: () => clock.t,
    sleep: (ms: number) => {
      clock.t += ms;
      return Promise.resolve();
    },
  };
  return clock;
}

/** A WebDriverAgent client and a debug proxy that list `tabs[n]` the nth time they are asked. */
function fakes(tabs: object[][] = [[{ webSocketDebuggerUrl: 'ws://tab' }]], restart: () => Promise<void> = () => Promise.resolve()) {
  const calls: string[] = [];
  const wda: RestartableWda = {
    restartApp: (bundleId) => (calls.push(`restart ${bundleId}`), restart()),
    close: () => (calls.push('close session'), Promise.resolve()),
  };
  let asked = 0;
  const options = {
    connect: (url: string) => (calls.push(`connect ${url}`), Promise.resolve(wda)),
    fetchFn: (url: string) => {
      calls.push(`list ${url}`);
      const listed = tabs[Math.min(asked, tabs.length - 1)] ?? [];
      asked += 1;
      return Promise.resolve({ json: () => Promise.resolve(listed) });
    },
    clock: fakeClock(),
  };
  return { calls, options };
}

describe('restartSafari (shyden-labs/playwright-devices#252)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("restarts Safari through WebDriverAgent, closes that session, then waits for the debug proxy's tab", async () => {
    const { calls, options } = fakes();

    await restartSafari(WDA, PROXY, options);

    expect(calls).toEqual([`connect ${WDA}`, 'restart com.apple.mobilesafari', 'close session', `list ${PROXY}/json`]);
  });

  it('asks the proxy again until it lists a tab, so the next test connects to the new one', async () => {
    const { calls, options } = fakes([[], [], [{ webSocketDebuggerUrl: 'ws://new-tab' }]]);

    await restartSafari(WDA, PROXY, options);

    expect(calls.filter((call) => call.startsWith('list'))).toHaveLength(3);
    expect(options.clock.t).toBe(200);
  });

  it('fails at 10 s naming the proxy when it never lists a tab after the restart', async () => {
    const { calls, options } = fakes([[]]);

    await expect(restartSafari(WDA, PROXY, options)).rejects.toThrow(
      `the debug proxy at ${PROXY} listed no Safari tab within 10000 ms of restarting Safari`,
    );
    expect(options.clock.t).toBe(10_000);
    expect(calls.filter((call) => call.startsWith('list')).length).toBeGreaterThan(1);
  });

  it("closes WebDriverAgent's session when the restart is refused, reports the refusal and never asks the proxy", async () => {
    const { calls, options } = fakes(undefined, () => Promise.reject(new Error('WebDriverAgent refused the launch')));

    await expect(restartSafari(WDA, PROXY, options)).rejects.toThrow('WebDriverAgent refused the launch');
    expect(calls).toEqual([`connect ${WDA}`, 'restart com.apple.mobilesafari', 'close session']);
  });

  it('is the real effect the phone connection calls, through the real WebDriverAgent client and fetch', async () => {
    const paths: string[] = [];
    vi.stubGlobal('fetch', (input: string | URL, init?: RequestInit) => {
      const url = new URL(input);
      paths.push(`${init?.method ?? 'GET'} ${url.host}${url.pathname}`);
      if (url.pathname === '/session') return Promise.resolve(Response.json({ value: { sessionId: 's1' } }));
      if (url.pathname === '/json') return Promise.resolve(Response.json([{ webSocketDebuggerUrl: 'ws://tab' }]));
      return Promise.resolve(Response.json({ value: null }));
    });

    await REAL_EFFECTS.restartSafari(WDA, PROXY);

    expect(paths).toEqual([
      'POST 127.0.0.1:8100/session',
      'POST 127.0.0.1:8100/session/s1/appium/settings',
      'POST 127.0.0.1:8100/session/s1/wda/apps/terminate',
      'POST 127.0.0.1:8100/session/s1/wda/apps/launch',
      'DELETE 127.0.0.1:8100/session/s1',
      'GET 127.0.0.1:9222/json',
    ]);
  });
});
