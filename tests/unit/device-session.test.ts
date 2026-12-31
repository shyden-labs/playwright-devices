import type { Page } from '@playwright/test';
import { PNG } from 'pngjs';
import { describe, expect, it } from 'vitest';
import { androidSession, iosSession, touchesSeen, withNamedSteps } from '../../src/devices/device-session.ts';
import { PHOTO_GRID_IMAGE } from '../../src/devices/ios-native.ts';
import { visibility } from '../../src/devices/ios-tabs.ts';
import type { Place } from '../../src/devices/real-input-page.ts';

/**
 * A screenshot of the stand-in's 400 by 800 point window, drawn at a quarter scale (100 by 200 pixels, small enough
 * for a unit test's second), showing the magenta marker at the given box in points (marker-in-shot.ts).
 */
function markerShot(box = { x: 0, y: 0, width: 100, height: 100 }): Buffer {
  const shot = new PNG({ width: 100, height: 200 });
  for (let y = box.y / 4; y < (box.y + box.height) / 4; y += 1) {
    for (let x = box.x / 4; x < (box.x + box.width) / 4; x += 1) shot.data.set([255, 0, 255, 255], (y * 100 + x) * 4);
  }
  return PNG.sync.write(shot);
}

/** A WebDriverAgent stand-in recording each step; `shown` is what the screen lists. */
function fakeWda(shown: string[] = []) {
  const steps: string[] = [];
  return {
    steps,
    tapFirstShown: (labels: string[]) => {
      const hit = labels.find((label) => shown.includes(label)) ?? labels[0] ?? '';
      steps.push(`tap ${hit}`);
      return Promise.resolve(hit);
    },
    tapIfShown: (labels: string[]) => {
      const hit = labels.find((label) => shown.includes(label));
      steps.push(hit === undefined ? `look for ${labels.join(', ')}` : `tap ${hit}`);
      return Promise.resolve(hit);
    },
    waitGone: (predicate: string) => {
      steps.push(`wait until gone: ${predicate}`);
      return Promise.resolve();
    },
    tapCellIcon: (name: string) => {
      steps.push(`tap the icon of ${name}`);
      return Promise.resolve();
    },
    tapTopLeftOf: (predicate: string) => {
      steps.push(`tap top-left of ${predicate}`);
      return Promise.resolve();
    },
    dismissSafariBanners: () => Promise.resolve([]),
    tapAt: () => Promise.resolve(),
    typeText: () => Promise.resolve(),
    pressKey: () => Promise.resolve(),
    rectOf: () => Promise.resolve({ x: 0, y: 0, width: 100, height: 100 }),
    windowSize: () => Promise.resolve({ width: 400, height: 800 }),
    swipe: (from: { x: number; y: number }, to: { x: number; y: number }) => {
      steps.push(`swipe ${from.x},${from.y} -> ${to.x},${to.y}`);
      return Promise.resolve();
    },
    showTab: (title: string) => {
      steps.push(`show tab ${title}`);
      return Promise.resolve();
    },
    screenshot: () => Promise.resolve(Buffer.from('ios screen')),
    source: () => Promise.resolve('<ios screen/>'),
    close: () => {
      steps.push('close');
      return Promise.resolve();
    },
  };
}

/** A page in front, whose popups Playwright would tell. */
const page = { on: () => page, evaluate: () => Promise.resolve('visible') } as unknown as Page;

/** Safari through the debug proxy with one tab, the test's own; `others` are tabs the test opened, recorded as they close. */
function fakeSafari(others: string[] = [], steps: string[] = []) {
  let listed = ['first', ...others];
  return {
    tab: { webSocketDebuggerUrl: 'first' },
    safari: {
      list: () => Promise.resolve(listed.map((webSocketDebuggerUrl) => ({ webSocketDebuggerUrl }))),
      connect: ({ webSocketDebuggerUrl: name }: { webSocketDebuggerUrl: string }) =>
        Promise.resolve({
          page: {
            evaluate: () => {
              steps.push(`close tab ${name}`);
              listed = listed.filter((each) => each !== name);
              return Promise.resolve();
            },
          } as unknown as Page,
          release: () => Promise.resolve(),
        }),
    },
  };
}
const file = { folder: 'WebDriverAgentRunner-Runner', label: 'device-journey' };

describe('iosSession', () => {
  it('names the iPhone when a test asks it for another page width (shyden-labs/playwright-devices#121)', async () => {
    const shown = { on: () => shown, evaluate: () => Promise.resolve({ width: 393, height: 700 }) } as unknown as Page;
    const session = iosSession({ page: shown, wda: fakeWda([]), baseURL: 'http://mac.local:4321', file, ...fakeSafari() });

    await expect(session.page.setViewportSize({ width: 320, height: 640 })).rejects.toThrow(
      'cannot run on the iPhone: a real phone keeps its own width, 393 CSS pixels here',
    );
  });

  it('refuses forced colours, which the real iPhone ignores (shyden-labs/playwright-devices#120)', async () => {
    const asked: object[] = [];
    const shown = {
      on: () => shown,
      emulateMedia: (options: object) => (asked.push(options), Promise.resolve()),
    } as unknown as Page;
    const session = iosSession({ page: shown, wda: fakeWda([]), baseURL: 'http://mac.local:4321', file, ...fakeSafari() });

    await expect(session.page.emulateMedia({ forcedColors: 'active' })).rejects.toThrow(
      'page.emulateMedia({"forcedColors":"active"}) cannot run on the iPhone: it ignores forcedColors "active"',
    );
    expect(asked).toEqual([]);
  });

  it('routes each native step through WebDriverAgent', async () => {
    const wda = fakeWda(['Choose File', 'Browse', 'On My iPhone']);
    const session = iosSession({ page, wda, baseURL: 'http://mac.local:4321', file, ...fakeSafari() });

    await session.nativeChoose('Green');
    await session.nativeChooseFile();
    await session.nativeChoosePhoto();
    await session.fingerScroll();

    expect(wda.steps).toEqual([
      'tap Green',
      'tap Choose File',
      'tap Browse',
      'tap On My iPhone',
      `tap the icon of ${file.folder}`,
      `tap the icon of ${file.label}`,
      `wait until gone: type == 'XCUIElementTypeCell' AND label BEGINSWITH '${file.label}, '`,
      'tap Photo Library',
      `tap top-left of ${PHOTO_GRID_IMAGE}`,
      'tap Done',
      `wait until gone: ${PHOTO_GRID_IMAGE}`,
      'swipe 200,360 -> 200,120',
    ]);
  });

  it('never taps in the 65 points under the status bar, where Safari presses nothing (shyden-labs/playwright-devices#215)', async () => {
    const wda = { ...fakeWda(), screenshot: () => Promise.resolve(markerShot()) };
    const place: Place = { box: { x: 0, y: 1, width: 40, height: 20 }, centreY: 11, view: { left: 0, top: 0, width: 400, height: 300 } };
    const button = { toString: () => 'the button', evaluate: () => Promise.resolve(place) };
    const topPage = {
      on: () => topPage,
      isClosed: () => false,
      // The marker is drawn at the page's top left, and the stand-in above finds it at the screen's. What shows of
      // the page is read as JSON text (screen-marker.ts whatShows, shyden-labs/playwright-devices#161).
      evaluate: (read: unknown) => {
        if (read === visibility) return Promise.resolve('visible');
        if ((read as { name?: string }).name === 'whatShows') return Promise.resolve('[400,300,0,0,400,300,1]');
        return Promise.resolve({ cssLeft: 0, cssTop: 0, width: 400, height: 300 });
      },
      getByRole: () => button,
    } as unknown as Page;
    const session = iosSession({ page: topPage, wda, baseURL: 'http://mac.local:4321', file, ...fakeSafari() });

    await expect(session.page.getByRole('button').tap()).rejects.toThrow('under the status bar (the top 65 points of the screen)');
    expect(wda.steps).toEqual(['swipe 200,75 -> 200,225']);
  });

  it("aims by where the screenshot shows the marker, not where WebDriverAgent's tree lists it, 21 pt off on the real Air (shyden-labs/playwright-devices#228)", async () => {
    const taps: string[] = [];
    const wda = {
      ...fakeWda(),
      rectOf: () => Promise.resolve({ x: 0, y: 89, width: 100, height: 100 }),
      screenshot: () => Promise.resolve(markerShot({ x: 0, y: 68, width: 100, height: 100 })),
      tapAt: (point: { x: number; y: number }) => {
        taps.push(`tap ${point.x},${point.y}`);
        return Promise.reject(new Error('tapped'));
      },
    };
    const place: Place = { box: { x: 0, y: 100, width: 40, height: 20 }, centreY: 110, view: { left: 0, top: 0, width: 400, height: 300 } };
    const button = { toString: () => 'the button', evaluate: () => Promise.resolve(place), evaluateHandle: () => Promise.resolve({}) };
    const topPage = {
      on: () => topPage,
      isClosed: () => false,
      evaluate: (read: unknown) => {
        if (read === visibility) return Promise.resolve('visible');
        if ((read as { name?: string }).name === 'whatShows') return Promise.resolve('[400,300,0,0,400,300,1]');
        if ((read as { name?: string }).name === 'pageAt') return Promise.resolve('[0,0,400,300,0,0,400,300,1]');
        return Promise.resolve({ cssLeft: 0, cssTop: 0, width: 400, height: 300 });
      },
      getByRole: () => button,
    } as unknown as Page;
    const session = iosSession({ page: topPage, wda, baseURL: 'http://mac.local:4321', file, ...fakeSafari() });

    await expect(session.page.getByRole('button').tap()).rejects.toThrow('tapped');
    expect(taps).toEqual(['tap 20,178']);
  });

  it('close shuts a picker left open, then ends the WebDriverAgent session', async () => {
    const wda = fakeWda(['Cancel']);
    await iosSession({ page, wda, baseURL: 'http://mac.local:4321', file, ...fakeSafari() }).close();
    expect(wda.steps).toEqual(['tap Cancel', 'look for Done', 'close']);
  });

  it('close ends the WebDriverAgent session even when closing the picker fails, and reports that failure', async () => {
    const wda = fakeWda();
    wda.tapIfShown = () => Promise.reject(new Error('WebDriverAgent went away'));
    await expect(iosSession({ page, wda, baseURL: 'http://mac.local:4321', file, ...fakeSafari() }).close()).rejects.toThrow(
      'WebDriverAgent went away',
    );
    expect(wda.steps).toEqual(['close']);
  });

  it('refuses input on a tab behind another before touching anything (shyden-labs/playwright-devices#158)', async () => {
    const wda = fakeWda();
    const behind = { url: () => '/home', evaluate: () => Promise.resolve('hidden') } as unknown as Page;
    const session = iosSession({ page: behind, wda, baseURL: 'http://mac.local:4321', file, ...fakeSafari() });
    await expect(session.page.mouse.click(10, 20)).rejects.toThrow('cannot touch /home: its tab is behind another');
    await expect(session.page.keyboard.type('a')).rejects.toThrow('cannot touch /home: its tab is behind another');
    expect(wda.steps).toEqual([]);
  });

  it('close closes every tab the test opened, then ends the WebDriverAgent session (shyden-labs/playwright-devices#158)', async () => {
    const wda = fakeWda();
    await iosSession({ page, wda, baseURL: 'http://mac.local:4321', file, ...fakeSafari(['second'], wda.steps) }).close();
    expect(wda.steps.slice(-2)).toEqual(['close tab second', 'close']);
  });

  it("clears Safari's banners once, before anything of a tap is read (shyden-labs/playwright-devices#161, shyden-labs/playwright-devices#170)", async () => {
    const steps: string[] = [];
    const wda = {
      ...fakeWda(),
      dismissSafariBanners: () => Promise.resolve(void steps.push('clear banners')).then(() => []),
      tapAt: () => Promise.resolve(void steps.push('tap')),
      screenshot: () => Promise.resolve(markerShot()),
    };
    const shownPage = {
      evaluate: (run: () => unknown) => {
        if (run.name === 'visibility') return Promise.resolve('visible');
        steps.push('read page');
        return Promise.resolve({ width: 400, height: 800, cssLeft: 0, cssTop: 0 });
      },
      isClosed: () => false,
    } as unknown as Page;
    const session = iosSession({ page: shownPage, wda, baseURL: 'http://mac.local:4321', file, ...fakeSafari() });

    await session.page.mouse.click(10, 20);

    // What shows, the marker drawn, where the page is before and after the marker's read (unchanged: one read is
    // enough), what shows once it settled (the kept map's key), the marker removed.
    expect(steps).toEqual(['clear banners', 'read page', 'read page', 'read page', 'read page', 'read page', 'read page', 'tap']);
  });

  it('screenshots the device through WebDriverAgent', async () => {
    const session = iosSession({ page, wda: fakeWda(), baseURL: 'http://mac.local:4321', file, ...fakeSafari() });
    expect(await session.screenshot()).toEqual(Buffer.from('ios screen'));
  });

  it("describes the device's screen through WebDriverAgent, for a failure's evidence", async () => {
    const session = iosSession({ page, wda: fakeWda(), baseURL: 'http://mac.local:4321', file, ...fakeSafari() });
    expect(await session.screenSource()).toBe('<ios screen/>');
  });

  it('answers no further failure evidence: WebDriverAgent keeps its own log', async () => {
    const session = iosSession({ page, wda: fakeWda(), baseURL: 'http://mac.local:4321', file, ...fakeSafari() });
    expect(await session.moreEvidence()).toEqual([]);
  });

  it('gives the test a page stand-in, not the real page', () => {
    const session = iosSession({ page, wda: fakeWda(), baseURL: 'http://mac.local:4321', file, ...fakeSafari() });
    expect(session.page).not.toBe(page);
  });
});

/** An adb stand-in: the screen lists `shown`, the size is 1080x2400; every call is recorded. */
function fakeAdb(shown: string[] = []) {
  const calls: string[] = [];
  const adb = (args: string[]) => {
    const call = args.join(' ');
    calls.push(call);
    if (call.startsWith('exec-out uiautomator dump')) {
      // An entry "desc:<d>" is a node with no text, described as <d> (a photo in Google's picker).
      const nodes = shown.map((entry, i) => {
        const [text, desc] = entry.startsWith('desc:') ? ['', entry.slice('desc:'.length)] : [entry, ''];
        return `<node text="${text}" content-desc="${desc}" bounds="[0,${i * 100}][100,${i * 100 + 100}]" />`;
      });
      return Promise.resolve(`<hierarchy>${nodes.join('')}</hierarchy>`);
    }
    if (call === 'shell wm size') return Promise.resolve('Physical size: 1080x2400\n');
    if (call.startsWith('logcat -d')) return Promise.resolve('am_crash: com.android.chrome\n');
    if (call === 'shell dumpsys activity top') return Promise.resolve('  View Hierarchy:\n');
    if (call === 'exec-out screencap -p | base64') return Promise.resolve(Buffer.from('android screen').toString('base64'));
    return Promise.resolve('');
  };
  return { adb, calls, kept: () => calls.filter((c) => !c.startsWith('exec-out uiautomator dump')) };
}

const files = { document: '/repo/fixtures/device-journey.txt', photo: '/repo/fixtures/device-journey.png' };
const BROADCAST = 'shell am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d file://';

describe('androidSession', () => {
  it('names the Android phone when a test asks it for another page width (shyden-labs/playwright-devices#121)', async () => {
    const shown = { on: () => shown, evaluate: () => Promise.resolve({ width: 412, height: 800 }) } as unknown as Page;
    const session = await androidSession({ page: shown, adb: fakeAdb().adb, baseURL: 'http://127.0.0.1:4321', files });

    await expect(session.page.setViewportSize({ width: 320, height: 640 })).rejects.toThrow(
      'cannot run on the Android phone: a real phone keeps its own width, 412 CSS pixels here',
    );
  });

  it('hands forced colours to Playwright, which reach the page on both Android routes (shyden-labs/playwright-devices#120)', async () => {
    const asked: object[] = [];
    const shown = {
      on: () => shown,
      emulateMedia: (options: object) => (asked.push(options), Promise.resolve()),
    } as unknown as Page;
    const session = await androidSession({ page: shown, adb: fakeAdb().adb, baseURL: 'http://127.0.0.1:4321', files });

    await session.page.emulateMedia({ forcedColors: 'active' });

    expect(asked).toEqual([{ forcedColors: 'active' }]);
  });

  it('stages the document in Downloads and the photo in Pictures before the test, so the pickers list them', async () => {
    const device = fakeAdb();
    await androidSession({ page, adb: device.adb, baseURL: 'http://127.0.0.1:4321', files });
    expect(device.kept()).toEqual([
      'push /repo/fixtures/device-journey.txt /sdcard/Download/device-journey.txt',
      'shell touch /sdcard/Download/device-journey.txt',
      `${BROADCAST}/sdcard/Download/device-journey.txt`,
      'push /repo/fixtures/device-journey.png /sdcard/Pictures/device-journey.png',
      'shell touch /sdcard/Pictures/device-journey.png',
      `${BROADCAST}/sdcard/Pictures/device-journey.png`,
    ]);
  });

  it("lists both staged files for start's cleanup (shyden-labs/playwright-devices#73)", async () => {
    const listed: string[] = [];
    await androidSession({
      page,
      adb: fakeAdb().adb,
      baseURL: 'http://127.0.0.1:4321',
      files,
      recordStaged: (path) => {
        listed.push(path);
        return Promise.resolve();
      },
    });
    expect(listed).toEqual(['/sdcard/Download/device-journey.txt', '/sdcard/Pictures/device-journey.png']);
  });

  it('removes the staged document again when staging the photo fails, so a failed start leaves nothing on the phone (shyden-labs/playwright-devices#73)', async () => {
    const device = fakeAdb();
    const adb = (args: string[]) =>
      args[0] === 'push' && args[1] === files.photo
        ? Promise.reject(new Error('adb push failed: no space left on device'))
        : device.adb(args);

    await expect(androidSession({ page, adb, baseURL: 'http://127.0.0.1:4321', files })).rejects.toThrow('no space left on device');

    // push, touch and broadcast staged the document before the photo's push failed.
    expect(device.kept().slice(3)).toEqual([
      'shell rm -f /sdcard/Download/device-journey.txt',
      `${BROADCAST}/sdcard/Download/device-journey.txt`,
    ]);
  });

  // Emulator builds name the chooser's file browser differently (shyden-labs/playwright-devices#144):
  // the v0.4.0 check on spike_pixel9_api36_play failed on both routes at `none of "Files" showed`.
  it.each(['Media picker', 'Photos & videos'])('finds the file browser the chooser names %s, then the file', async (browser) => {
    const device = fakeAdb([browser, 'device-journey.txt']);
    const session = await androidSession({ page, adb: device.adb, baseURL: 'http://127.0.0.1:4321', files });
    const before = device.kept().length;

    await session.nativeChooseFile();

    expect(device.kept().slice(before)).toEqual(['shell input tap 50 50', 'shell input tap 50 150']);
  });

  it('routes each native step through uiautomator and adb input', async () => {
    const device = fakeAdb(['Green', 'Files', 'device-journey.txt']);
    const session = await androidSession({ page, adb: device.adb, baseURL: 'http://127.0.0.1:4321', files });
    const before = device.kept().length;

    await session.nativeChoose('Green');
    await session.nativeChooseFile();
    await session.fingerScroll();

    expect(device.kept().slice(before)).toEqual([
      'shell input tap 50 50',
      'shell input tap 50 150',
      'shell input tap 50 250',
      'shell wm size',
      'shell input swipe 540 1080 540 360 400',
    ]);
  });

  it('routes the photo step: the first photo in the picker, then Done', async () => {
    const device = fakeAdb(['desc:Photo taken on 25 Nov 2026', 'Done']);
    const session = await androidSession({ page, adb: device.adb, baseURL: 'http://127.0.0.1:4321', files });
    const before = device.kept().length;

    await session.nativeChoosePhoto();

    expect(device.kept().slice(before)).toEqual(['shell input tap 50 50', 'shell input tap 50 150']);
  });

  it("gives the test a page stand-in, so taps and keys go through Android's own input", async () => {
    const session = await androidSession({ page, adb: fakeAdb().adb, baseURL: 'http://127.0.0.1:4321', files });
    expect(session.page).not.toBe(page);
  });

  it('reads the screen afresh before input on the tab in front (shyden-labs/playwright-devices#158)', async () => {
    const device = fakeAdb();
    const shown = {
      on: () => undefined,
      evaluate: () => Promise.reject(new Error('the page was asked what shows')),
    } as unknown as Page;
    const session = await androidSession({ page: shown, adb: device.adb, baseURL: 'http://127.0.0.1:4321', files });

    // Past the check for the tab in front, the tap goes on to read the page.
    await expect(session.page.mouse.click(10, 20)).rejects.toThrow('the page was asked what shows');
  });

  it('refuses input on a tab behind the popup it opened, before touching anything, and closes the popup at the end (shyden-labs/playwright-devices#158)', async () => {
    const device = fakeAdb();
    let opened: (popup: Page) => void = () => undefined;
    const first = {
      url: () => '/home',
      on: (_event: string, listener: (popup: Page) => void) => {
        opened = listener;
      },
    } as unknown as Page;
    const popup = { on: () => undefined, isClosed: () => false, close: () => Promise.resolve(void device.calls.push('close popup')) };
    const session = await androidSession({ page: first, adb: device.adb, baseURL: 'http://127.0.0.1:4321', files });
    opened(popup as unknown as Page);

    const before = device.calls.length;
    await expect(session.page.mouse.click(10, 20)).rejects.toThrow('cannot touch /home: its tab is behind another');
    expect(device.calls).toHaveLength(before);
    await session.close();
    expect(device.calls).toContain('close popup');
  });

  it('screenshots the phone through adb', async () => {
    const session = await androidSession({ page, adb: fakeAdb().adb, baseURL: 'http://127.0.0.1:4321', files });
    expect(await session.screenshot()).toEqual(Buffer.from('android screen'));
  });

  it("answers the touches it sent and the phone's crash and event logs, for a failure's evidence", async () => {
    const session = await androidSession({ page, adb: fakeAdb(['Green']).adb, baseURL: 'http://127.0.0.1:4321', files });
    await session.nativeChoose('Green');
    expect(await session.moreEvidence()).toEqual([
      { name: 'touches sent', body: expect.stringMatching(/^\d+ ms tap at 50,50$/) as unknown },
      { name: 'device log', body: 'am_crash: com.android.chrome\n' },
      { name: 'memory killer log', body: 'am_crash: com.android.chrome\n' },
      // Chrome's own views beside uiautomator's dump: the two placed its message 168 px apart (shyden-labs/playwright-devices#249).
      { name: "Chrome's views (dumpsys activity top)", body: '  View Hierarchy:\n' },
    ]);
  });

  it("describes the phone's screen with a uiautomator dump, for a failure's evidence", async () => {
    const session = await androidSession({ page, adb: fakeAdb(['Green']).adb, baseURL: 'http://127.0.0.1:4321', files });
    expect(await session.screenSource()).toContain('text="Green"');
  });

  it('close shuts a picker left open, then removes both staged files', async () => {
    const device = fakeAdb(['Done']);
    const session = await androidSession({ page, adb: device.adb, baseURL: 'http://127.0.0.1:4321', files });
    const before = device.kept().length;

    await session.close();

    expect(device.kept().slice(before)).toEqual([
      'shell input tap 50 50',
      'shell rm -f /sdcard/Download/device-journey.txt',
      `${BROADCAST}/sdcard/Download/device-journey.txt`,
      'shell rm -f /sdcard/Pictures/device-journey.png',
      `${BROADCAST}/sdcard/Pictures/device-journey.png`,
    ]);
  });

  it('close removes the staged files even when closing the picker fails, and reports that failure', async () => {
    const device = fakeAdb();
    let screenReadable = true;
    const adb = (args: string[]) =>
      !screenReadable && args[1] === 'uiautomator' ? Promise.reject(new Error('device offline')) : device.adb(args);
    const session = await androidSession({ page, adb, baseURL: 'http://127.0.0.1:4321', files });
    screenReadable = false;

    await expect(session.close()).rejects.toThrow('device offline');
    expect(device.calls.filter((c) => c.startsWith('shell rm -f'))).toHaveLength(2);
  });
});

describe('withNamedSteps', () => {
  it("runs each native step inside a step named for it, so a slow stage's report shows which native step took the time", async () => {
    const wda = fakeWda(['Choose File', 'Browse', 'On My iPhone']);
    const named: string[] = [];
    const session = withNamedSteps(
      iosSession({ page, wda, baseURL: 'http://mac.local:4321', file, ...fakeSafari() }),
      async (name, body) => {
        named.push(`start ${name}`);
        await body();
        named.push(`end ${name}`);
      },
    );

    await session.nativeChoose('Green');
    await session.nativeChooseFile();
    await session.nativeChoosePhoto();
    await session.fingerScroll();

    expect(named).toEqual([
      'start native: choose "Green"',
      'end native: choose "Green"',
      'start native: choose a file',
      'end native: choose a file',
      'start native: choose a photo',
      'end native: choose a photo',
      'start native: finger scroll',
      'end native: finger scroll',
    ]);
    expect(wda.steps).toHaveLength(12);
  });

  it('keeps the page, screenshot and close as they are', () => {
    const wda = fakeWda();
    const session = iosSession({ page, wda, baseURL: 'http://mac.local:4321', file, ...fakeSafari() });
    const stepped = withNamedSteps(session, (_name, body) => body());
    expect(stepped.page).toBe(session.page);
    expect(stepped.screenshot).toBe(session.screenshot);
    expect(stepped.close).toBe(session.close);
  });
});

describe('touchesSeen', () => {
  it('reads the touches a page recorded as window.touchesSeen, in the page', () => {
    expect(touchesSeen({ touchesSeen: ['touch at 1,2'] })).toEqual(['touch at 1,2']);
  });

  it('answers none where the page records no touches', () => {
    expect(touchesSeen({})).toEqual([]);
  });
});
