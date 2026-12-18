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
