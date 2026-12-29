/**
 * The time one far tap on a small target may take (shyden-labs/playwright-devices#161). Shyden, 2026-12-26: 5 s on
 * every phone; 2026-12-27: on real phones only, as simulators and emulators on shared CI runners are 2 to 3 times
 * slower (iPhone simulators 7.3 to 8.8 s against 2.8 to 4.3 s on the iPhone Air, measured).
 */
export const FAR_TAP_LIMIT_MS = 5000;

/** adb names an emulator `emulator-<console port>` (Android developer docs, "Android Debug Bridge"). */
const EMULATOR_SERIAL = /^emulator-\d+$/;

const notHeld = (what: string) => ({
  reason: `the 5 s far-tap limit holds on real phones only; this is ${what} (shyden-labs/playwright-devices#161)`,
});

/** The limit for this run, or why it does not apply, read from what the journey's launcher sets. */
export function farTapLimit(env: NodeJS.ProcessEnv): { limitMs: number } | { reason: string } {
  switch (env.PLAYWRIGHT_DEVICES_TARGET) {
    case 'iphone':
      return env.IOS_SIMULATOR === '1' ? notHeld('an iPhone simulator') : { limitMs: FAR_TAP_LIMIT_MS };
    case 'android': {
      const serial = env.ANDROID_SERIAL;
      if (serial === undefined || serial === '') throw new Error('an Android run names its phone in ANDROID_SERIAL; it is not set');
      return EMULATOR_SERIAL.test(serial) ? notHeld('an Android emulator') : { limitMs: FAR_TAP_LIMIT_MS };
    }
    default:
      return notHeld('not a phone');
  }
}
