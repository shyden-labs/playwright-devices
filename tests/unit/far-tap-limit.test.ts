import { describe, expect, it } from 'vitest';
import { FAR_TAP_LIMIT_MS, farTapLimit } from '../../research/devices/far-tap-limit.ts';

describe('farTapLimit (shyden-labs/playwright-devices#161)', () => {
  it('holds a far tap to 5 s', () => {
    expect(FAR_TAP_LIMIT_MS).toBe(5000);
  });

  it('applies on a real iPhone', () => {
    expect(farTapLimit({ PLAYWRIGHT_DEVICES_TARGET: 'iphone', IOS_UDID: '00008150-000A' })).toEqual({ limitMs: 5000 });
  });

  it('applies on a real Android phone', () => {
    expect(farTapLimit({ PLAYWRIGHT_DEVICES_TARGET: 'android', ANDROID_SERIAL: 'R5CY2045XYZ' })).toEqual({ limitMs: 5000 });
  });

  it('does not apply on an iPhone simulator, saying why', () => {
    expect(farTapLimit({ PLAYWRIGHT_DEVICES_TARGET: 'iphone', IOS_SIMULATOR: '1' })).toEqual({
      reason: 'the 5 s far-tap limit holds on real phones only; this is an iPhone simulator (shyden-labs/playwright-devices#161)',
    });
  });

  it('does not apply on an Android emulator, known by adb serial emulator-<port>', () => {
    expect(farTapLimit({ PLAYWRIGHT_DEVICES_TARGET: 'android', ANDROID_SERIAL: 'emulator-5554' })).toEqual({
      reason: 'the 5 s far-tap limit holds on real phones only; this is an Android emulator (shyden-labs/playwright-devices#161)',
    });
  });

  it('applies on a real phone whose serial only contains emulator-, as adb names an emulator emulator-<port>', () => {
    expect(farTapLimit({ PLAYWRIGHT_DEVICES_TARGET: 'android', ANDROID_SERIAL: 'R5CY-emulator-5554' })).toEqual({ limitMs: 5000 });
  });

  it('does not apply off a phone, saying why', () => {
    expect(farTapLimit({})).toEqual({
      reason: 'the 5 s far-tap limit holds on real phones only; this is not a phone (shyden-labs/playwright-devices#161)',
    });
  });

  it.each([undefined, ''])('fails naming ANDROID_SERIAL when an Android run has none (%j)', (serial) => {
    expect(() => farTapLimit({ PLAYWRIGHT_DEVICES_TARGET: 'android', ANDROID_SERIAL: serial })).toThrow(
      'an Android run names its phone in ANDROID_SERIAL; it is not set',
    );
  });
});
