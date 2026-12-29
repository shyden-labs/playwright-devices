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
function fakeClock(): WdaClock {
  let t = 0;
  return {
    now: () => t,
    sleep: (ms: number) => {
      t += ms;
      if (t > LONGEST_CEILING_MS) return Promise.reject(new Error(`waited past ${LONGEST_CEILING_MS} ms: a wait has no ceiling`));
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

function dumpOf(nodes: Node[]): string {
  const lines = nodes.map(
    ({ id = '', text = '', desc = '', bounds: [l, t, r, b] }) =>
      `<node text="${text}" resource-id="${id}" content-desc="${desc}" bounds="[${l},${t}][${r},${b}]" />`,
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
const FILE: Node = { text: 'device-journey.txt', bounds: [0, 400, 1080, 600] };
const PHOTO: Node = { desc: 'Photo taken on 20 Nov 2026, 10:01', bounds: [100, 500, 400, 800] };
const DONE: Node = { text: 'Done', bounds: [800, 2200, 1000, 2300] };
const CANCEL: Node = { text: 'Cancel', bounds: [0, 2200, 200, 2300] };

describe('connectAndroidScreen', () => {
  it('reads the screen with a uiautomator dump to the terminal', () => {
    expect(DUMP_COMMAND).toEqual(['exec-out', 'uiautomator', 'dump', '/dev/tty']);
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
      'nothing described "Photo taken on…" showed within 60000 ms; nothing was touched',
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
}: {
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

    expect(await screen.pageArea()).toEqual({ x: 0, y: 120, width: 1080, height: 1215 });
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
      ['a tap', (screen: AndroidScreen) => screen.tapAt({ x: 421.8, y: 1300.9 }), 'shell input tap 422 1301'],
      [
        'a drag',
        (screen: AndroidScreen) => screen.swipe({ x: 540, y: 1300 }, { x: 540, y: 600 }),
        'shell input swipe 540 1300 540 600 400',
      ],
    ])('%s under it waits until it has gone', async (_what, act, command) => {
      const device = fakeScreens([COVERED, COVERED, CLEAR]);
      const clock = fakeClock();

      await act(connectAndroidScreen({ adb: device.adb, clock }));

      expect(device.calls).toEqual([...Array<string>(3).fill('shell dumpsys activity top'), command]);
      expect(clock.now()).toBe(500);
    });

    it('with the keyboard up, it counts where Chrome slides it: above its bar, not where the listing puts it', async () => {
      // OnePlus CPH2653, 2026-12-19 (snack-kb1.log): listed at 1325, drawn at 1157 to 1314, the bar's 168 px higher.
      const overKeyboard = chromeScreen({ holder: '0,0-1080,1383', bar: '0,1194-1080,1383', message: '42,1205-1038,1362' });
      const device = fakeScreens([overKeyboard, CLEAR]);

      await connectAndroidScreen({ adb: device.adb, clock: fakeClock() }).tapAt({ x: 422, y: 1160 });

      expect(device.calls).toEqual(['shell dumpsys activity top', 'shell dumpsys activity top', 'shell input tap 422 1160']);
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

    it('a tap beside it does not wait', async () => {
      const device = fakeScreens([COVERED]);
      const clock = fakeClock();

      await connectAndroidScreen({ adb: device.adb, clock }).tapAt({ x: 421, y: 1100 });

      expect(sent(device.calls)).toEqual(['shell input tap 421 1100']);
      expect(clock.now()).toBe(0);
    });

    it('a tap under one that stays fails at 15 s, naming it, and touches nothing', async () => {
      const device = fakeScreens([COVERED]);
      const clock = fakeClock();

      await expect(connectAndroidScreen({ adb: device.adb, clock }).tapAt({ x: 421, y: 1300 })).rejects.toThrow(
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

  it('photo: the newest photo, then Done', async () => {
    const device = fakeAdb([[PHOTO], [DONE]]);
    await androidChoosePhoto(connectAndroidScreen({ adb: device.adb, clock: fakeClock() }));
    expect(device.taps()).toEqual(['shell input tap 250 650', 'shell input tap 900 2250']);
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

  it('pushes the file, has it indexed so pickers list it, and removes both on cleanup', async () => {
    const device = fakeAdb([[]]);
    const remove = await stageAndroidFile(device.adb, '/repo/fixtures/device-journey.png', '/sdcard/Pictures');

    expect(device.calls).toEqual([
      'push /repo/fixtures/device-journey.png /sdcard/Pictures/device-journey.png',
      'shell am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d file:///sdcard/Pictures/device-journey.png',
    ]);
    await remove();
    expect(device.calls.slice(2)).toEqual([
      'shell rm -f /sdcard/Pictures/device-journey.png',
      'shell am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d file:///sdcard/Pictures/device-journey.png',
    ]);
  });
});
