import { describe, expect, it } from 'vitest';
import {
  DUMP_COMMAND,
  androidChooseFile,
  androidChooseOption,
  androidChoosePhoto,
  androidClosePicker,
  connectAndroidScreen,
  stageAndroidFile,
  type AndroidScreen,
} from '../../src/devices/android-native.ts';
import type { WdaClock } from '../../src/devices/wda-client.ts';

/** No wait here is longer than this, so a fake clock past it means a wait without a ceiling. */
const LONGEST_CEILING_MS = 60_000;

/** A clock that only moves when the code sleeps. */
function fakeClock(longest = LONGEST_CEILING_MS): WdaClock {
  let t = 0;
  return {
    now: () => t,
    sleep: (ms: number) => {
      t += ms;
      if (t > longest) return Promise.reject(new Error(`waited past ${longest} ms: a wait has no ceiling`));
      return Promise.resolve();
    },
  };
}

/** One node a dump lists. */
interface Node {
  id?: string;
  text?: string;
  desc?: string;
  bounds: [number, number, number, number];
}

/** Escapes as uiautomator does: Photos & videos is dumped as Photos &amp; videos. */
const xml = (text: string) => text.replaceAll('&', '&amp;');

function dumpOf(nodes: Node[]): string {
  const lines = nodes.map(
    ({ id = '', text = '', desc = '', bounds: [l, t, r, b] }) =>
      `<node text="${xml(text)}" resource-id="${id}" content-desc="${xml(desc)}" bounds="[${l},${t}][${r},${b}]" />`,
  );
  return `<hierarchy rotation="0">${lines.join('')}</hierarchy>UI hierchary dumped to: /dev/tty`;
}

/** An adb stand-in: each dump answers the screen for that look (the last one repeats); every call is recorded. */
function fakeAdb(screens: Node[][]) {
  const calls: string[] = [];
  let looks = 0;
  const adb = (args: string[]) => {
    calls.push(args.join(' '));
    if (args.join(' ') === DUMP_COMMAND.join(' ')) {
      const screen = screens[Math.min(looks, screens.length - 1)] ?? [];
      looks += 1;
      return Promise.resolve(dumpOf(screen));
    }
    return Promise.resolve('');
  };
  return { adb, calls, taps: () => calls.filter((call) => call.startsWith('shell input tap')) };
}

const GREEN: Node = { text: 'Green', bounds: [100, 900, 980, 1040] };
const FILES: Node = { text: 'Files', bounds: [0, 2000, 200, 2100] };
const MEDIA_PICKER: Node = { text: 'Media picker', bounds: [0, 1600, 1080, 1700] };
const PHOTOS_AND_VIDEOS: Node = { text: 'Photos & videos', bounds: [0, 1800, 1080, 1900] };
const WHILE_USING: Node = { text: 'While using the app', bounds: [134, 1178, 945, 1322] };
const FILE: Node = { text: 'device-journey.txt', bounds: [0, 400, 1080, 600] };
const PHOTO: Node = { desc: 'Photo taken on 20 Nov 2026, 10:01', bounds: [100, 500, 400, 800] };
const DONE: Node = { text: 'Done', bounds: [800, 2200, 1000, 2300] };
const CANCEL: Node = { text: 'Cancel', bounds: [0, 2200, 200, 2300] };

describe('connectAndroidScreen', () => {
  it('reads every window on the screen with a uiautomator dump to the terminal', () => {
    // Round 16 (run 45005023346): the pixel_tablet showed Chrome's open Colour list, yet a plain
    // dump had no "Green"; the list is its own window, which only --windows reads.
    expect(DUMP_COMMAND).toEqual(['exec-out', 'uiautomator', 'dump', '--windows', '/dev/tty']);
  });

  it('tapFirstShown touches the centre of the first listed text with adb input tap, and answers it', async () => {
    const device = fakeAdb([[GREEN, DONE]]);
    const screen = connectAndroidScreen({ adb: device.adb, clock: fakeClock() });

    expect(await screen.tapFirstShown(['Blue', 'Green'])).toBe('Green');
    expect(device.taps()).toEqual(['shell input tap 540 970']);
  });

  it('tapFirstShown keeps looking while a slow picker opens', async () => {
    const device = fakeAdb([[], [], [], [GREEN]]);
    const clock = fakeClock();
    const screen = connectAndroidScreen({ adb: device.adb, clock });

    expect(await screen.tapFirstShown(['Green'])).toBe('Green');
    expect(clock.now()).toBeGreaterThan(0);
  });

  it('tapFirstShown fails at 60 s naming every text, and touches nothing', async () => {
    const device = fakeAdb([[]]);
    const clock = fakeClock();
    const screen = connectAndroidScreen({ adb: device.adb, clock });

    await expect(screen.tapFirstShown(['Files', 'Browse'])).rejects.toThrow(
      'none of "Files", "Browse" showed within 60000 ms; nothing was touched',
    );
    expect(clock.now()).toBe(60_000);
    expect(device.taps()).toEqual([]);
  });

  it('tapIfShown looks once, without waiting', async () => {
    const device = fakeAdb([[DONE]]);
    const clock = fakeClock();
    const screen = connectAndroidScreen({ adb: device.adb, clock });

    expect(await screen.tapIfShown(['Cancel'])).toBeUndefined();
    expect(await screen.tapIfShown(['Done'])).toBe('Done');
    expect(clock.now()).toBe(0);
    expect(device.taps()).toEqual(['shell input tap 900 2250']);
  });

  it('tapFirstDescribed waits for a node whose description starts with the prefix, and touches it', async () => {
    const device = fakeAdb([[], [PHOTO]]);
    const screen = connectAndroidScreen({ adb: device.adb, clock: fakeClock() });

    await screen.tapFirstDescribed('Photo taken on');
    expect(device.taps()).toEqual(['shell input tap 250 650']);
  });

  it('tapFirstDescribed fails at 60 s naming the prefix', async () => {
    const device = fakeAdb([[]]);
    const screen = connectAndroidScreen({ adb: device.adb, clock: fakeClock() });

    await expect(screen.tapFirstDescribed('Photo taken on')).rejects.toThrow(
      'nothing described "Photo taken on…" showed and held still within 60000 ms; nothing was touched',
    );
  });
});

/** The launcher behind Chrome, as `dumpsys activity top` lists it first; its own views must not count. */
const LAUNCHER = `TASK 1: com.android.launcher
  ACTIVITY com.android.launcher/.Launcher e697427 pid=4965 userId=0
    Local Activity e697427 State:
        mHasWindowFocus=false
    View Hierarchy:
      com.android.internal.policy.DecorView{1 V.ED..... R....... 0,0-1080,2376 alpha=1.0 viewInfo = }[Launcher]
`;

const launcherOnTop = () => LAUNCHER.replace('mHasWindowFocus=false', 'mHasWindowFocus=true');

/** Chrome's part of `dumpsys activity top`, cut down from the OnePlus CPH2653's (2026-12-19, shyden-labs/playwright-devices#161). */
function chromeScreen({
  holder,
  bar,
  barContents = '0,21-1080,189',
  barShown = true,
  focused = true,
  message,
  toolbar,
  bottomBar,
  bottomBarShown = true,
}: {
  /** Chrome's toolbar view (control_container), as its box inside the frame. */
  toolbar?: string;
  /** Chrome's bottom toolbar (bottom_app_bar_container), as its box inside the frame. */
  bottomBar?: string;
  bottomBarShown?: boolean;
  holder?: string;
  bar?: string;
  barContents?: string;
  barShown?: boolean;
  focused?: boolean;
  message?: string;
}) {
  const lines = [
    'TASK 2: com.android.chrome',
    '  ACTIVITY com.android.chrome/com.google.android.apps.chrome.Main 3d4000d pid=26035 userId=0',
    '    Local Activity 3d4000d State:',
    `        mHasWindowFocus=${String(focused)}`,
    '    View Hierarchy:',
    '      com.android.internal.policy.DecorView{86d39ef V.ED..... R....... 0,0-1080,2376 alpha=1.0 viewInfo = }[Main]',
    '        android.view.ViewStub{568ec6f G.E...... ......I. 0,0-0,0 #10201ff android:id/action_mode_bar_stub alpha=1.0 viewInfo = }',
    '        android.widget.FrameLayout{f92568 V.E...... ........ 0,120-1080,2260 alpha=1.0 viewInfo = }',
  ];
  if (toolbar !== undefined) {
    lines.push(
      `          android.widget.FrameLayout{7a1c2e0 V.E...... ........ ${toolbar} #7f0102b1 app:id/control_container alpha=1.0 viewInfo = }`,
    );
  }
  if (holder !== undefined) {
    lines.push(
      `          org.chromium.CompositorViewHolder{ff52056 V.E...... ........ ${holder} #7f010336 app:id/compositor_view_holder aid=1073741825 alpha=1.0 viewInfo = }`,
    );
  }
  if (bar !== undefined) {
    lines.push(
      `          org.chromium.KeyboardAccessoryView{90436de ${barShown ? 'V' : 'G'}FE...... ......ID ${bar} #7f01073e app:id/keyboard_accessory alpha=1.0 viewInfo = }`,
      `            android.widget.LinearLayout{5051254 V.E...... ......ID ${barContents} #7f010052 app:id/accessory_bar_contents alpha=1.0 viewInfo = }`,
    );
  }
  if (bottomBar !== undefined) {
    lines.push(
      `          org.chromium.chrome.browser.toolbar.bottom.ScrollingBottomViewResourceFrameLayout{7e8869e ${bottomBarShown ? 'V' : 'G'}.E...... ........ ${bottomBar} #7f010219 app:id/bottom_app_bar_container alpha=1.0 viewInfo = }`,
    );
  }
  if (message !== undefined) {
    lines.push(
      `          android.widget.LinearLayout{d263c1e VFE...C.. ........ ${message} #7f010d2e app:id/snackbar alpha=1.0 viewInfo = }`,
    );
  }
  return `${LAUNCHER}${lines.join('\n')}\n`;
}

describe('real input on Android', () => {
  /** The screen's activities as `dumpsys activity top` lists them, and an adb answering each look in turn. */
  function fakeScreens(screens: string[]) {
    const calls: string[] = [];
    const adb = (args: string[]) => {
      calls.push(args.join(' '));
      return Promise.resolve(screens[Math.min(calls.length, screens.length) - 1] as string);
    };
    return { calls, adb };
  }

  it('pageArea answers where Chrome draws the page, each box counted from the one around it, read afresh from the screen', async () => {
    const device = fakeScreens([launcherOnTop(), chromeScreen({ holder: '0,0-1080,2140' })]);
    const screen = connectAndroidScreen({ adb: device.adb, clock: fakeClock() });

    expect(await screen.pageArea()).toEqual({ x: 0, y: 120, width: 1080, height: 2140 });
    expect(device.calls).toEqual(['shell dumpsys activity top', 'shell dumpsys activity top']);
  });

  it("pageArea ends the page at the top of Chrome's bar above the keyboard (shyden-labs/playwright-devices#77)", async () => {
    // Measured on the OnePlus CPH2653, 2026-12-19 (top-keyboard.txt): the page area reached 1503 while the bar's
    // contents began at 1335, the same as uiautomator's dump of the same moment.
    const device = fakeScreens([chromeScreen({ holder: '0,0-1080,1383', bar: '0,1194-1080,1383' })]);
    const screen = connectAndroidScreen({ adb: device.adb, clock: fakeClock() });
    // The accessory view above the bar's contents (1314) takes touches there, as on the pixel_tablet emulator.
    expect(await screen.pageArea()).toEqual({
      x: 0,
      y: 120,
      width: 1080,
      height: 1215,
      coveredFrom: 1314,
      bar: { x: 0, y: 1335, width: 1080, height: 168 },
      whole: { x: 0, y: 120, width: 1080, height: 1383 },
    });
  });

  describe("coverAt names Chrome's bar above the keyboard over the points it covers (shyden-labs/playwright-devices#240)", () => {
    // pixel_tablet emulator, Chrome 159, round 52424709910: the page's Email field lay at 727 to 813 with the bar
    // covering from 720, and the tap sent to 770 never reached the page.
    async function screenWithBar() {
      const device = fakeScreens([chromeScreen({ holder: '0,0-1080,1383', bar: '0,1194-1080,1383' })]);
      const screen = connectAndroidScreen({ adb: device.adb, clock: fakeClock() });
      await screen.pageArea();
      return screen;
    }

    it('from where it starts covering', async () => {
      const screen = await screenWithBar();
      expect(await screen.coverAt({ x: 540, y: 1314 })).toBe("Chrome's bar above the keyboard");
    });

    it('not just above it', async () => {
      const screen = await screenWithBar();
      expect(await screen.coverAt({ x: 540, y: 1313 })).toBeUndefined();
    });

    it('nowhere while no bar shows', async () => {
      const device = fakeScreens([chromeScreen({ holder: '0,0-1080,2140' })]);
      const screen = connectAndroidScreen({ adb: device.adb, clock: fakeClock() });
      await screen.pageArea();
      expect(await screen.coverAt({ x: 540, y: 2000 })).toBeUndefined();
    });

    it('nowhere before the page area was read', async () => {
      const device = fakeScreens([chromeScreen({ holder: '0,0-1080,1383', bar: '0,1194-1080,1383' })]);
      const screen = connectAndroidScreen({ adb: device.adb, clock: fakeClock() });
      expect(await screen.coverAt({ x: 540, y: 1314 })).toBeUndefined();
      expect(device.calls).toEqual([]);
    });
  });

  describe("Chrome's bottom toolbar covers the page from its top (shyden-labs/playwright-devices#279)", () => {
    // pixel_9 emulator, round 52697361080: the Colour tap at screen y 2216 landed on the toolbar's New tab button;
    // dumpsys listed the frame at y 142, the page area 0,0-1080,2282 and the toolbar 0,2051-1080,2282 (screen y 2193).
    const WITH_TOOLBAR = chromeScreen({ holder: '0,0-1080,2140', bottomBar: '0,1931-1080,2140' });

    it('pageArea answers coveredFrom at its top and its box, when it shows inside the area', async () => {
      const screen = connectAndroidScreen({ adb: fakeScreens([WITH_TOOLBAR]).adb, clock: fakeClock() });
      expect(await screen.pageArea()).toEqual({
        x: 0,
        y: 120,
        width: 1080,
        height: 2140,
        coveredFrom: 2051,
        bottomBar: { x: 0, y: 2051, width: 1080, height: 209 },
      });
    });

    it.each([
      ['hidden', chromeScreen({ holder: '0,0-1080,2140', bottomBar: '0,1931-1080,2140', bottomBarShown: false })],
      ["listed at the area's bottom edge", chromeScreen({ holder: '0,0-1080,2140', bottomBar: '0,2140-1080,2349' })],
      ['listed above the area', chromeScreen({ holder: '0,100-1080,2140', bottomBar: '0,0-1080,100' })],
    ])('pageArea counts nothing of it when it is %s', async (_where, listing) => {
      const screen = connectAndroidScreen({ adb: fakeScreens([listing]).adb, clock: fakeClock() });
      const area = await screen.pageArea();
      expect(area.coveredFrom).toBeUndefined();
      expect(area.bottomBar).toBeUndefined();
    });

    it('pageArea answers the smaller coveredFrom when the keyboard bar shows too', async () => {
      const listing = chromeScreen({ holder: '0,0-1080,1383', bar: '0,1194-1080,1383', bottomBar: '0,1100-1080,1383' });
      const screen = connectAndroidScreen({ adb: fakeScreens([listing]).adb, clock: fakeClock() });
      expect((await screen.pageArea()).coveredFrom).toBe(1220);
    });

    it("pageArea keeps the keyboard bar's coveredFrom when the toolbar starts below it", async () => {
      const listing = chromeScreen({ holder: '0,0-1080,1383', bar: '0,1194-1080,1383', bottomBar: '0,1200-1080,1383' });
      const screen = connectAndroidScreen({ adb: fakeScreens([listing]).adb, clock: fakeClock() });
      expect((await screen.pageArea()).coveredFrom).toBe(1314);
    });

    it.each([
      ['at its top', 2051, "Chrome's bottom toolbar"],
      ['below its top', 2216, "Chrome's bottom toolbar"],
      ['just above it', 2050, undefined],
    ])('coverAt names it %s', async (_where, y, cover) => {
      const screen = connectAndroidScreen({ adb: fakeScreens([WITH_TOOLBAR]).adb, clock: fakeClock() });
      await screen.pageArea();
      expect(await screen.coverAt({ x: 391, y })).toBe(cover);
    });

    it('coverAt still names the keyboard bar over its own part when the toolbar starts below it', async () => {
      const listing = chromeScreen({ holder: '0,0-1080,1383', bar: '0,1194-1080,1383', bottomBar: '0,1200-1080,1383' });
      const screen = connectAndroidScreen({ adb: fakeScreens([listing]).adb, clock: fakeClock() });
      await screen.pageArea();
      expect(await screen.coverAt({ x: 540, y: 1314 })).toBe("Chrome's bar above the keyboard");
    });
  });

  it("pageArea answers the keyboard bar's own box beside the page area, so each aim's notes show where it was (shyden-labs/playwright-devices#240)", async () => {
    // pixel_tablet emulator, Chrome 159, round 52314748189: with the keyboard up the page's viewport ended 64 px
    // below the bar's top, where Chrome 133 had ended it; the notes held only the area, not the bar.
    const device = fakeScreens([chromeScreen({ holder: '0,0-1080,1383', bar: '0,1194-1080,1383' })]);
    const screen = connectAndroidScreen({ adb: device.adb, clock: fakeClock() });
    expect((await screen.pageArea()).bar).toEqual({ x: 0, y: 1335, width: 1080, height: 168 });
  });

  it("pageArea answers Chrome's whole page view beside the area cut at the bar, so each aim's notes show where Chrome's own view ends (shyden-labs/playwright-devices#240)", async () => {
    // Round 52383540334, pixel_tablet, Chrome 159: with the bar up the page's viewport ran 64 px below the bar's top,
    // which the area cut at the bar cannot show; the OnePlus (shyden-labs/playwright-devices#77) ended it at the bar.
    const device = fakeScreens([chromeScreen({ holder: '0,0-1080,1383', bar: '0,1194-1080,1383' })]);
    const screen = connectAndroidScreen({ adb: device.adb, clock: fakeClock() });
    expect((await screen.pageArea()).whole).toEqual({ x: 0, y: 120, width: 1080, height: 1383 });
  });

  it("pageArea answers Chrome's toolbar box beside the area cut at the bar, so each aim's notes show where the toolbar ends (shyden-labs/playwright-devices#240)", async () => {
    // Round 52394956351, pixel_tablet, Chrome 159: the whole page view's bottom (864) did not explain the 64 px miss;
    // the toolbar's bottom is the next lead, and the notes did not hold it.
    const device = fakeScreens([chromeScreen({ toolbar: '0,0-1080,240', holder: '0,0-1080,1383', bar: '0,1194-1080,1383' })]);
    const screen = connectAndroidScreen({ adb: device.adb, clock: fakeClock() });
    expect((await screen.pageArea()).toolbar).toEqual({ x: 0, y: 120, width: 1080, height: 240 });
  });

  it("pageArea answers Chrome's toolbar box when no keyboard bar shows, so the no-keyboard aims can be compared (shyden-labs/playwright-devices#240)", async () => {
    const device = fakeScreens([chromeScreen({ toolbar: '0,0-1080,240', holder: '0,240-1080,2140' })]);
    const screen = connectAndroidScreen({ adb: device.adb, clock: fakeClock() });
    expect(await screen.pageArea()).toEqual({
      x: 0,
      y: 360,
      width: 1080,
      height: 1900,
      toolbar: { x: 0, y: 120, width: 1080, height: 240 },
    });
  });

  it("pageArea says nothing covers the page above the bar when the bar's view starts where its contents do", async () => {
    const device = fakeScreens([chromeScreen({ holder: '0,0-1080,1383', bar: '0,1194-1080,1383', barContents: '0,0-1080,189' })]);
    const screen = connectAndroidScreen({ adb: device.adb, clock: fakeClock() });
    expect(await screen.pageArea()).toEqual({
      x: 0,
      y: 120,
      width: 1080,
      height: 1194,
      bar: { x: 0, y: 1314, width: 1080, height: 189 },
      whole: { x: 0, y: 120, width: 1080, height: 1383 },
    });
  });

  it('pageArea does not count the bar Chrome keeps listed, inside a hidden box, once the keyboard has closed (shyden-labs/playwright-devices#161)', async () => {
    const device = fakeScreens([chromeScreen({ holder: '0,0-1080,2140', bar: '0,1194-1080,1383', barShown: false })]);
    const screen = connectAndroidScreen({ adb: device.adb, clock: fakeClock() });

    expect(await screen.pageArea()).toEqual({ x: 0, y: 120, width: 1080, height: 2140 });
  });

  it.each([
    ['at its bottom edge', 2119],
    ['below it', 2300],
    ['at its top', -21],
    ['above it', -100],
  ])('pageArea keeps the whole page area when the bar is listed %s', async (_where, barTop) => {
    const device = fakeScreens([chromeScreen({ holder: '0,0-1080,2140', bar: `0,${barTop}-1080,${barTop + 189}` })]);
    const screen = connectAndroidScreen({ adb: device.adb, clock: fakeClock() });

    expect(await screen.pageArea()).toEqual({ x: 0, y: 120, width: 1080, height: 2140 });
  });

  it.each([
    ['Chrome is not on the screen', launcherOnTop()],
    ['something covers Chrome, such as the notification shade', chromeScreen({ holder: '0,0-1080,2140', focused: false })],
    ['Chrome lists no page area', chromeScreen({})],
  ])('pageArea fails at 5 s when %s', async (_why, listing) => {
    const clock = fakeClock();
    const screen = connectAndroidScreen({ adb: fakeScreens([listing]).adb, clock });

    await expect(screen.pageArea()).rejects.toThrow("Chrome's page area (compositor_view_holder) was not on the screen within 5000 ms");
    expect(clock.now()).toBe(5_000);
  });

  describe("while a message of Chrome's own covers the page (shyden-labs/playwright-devices#161)", () => {
    // OnePlus CPH2653, 2026-12-19: "Chrome is loading flags from a command-line file" covered the bottom of the page
    // for 8 s of every cold start, and a tap on the field under it never reached the page.
    const COVERED = chromeScreen({ holder: '0,0-1080,1383', message: '42,1057-1038,1214' });
    const CLEAR = chromeScreen({ holder: '0,0-1080,1383' });
    const sent = (calls: string[]) => calls.filter((call) => call.startsWith('shell input'));

    it.each([
      ['a point', (screen: AndroidScreen) => screen.clearAt({ x: 421.8, y: 1300.9 }), []],
      [
        'a drag',
        (screen: AndroidScreen) => screen.swipe({ x: 540, y: 1300 }, { x: 540, y: 600 }),
        ['shell input swipe 540 1300 540 600 400'],
      ],
    ])('%s under it waits until it has gone', async (_what, act, commands) => {
      const device = fakeScreens([COVERED, COVERED, CLEAR]);
      const clock = fakeClock();

      await act(connectAndroidScreen({ adb: device.adb, clock }));

      expect(device.calls).toEqual([...Array<string>(3).fill('shell dumpsys activity top'), ...commands]);
      expect(clock.now()).toBe(500);
    });

    it('with the keyboard up, it counts where Chrome slides it: above its bar, not where the listing puts it', async () => {
      // OnePlus CPH2653, 2026-12-19 (snack-kb1.log): listed at 1325, drawn at 1157 to 1314, the bar's 168 px higher.
      const overKeyboard = chromeScreen({ holder: '0,0-1080,1383', bar: '0,1194-1080,1383', message: '42,1205-1038,1362' });
      const device = fakeScreens([overKeyboard, CLEAR]);

      await connectAndroidScreen({ adb: device.adb, clock: fakeClock() }).clearAt({ x: 422, y: 1160 });

      expect(device.calls).toEqual(['shell dumpsys activity top', 'shell dumpsys activity top']);
    });

    it("with the keyboard up, a drag waits while it sits on the top of Chrome's bar, on a tablet as on the phone (shyden-labs/playwright-devices#249)", async () => {
      // pixel_tablet emulator, devices-sim round 52577678253: listed at 651, drawn at 587 to 720 (screenshot and
      // uiautomator), its bottom at the top of the bar's view; the bar's contents are 128 px tall there, not the 64 it moved.
      const overKeyboard = chromeScreen({
        holder: '0,0-2560,816',
        bar: '0,600-2560,744',
        barContents: '0,16-2560,144',
        message: '800,531-1760,664',
      });
      const device = fakeScreens([overKeyboard, CLEAR]);

      await connectAndroidScreen({ adb: device.adb, clock: fakeClock() }).swipe({ x: 1280, y: 662 }, { x: 1280, y: 382 });

      expect(device.calls).toEqual(['shell dumpsys activity top', 'shell dumpsys activity top', 'shell input swipe 1280 662 1280 382 400']);
    });

    it('a point beside it does not wait', async () => {
      const device = fakeScreens([COVERED]);
      const clock = fakeClock();

      await connectAndroidScreen({ adb: device.adb, clock }).clearAt({ x: 421, y: 1100 });

      expect(device.calls).toEqual(['shell dumpsys activity top']);
      expect(clock.now()).toBe(0);
    });

    it('a point under one that stays fails at 15 s, naming it, and touches nothing', async () => {
      const device = fakeScreens([COVERED]);
      const clock = fakeClock();

      await expect(connectAndroidScreen({ adb: device.adb, clock }).clearAt({ x: 421, y: 1300 })).rejects.toThrow(
        "a message of Chrome's own still covered the point (421, 1300) after 15000 ms; nothing was touched",
      );

      expect(sent(device.calls)).toEqual([]);
      expect(clock.now()).toBe(15_000);
    });
  });

  it('tapAt touches the point, rounded to whole pixels', async () => {
    const device = fakeAdb([[]]);
    await connectAndroidScreen({ adb: device.adb, clock: fakeClock() }).tapAt({ x: 131.6, y: 367.4 });
    expect(device.taps()).toEqual(['shell input tap 132 367']);
  });

  it('touchesSent lists every tap and drag sent, in order, with when and where, so a failure shows where a touch landed', async () => {
    const device = fakeAdb([[], [GREEN]]);
    const clock = fakeClock();
    const screen = connectAndroidScreen({ adb: device.adb, clock });
    await screen.tapAt({ x: 131.6, y: 367.4 });
    await clock.sleep(250);
    await screen.swipe({ x: 640.4, y: 668.6 }, { x: 640, y: 356 });
    await screen.tapFirstShown(['Green']);
    expect(screen.touchesSent()).toEqual(['0 ms tap at 132,367', '250 ms drag from 640,669 to 640,356', '500 ms tap at 540,970']);
  });

  it('touchesSent answers a copy: what the caller does with it cannot change the record', async () => {
    const screen = connectAndroidScreen({ adb: fakeAdb([[]]).adb, clock: fakeClock() });
    await screen.tapAt({ x: 1, y: 2 });
    screen.touchesSent().push('not sent');
    expect(screen.touchesSent()).toEqual(['0 ms tap at 1,2']);
  });

  it('lists typing among the touches sent, with when and how many characters, never the text (it may be a password)', async () => {
    // pixel_tablet emulator, run 45037655845: "Ana" arrived as "AAna"; when it was typed was not recorded.
    // The record goes into evidence files, so it names the count only (shyden-labs/playwright-devices#262).
    const device = fakeAdb([[]]);
    const screen = connectAndroidScreen({ adb: device.adb, clock: fakeClock() });
    await screen.typeText('hunter2');
    expect(screen.touchesSent()).toEqual(['0 ms type 7 characters']);
    expect(screen.touchesSent().join('\n')).not.toContain('hunter2');
  });

  it('lists a note among the touches sent, with when', async () => {
    const device = fakeAdb([[]]);
    const screen = connectAndroidScreen({ adb: device.adb, clock: fakeClock() });
    screen.note('aim at box');
    await screen.tapAt({ x: 1, y: 2 });
    expect(screen.touchesSent()).toEqual(['0 ms aim at box', '0 ms tap at 1,2']);
  });

  it('memoryLog reads what the low-memory killer and the activity manager logged, once, without waiting', async () => {
    // pixel_tablet emulator, run 45027508984: Chrome, the keyboard, Play Store and Wellbeing died within
    // 0.5 s of a Play services update; the crash and event logs cannot say whether memory ran out.
    const device = fakeAdb([[]]);
    await connectAndroidScreen({ adb: device.adb, clock: fakeClock() }).memoryLog();
    expect(device.calls).toEqual(['logcat -d -b main -b system -s lmkd lowmemorykiller ActivityManager -t 2000']);
  });

  it("chromeViews reads Chrome's own view listing once, without waiting, for a failure's evidence", async () => {
    // pixel_9 emulator, round 52424709910: uiautomator's dump and Chrome's listing may place its message apart.
    const device = fakeAdb([[]]);
    await connectAndroidScreen({ adb: device.adb, clock: fakeClock() }).chromeViews();
    expect(device.calls).toEqual(['shell dumpsys activity top']);
  });

  it("deviceLog reads the phone's crash and event logs once, without waiting, to show why an app left the screen", async () => {
    const device = fakeAdb([[]]);
    await connectAndroidScreen({ adb: device.adb, clock: fakeClock() }).deviceLog();
    expect(device.calls).toEqual(['logcat -d -b crash -b events -t 2000']);
  });

  it("typeText sends the text through the phone's shell quoted, with spaces as %s", async () => {
    const device = fakeAdb([[]]);
    await connectAndroidScreen({ adb: device.adb, clock: fakeClock() }).typeText("Ana's tea & toast");
    expect(device.calls).toEqual(["shell input text 'Ana'\\''s%stea%s&%stoast'"]);
  });

  it("pressKey sends Enter and Escape as the phone's own key events (shyden-labs/playwright-devices#67)", async () => {
    const device = fakeAdb([[]]);
    const screen = connectAndroidScreen({ adb: device.adb, clock: fakeClock() });
    await screen.pressKey('Enter');
    await screen.pressKey('Escape');
    expect(device.calls).toEqual(['shell input keyevent KEYCODE_ENTER', 'shell input keyevent KEYCODE_ESCAPE']);
  });

  it('swipe drags one finger between the points over 400 ms, rounded to whole pixels, as the measured scroll did', async () => {
    const device = fakeAdb([[]]);
    await connectAndroidScreen({ adb: device.adb, clock: fakeClock() }).swipe({ x: 640.4, y: 668.6 }, { x: 640, y: 356 });
    expect(device.calls).toEqual(['shell dumpsys activity top', 'shell input swipe 640 669 640 356 400']);
  });

  it("pressKey sends Space as the phone's own key event and a letter through its input service (shyden-labs/playwright-devices#104)", async () => {
    const device = fakeAdb([[]]);
    const screen = connectAndroidScreen({ adb: device.adb, clock: fakeClock() });
    await screen.pressKey('Space');
    await screen.pressKey(' ');
    await screen.pressKey('a');
    await screen.pressKey('Z');
    expect(device.calls).toEqual([
      'shell input keyevent KEYCODE_SPACE',
      'shell input keyevent KEYCODE_SPACE',
      "shell input text 'a'",
      "shell input text 'Z'",
    ]);
  });

  it("pressKey refuses Tab, which the phone's keyboard has no key for, naming it and the phone and sending nothing", async () => {
    const device = fakeAdb([[]]);
    await expect(connectAndroidScreen({ adb: device.adb, clock: fakeClock() }).pressKey('Tab')).rejects.toThrow(
      'the Android phone has no Tab key: its on-screen keyboard has none; move focus by a real tap instead',
    );
    expect(device.calls).toEqual([]);
  });

  it('pressKey refuses a key it has no key event for, naming it and sending nothing', async () => {
    const device = fakeAdb([[]]);
    await expect(connectAndroidScreen({ adb: device.adb, clock: fakeClock() }).pressKey('F5')).rejects.toThrow(
      'no key event routed for "F5" on Android; keys routed: Enter, Escape, Space, a single letter',
    );
    expect(device.calls).toEqual([]);
  });

  it('typeText refuses what adb input cannot type, sending nothing and naming where, never the text (shyden-labs/playwright-devices#262)', async () => {
    const device = fakeAdb([[]]);
    const screen = connectAndroidScreen({ adb: device.adb, clock: fakeClock() });
    const notAscii = screen.typeText('pässword');
    await expect(notAscii).rejects.toThrow('adb input text types printable ASCII only; character 2 of 8 is not, so nothing was typed');
    await expect(notAscii).rejects.not.toThrow('pässword');
    const percentS = screen.typeText('hunter%s2');
    await expect(percentS).rejects.toThrow('adb input text reads %s as a space; characters 7 and 8 of 9 are %s, so nothing was typed');
    await expect(percentS).rejects.not.toThrow('hunter');
    expect(device.calls).toEqual([]);
  });
});

describe('screenshot', () => {
  it('answers the screen as PNG bytes, sent base64 so adb’s text output keeps them whole', async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    const calls: string[] = [];
    const adb = (args: string[]) => {
      calls.push(args.join(' '));
      return Promise.resolve(`${png.toString('base64')}\n`);
    };
    expect(await connectAndroidScreen({ adb, clock: fakeClock() }).screenshot()).toEqual(png);
    expect(calls).toEqual(['exec-out screencap -p | base64']);
  });
});

describe('source', () => {
  it('answers the whole uiautomator dump of the screen', async () => {
    const device = fakeAdb([[FILES]]);
    const dump = await connectAndroidScreen({ adb: device.adb, clock: fakeClock() }).source();
    expect(dump).toContain('text="Files"');
    expect(device.calls).toEqual([DUMP_COMMAND.join(' ')]);
  });
});

describe('the steps a person takes on Android', () => {
  it('<select>: touches the option in Chrome’s native list', async () => {
    const device = fakeAdb([[GREEN]]);
    await androidChooseOption(connectAndroidScreen({ adb: device.adb, clock: fakeClock() }), 'Green');
    expect(device.taps()).toEqual(['shell input tap 540 970']);
  });

  it('file: Files, then the file', async () => {
    const device = fakeAdb([[FILES], [FILE]]);
    await androidChooseFile(connectAndroidScreen({ adb: device.adb, clock: fakeClock() }), 'device-journey.txt');
    expect(device.taps()).toEqual(['shell input tap 100 2050', 'shell input tap 540 500']);
  });

  it('file: Media picker, where the chooser names its file browser so, then the file', async () => {
    // pixel_9 emulator, round 16 (run 45005023346): the chooser offered Camcorder, Camera and Media picker,
    // no Files; round 17 (run 45007095925) measured Media picker opening the file browser (Recent files).
    const device = fakeAdb([[MEDIA_PICKER], [FILE]]);
    await androidChooseFile(connectAndroidScreen({ adb: device.adb, clock: fakeClock() }), 'device-journey.txt');
    expect(device.taps()).toEqual(['shell input tap 540 1650', 'shell input tap 540 500']);
  });

  it('file: Photos & videos when the chooser names the file browser that way, then the file', async () => {
    // pixel_9 emulator, run 45027508984: once Android's photo picker took file choosing (cdp route), the
    // chooser offered Camera, Camcorder and Photos & videos; Photos & videos opened the same Recent browser.
    const device = fakeAdb([[PHOTOS_AND_VIDEOS], [FILE]]);
    await androidChooseFile(connectAndroidScreen({ adb: device.adb, clock: fakeClock() }), 'device-journey.txt');
    expect(device.taps()).toEqual(['shell input tap 540 1850', 'shell input tap 540 500']);
  });

  it("file: answers a fresh phone's camera prompt While using the app, then Files, then the file", async () => {
    // pixel_9 emulator, run 44993134413: Chrome asked to take pictures before its chooser showed. Run
    // 44995686112 answered Only this time, and Chrome was gone behind the chooser: Android withdraws a
    // one-time permission, ending the app, once it leaves the screen.
    const device = fakeAdb([[WHILE_USING], [FILES], [FILE]]);
    await androidChooseFile(connectAndroidScreen({ adb: device.adb, clock: fakeClock() }), 'device-journey.txt');
    expect(device.taps()).toEqual(['shell input tap 540 1250', 'shell input tap 100 2050', 'shell input tap 540 500']);
  });

  it('photo: the newest photo, then Done', async () => {
    const device = fakeAdb([[PHOTO], [PHOTO], [DONE]]);
    await androidChoosePhoto(connectAndroidScreen({ adb: device.adb, clock: fakeClock() }));
    expect(device.taps()).toEqual(['shell input tap 250 650', 'shell input tap 900 2250']);
  });

  it('photo: waits for the photo to stop moving before touching it', async () => {
    // pixel_9 emulator, run 45035234085: the tap went to 179,1063 as the picker's sheet opened; a banner
    // ("Chrome will only have access to the photos you select") then pushed the photo to 1232-1590.
    const moving: Node = { ...PHOTO, bounds: [100, 900, 400, 1200] };
    const device = fakeAdb([[PHOTO], [moving], [moving], [DONE]]);
    await androidChoosePhoto(connectAndroidScreen({ adb: device.adb, clock: fakeClock() }));
    expect(device.taps()).toEqual(['shell input tap 250 1050', 'shell input tap 900 2250']);
  });

  it('photo: the newest photo alone when the picker closes on the tap, with no Done to wait for', async () => {
    // pixel_9 emulator, run 45027508984: the page had 18.png, the picker was gone, and waiting for Done failed.
    const device = fakeAdb([[PHOTO], [PHOTO], []]);
    await androidChoosePhoto(connectAndroidScreen({ adb: device.adb, clock: fakeClock() }));
    expect(device.taps()).toEqual(['shell input tap 250 650']);
    // Two looks agree where the photo is, and one finds the picker gone: no wait for Done.
    expect(device.calls.filter((call) => call.startsWith('exec-out uiautomator'))).toHaveLength(3);
  });

  it('photo: waits while the picker is still open without Done, then Done', async () => {
    const device = fakeAdb([[PHOTO], [PHOTO], [PHOTO, DONE]]);
    await androidChoosePhoto(connectAndroidScreen({ adb: device.adb, clock: fakeClock() }));
    expect(device.taps()).toEqual(['shell input tap 250 650', 'shell input tap 900 2250']);
  });

  it('photo: fails at the ceiling naming Done when the picker stays open and Done never shows', async () => {
    const device = fakeAdb([[PHOTO]]);
    // One poll goes on seeing the photo hold still before the 60 s wait for Done starts.
    const clock = fakeClock(LONGEST_CEILING_MS + 1_000);
    await expect(androidChoosePhoto(connectAndroidScreen({ adb: device.adb, clock }))).rejects.toThrow(
      'the photo picker neither closed nor showed "Done" within 60000 ms',
    );
    expect(device.taps()).toEqual(['shell input tap 250 650']);
  });

  it('teardown: Cancel, then Done, whichever shows, without waiting', async () => {
    const device = fakeAdb([[CANCEL, DONE]]);
    const clock = fakeClock();
    await androidClosePicker(connectAndroidScreen({ adb: device.adb, clock }));
    expect(device.taps()).toEqual(['shell input tap 100 2250', 'shell input tap 900 2250']);
    expect(clock.now()).toBe(0);
  });
});

describe('stageAndroidFile', () => {
  it("lists the path for start's cleanup before it pushes the file, so even a run killed mid-push is cleaned (shyden-labs/playwright-devices#73)", async () => {
    const device = fakeAdb([[]]);
    const listed: string[] = [];
    const adb = (args: string[]) => {
      if (args[0] === 'push') listed.push(`pushed after ${listed.length} listed`);
      return device.adb(args);
    };
    await stageAndroidFile(adb, '/repo/fixtures/device-journey.png', '/sdcard/Pictures', (path) => {
      listed.push(path);
      return Promise.resolve();
    });
    expect(listed).toEqual(['/sdcard/Pictures/device-journey.png', 'pushed after 1 listed']);
  });

  it('pushes the file, dates it now, has it indexed so pickers list it, and removes both on cleanup', async () => {
    // OnePlus, 2026-11-24 23:53: adb push kept the checkout's 3-day-old time, the Files picker's Recent list
    // showed newer files only, and "device-journey.txt" never showed; with the time set to now the journey passed.
    const device = fakeAdb([[]]);
    const remove = await stageAndroidFile(device.adb, '/repo/fixtures/device-journey.png', '/sdcard/Pictures');

    expect(device.calls).toEqual([
      'push /repo/fixtures/device-journey.png /sdcard/Pictures/device-journey.png',
      'shell touch /sdcard/Pictures/device-journey.png',
      'shell am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d file:///sdcard/Pictures/device-journey.png',
    ]);
    await remove();
    expect(device.calls.slice(3)).toEqual([
      'shell rm -f /sdcard/Pictures/device-journey.png',
      'shell am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d file:///sdcard/Pictures/device-journey.png',
    ]);
  });
});
