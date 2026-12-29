import { describe, expect, it } from 'vitest';
import { dumpCacheRemover } from '../../src/devices/android-native.ts';

/** An adb stand-in recording each call. */
function fakeAdb() {
  const calls: string[] = [];
  const adb = (args: string[]) => {
    calls.push(args.join(' '));
    return Promise.resolve('');
  };
  return { adb, calls };
}

describe('dumpCacheRemover (shyden-labs/playwright-devices#73)', () => {
  // Measured on the OPPO CPH2653, 2026-11-29 07:31 WIB: one bare `uiautomator dump` created
  // /data/local/tmp/dalvik-cache (an empty arm64 folder, 7 KB), which no one removed. At 07:45 a Ctrl-C'd run left
  // it, so the next run found it already there. It is a cache Android's runtime makes for tools started from adb's
  // shell, nothing of the phone owner's, so every run removes it when it ends, whoever left it.
  it('touches nothing at the start, and removes the folder the screen dumps create when the run ends', async () => {
    const { adb, calls } = fakeAdb();
    const remove = await dumpCacheRemover(adb);
    expect(calls).toEqual([]);
    await remove();
    expect(calls).toEqual(['shell rm -rf /data/local/tmp/dalvik-cache']);
  });
});

describe('dumpCacheRemover when adb loses the device (shyden-labs/playwright-devices#250)', () => {
  // Measured, devices-sim round 52424709910, pixel_9 emulator: the clean-up failed with only
  // `adb shell rm -rf /data/local/tmp/dalvik-cache failed: adb: device offline`, so nothing said what adb saw.
  function losingAdb(state: () => Promise<string>, log: () => Promise<string>) {
    const calls: string[] = [];
    const adb = (args: string[]) => {
      calls.push(args.join(' '));
      if (args[0] === 'get-state') return state();
      if (args[0] === 'logcat') return log();
      return Promise.reject(new Error(`adb ${args.join(' ')} failed: adb: device offline`));
    };
    return { adb, calls };
  }

  // Only adb's and the memory killer's own lines: a real phone's full log can carry its owner's data, and the
  // failure lands in a public CI log.
  it("fails at once naming adb's state and the device's last adb and memory log lines", async () => {
    const { adb, calls } = losingAdb(
      () => Promise.resolve('offline\n'),
      () => Promise.resolve('12-29 09:00:01 I adbd: closing\n12-29 09:00:02 E adbd: lost usb\n'),
    );
    const remove = await dumpCacheRemover(adb);
    const failure = remove();
    await expect(failure).rejects.toThrow('adb shell rm -rf /data/local/tmp/dalvik-cache failed: adb: device offline');
    await expect(failure).rejects.toThrow("adb's state: offline");
    await expect(failure).rejects.toThrow('12-29 09:00:02 E adbd: lost usb');
    expect(calls).toEqual([
      'shell rm -rf /data/local/tmp/dalvik-cache',
      'get-state',
      'logcat -d -b main -b system -s adbd lmkd lowmemorykiller -t 30',
    ]);
  });

  it('still names the first failure when adb can read neither the state nor the log', async () => {
    const { adb } = losingAdb(
      () => Promise.reject(new Error('adb get-state failed: error: device offline')),
      () => Promise.reject(new Error('adb logcat -d -b main -b system -s adbd lmkd lowmemorykiller -t 30 failed: error: device offline')),
    );
    const failure = (await dumpCacheRemover(adb))();
    await expect(failure).rejects.toThrow('adb shell rm -rf /data/local/tmp/dalvik-cache failed: adb: device offline');
    await expect(failure).rejects.toThrow("adb's state: unreadable (adb get-state failed: error: device offline)");
    await expect(failure).rejects.toThrow(
      "the device's log: unreadable (adb logcat -d -b main -b system -s adbd lmkd lowmemorykiller -t 30 failed: error: device offline)",
    );
  });
});
