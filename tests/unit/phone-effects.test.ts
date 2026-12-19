import { beforeEach, describe, expect, it, vi } from 'vitest';

const execFile = vi.fn();
vi.mock('node:child_process', () => ({ execFile }));
const appendFile = vi.fn(() => Promise.resolve());
const rm = vi.fn(() => Promise.resolve());
vi.mock('node:fs/promises', () => ({ appendFile, rm }));
const webkit = { connectOverCDP: vi.fn(() => Promise.resolve('safari')) };
const chromium = { connectOverCDP: vi.fn(() => Promise.resolve('chrome')) };
const android = { devices: vi.fn(() => Promise.resolve(['phone'])) };
vi.mock('@playwright/test', () => ({ webkit, chromium, _android: android }));
const connectWda = vi.fn(() => Promise.resolve('wda'));
vi.mock('../../src/devices/wda-client.ts', () => ({ connectWda }));
const chromeStart = {
  startChromeCold: vi.fn(() => Promise.resolve('started')),
  requireChromeDebugApp: vi.fn(() => Promise.resolve()),
  stopChromeAfterPlaywright: vi.fn(() => Promise.resolve()),
  removePlaywrightDriver: vi.fn(() => Promise.resolve()),
};
vi.mock('../../src/devices/android-chrome-start.ts', () => chromeStart);
/** A socket whose connect or error the test sets off, recording whether it was closed (shyden-labs/playwright-devices#169). */
const socket = { handlers: {} as Record<string, () => void>, destroy: vi.fn(), setTimeout: vi.fn() };
const createConnection = vi.fn(() => {
  socket.handlers = {};
  const fake = {
    once: (event: string, handler: () => void) => {
      socket.handlers[event] = handler;
      return fake;
    },
    setTimeout: (ms: number, handler: () => void) => {
      socket.setTimeout(ms);
      socket.handlers.timeout = handler;
      return fake;
    },
    destroy: socket.destroy,
  };
  return fake;
});
vi.mock('node:net', () => ({ createConnection }));
/** The one-tab list's server: what it would answer, and whether it was closed (shyden-labs/playwright-devices#158). */
const listServer = { answer: undefined as string | undefined, host: '', close: vi.fn() };
const createServer = vi.fn((handle: (request: unknown, response: unknown) => void) => {
  const response = {
    setHeader: () => response,
    end: (body: string) => {
      listServer.answer = body;
    },
  };
  const server = {
    once: () => server,
    listen: (_port: number, host: string, listening: () => void) => {
      listServer.host = host;
      handle(undefined, response);
      listening();
    },
    address: () => ({ port: 4321 }),
    close: listServer.close,
  };
  return server;
});
vi.mock('node:http', () => ({ createServer }));

const { REAL_EFFECTS } = await import('../../src/devices/phone-effects.ts');

type Callback = (error: (Error & { killed?: boolean }) | null, stdout: string, stderr: string) => void;

/** execFile answering the next call with `error`, `stdout` and `stderr`. */
function answerNext(error: (Error & { killed?: boolean }) | null, stdout = '', stderr = '') {
  execFile.mockImplementationOnce((_file: string, _args: string[], _options: object, callback: Callback) => {
    callback(error, stdout, stderr);
  });
}

beforeEach(() => {
  execFile.mockReset();
});

describe('REAL_EFFECTS', () => {
  it("connects Safari and Chrome over CDP through Playwright, and lists Playwright's Android devices", async () => {
    expect(await REAL_EFFECTS.webkitOverCDP('http://127.0.0.1:9222')).toBe('safari');
    expect(webkit.connectOverCDP).toHaveBeenCalledWith('http://127.0.0.1:9222');
    expect(await REAL_EFFECTS.chromiumOverCDP('http://127.0.0.1:9230')).toBe('chrome');
    expect(chromium.connectOverCDP).toHaveBeenCalledWith('http://127.0.0.1:9230');
    expect(await REAL_EFFECTS.androidDevices()).toEqual(['phone']);
  });

  it("lists Safari's tabs from the debug proxy (shyden-labs/playwright-devices#158)", async () => {
    const listed = [{ webSocketDebuggerUrl: 'ws://first' }, { webSocketDebuggerUrl: 'ws://second' }];
    const fetched = vi.fn(() => Promise.resolve({ json: () => Promise.resolve(listed) }));
    vi.stubGlobal('fetch', fetched);
    try {
      expect(await REAL_EFFECTS.safariTabs('http://127.0.0.1:9222').list()).toEqual(listed);
      expect(fetched).toHaveBeenCalledWith(new URL('http://127.0.0.1:9222/json'));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('connects to one tab through a loopback address listing it alone, closed once connected (shyden-labs/playwright-devices#158)', async () => {
    const close = vi.fn(() => Promise.resolve());
    webkit.connectOverCDP.mockResolvedValueOnce({ contexts: () => [{ pages: () => ['the page'] }], close } as unknown as string);
    const tab = { webSocketDebuggerUrl: 'ws://second' };
    const connected = await REAL_EFFECTS.safariTabs('http://127.0.0.1:9222').connect(tab);
    expect(webkit.connectOverCDP).toHaveBeenLastCalledWith('http://127.0.0.1:4321');
    expect(JSON.parse(listServer.answer as string)).toEqual([tab]);
    expect(listServer.host).toBe('127.0.0.1');
    expect(listServer.close).toHaveBeenCalledOnce();
    expect(connected.page).toBe('the page');
    await connected.release();
    expect(close).toHaveBeenCalledOnce();
  });

  it('fails naming the tab when Playwright reaches no page there, still closing the address (shyden-labs/playwright-devices#158)', async () => {
    listServer.close.mockClear();
    webkit.connectOverCDP.mockResolvedValueOnce({ contexts: () => [] } as unknown as string);
    await expect(REAL_EFFECTS.safariTabs('http://127.0.0.1:9222').connect({ webSocketDebuggerUrl: 'ws://second' })).rejects.toThrow(
      'Playwright reached no page at ws://second',
    );
    expect(listServer.close).toHaveBeenCalledOnce();
  });

  it("says the Mac's loopback answers on a port when a connection there is accepted, and closes it (shyden-labs/playwright-devices#169)", async () => {
    socket.destroy.mockReset();
    const answer = REAL_EFFECTS.answersOnLoopback(4173);
    expect(createConnection).toHaveBeenLastCalledWith({ host: '127.0.0.1', port: 4173 });
    socket.handlers.connect?.();
    await expect(answer).resolves.toBe(true);
    expect(socket.destroy).toHaveBeenCalled();
  });

  it('says it does not when the connection is refused or does not answer within 2 s', async () => {
    const refused = REAL_EFFECTS.answersOnLoopback(4173);
    socket.handlers.error?.();
    await expect(refused).resolves.toBe(false);

    const silent = REAL_EFFECTS.answersOnLoopback(4173);
    expect(socket.setTimeout).toHaveBeenLastCalledWith(2000);
    socket.handlers.timeout?.();
    await expect(silent).resolves.toBe(false);
  });

  it('connects WebDriverAgent at the URL given', async () => {
    expect(await REAL_EFFECTS.connectWda('http://127.0.0.1:8100')).toBe('wda');
    expect(connectWda).toHaveBeenCalledWith({ url: 'http://127.0.0.1:8100' });
  });

  it('runs adb against the one serial, with a 30 s ceiling, answering its output', async () => {
    answerNext(null, 'Physical size: 1080x2400\n');
    expect(await REAL_EFFECTS.adbFor('S')(['shell', 'wm', 'size'])).toBe('Physical size: 1080x2400\n');
    expect(execFile).toHaveBeenCalledWith(
      'adb',
      ['-s', 'S', 'shell', 'wm', 'size'],
      expect.objectContaining({ timeout: 30_000 }),
      expect.any(Function),
    );
  });

  it('fails naming the adb call and its stderr', async () => {
    answerNext(new Error('exit 1'), '', 'device offline');
    await expect(REAL_EFFECTS.adbFor('S')(['shell', 'wm', 'size'])).rejects.toThrow('adb shell wm size failed: device offline');
  });

  it('says when adb was stopped at its ceiling, falling back to the error when stderr is empty', async () => {
    answerNext(Object.assign(new Error('killed'), { killed: true }));
    await expect(REAL_EFFECTS.adbFor('S')(['exec-out', 'uiautomator', 'dump'])).rejects.toThrow(
      'adb exec-out uiautomator dump failed after 30000 ms: killed',
    );
  });

  it("copies a file into the WebDriverAgent runner's Documents with devicectl", async () => {
    answerNext(null);
    await REAL_EFFECTS.copyToIphone('U', 'org.example.WebDriverAgentRunner.xctrunner', '/project/files/brief.txt');
    expect(execFile).toHaveBeenCalledWith(
      'xcrun',
      [
        'devicectl',
        'device',
        'copy',
        'to',
        '--device',
        'U',
        '--domain-type',
        'appDataContainer',
        '--domain-identifier',
        'org.example.WebDriverAgentRunner.xctrunner',
        '--source',
        '/project/files/brief.txt',
        '--destination',
        'Documents/brief.txt',
      ],
      expect.objectContaining({ timeout: 30_000 }),
      expect.any(Function),
    );
  });

  it("copies a file into a simulator's runner container with simctl", async () => {
    answerNext(null, '/sim/Containers/Data/Application/ABC\n');
    answerNext(null);
    await REAL_EFFECTS.copyToSimulator('SIM', 'org.example.WebDriverAgentRunner.xctrunner', '/project/files/brief.txt');
    expect(execFile.mock.calls.map((call) => [call[0], ...(call[1] as string[])].join(' '))).toEqual([
      'xcrun simctl get_app_container SIM org.example.WebDriverAgentRunner.xctrunner data',
      'cp /project/files/brief.txt /sim/Containers/Data/Application/ABC/Documents/brief.txt',
    ]);
  });

  it("removes the copied file from a simulator's runner container, and is quiet when it is already gone (shyden-labs/playwright-devices#73)", async () => {
    answerNext(null, '/sim/Containers/Data/Application/ABC\n');
    await REAL_EFFECTS.removeFromSimulator('SIM', 'org.example.WebDriverAgentRunner.xctrunner', '/project/files/brief.txt');
    expect(execFile.mock.calls.map((call) => [call[0], ...(call[1] as string[])].join(' '))).toEqual([
      'xcrun simctl get_app_container SIM org.example.WebDriverAgentRunner.xctrunner data',
    ]);
    expect(rm).toHaveBeenCalledWith('/sim/Containers/Data/Application/ABC/Documents/brief.txt', { force: true });
  });

  it('fails naming the file when the simulator cannot say where its runner is', async () => {
    answerNext(new Error('exit 2'), '', 'No such file or directory');
    await expect(REAL_EFFECTS.removeFromSimulator('SIM', 'r', '/project/files/brief.txt')).rejects.toThrow(
      'could not remove /project/files/brief.txt from the simulator SIM: No such file or directory',
    );
  });

  it('fails naming the file when the simulator has no such runner', async () => {
    answerNext(new Error('exit 2'), '', 'No such file or directory');
    await expect(REAL_EFFECTS.copyToSimulator('SIM', 'r', '/project/files/brief.txt')).rejects.toThrow(
      'could not put /project/files/brief.txt on the simulator SIM: No such file or directory',
    );
  });

  it('fails naming the file and devicectl’s stderr when the copy fails', async () => {
    answerNext(new Error('exit 1'), '', 'The device is locked.');
    await expect(REAL_EFFECTS.copyToIphone('U', 'r', '/project/files/brief.txt')).rejects.toThrow(
      'could not put /project/files/brief.txt on the iPhone U: The device is locked.',
    );
  });

  it('starts, checks and stops Chrome through the Chrome-start helpers', async () => {
    const adb = vi.fn();
    expect(await REAL_EFFECTS.startChrome(adb, 9230)).toBe('started');
    expect(chromeStart.startChromeCold).toHaveBeenCalledWith({ adb, port: 9230 });
    await REAL_EFFECTS.requireChromeDebugApp(adb);
    expect(chromeStart.requireChromeDebugApp).toHaveBeenCalledWith(adb);
    await REAL_EFFECTS.stopChromeAfterPlaywright(adb);
    expect(chromeStart.stopChromeAfterPlaywright).toHaveBeenCalledWith(adb);
    await REAL_EFFECTS.removePlaywrightDriver(adb);
    expect(chromeStart.removePlaywrightDriver).toHaveBeenCalledWith(adb);
  });

  it('appends a line to a file through Node', async () => {
    await REAL_EFFECTS.appendLine('/wda/list.txt', '/sdcard/Download/brief.txt');
    expect(appendFile).toHaveBeenCalledWith('/wda/list.txt', '/sdcard/Download/brief.txt\n', 'utf8');
  });

  it("watches the screen dumps' folder through the phone's own adb (shyden-labs/playwright-devices#73)", async () => {
    const adb = vi.fn(() => Promise.resolve(''));
    const remove = await REAL_EFFECTS.dumpCacheRemover(adb);
    await remove();
    expect(adb).toHaveBeenCalledWith(['shell', 'rm', '-rf', '/data/local/tmp/dalvik-cache']);
  });
});
