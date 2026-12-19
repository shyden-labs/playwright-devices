/**
 * A phone test's `context` (shyden-labs/playwright-devices#132). Playwright's own is a headless desktop browser's,
 * which no phone sees: a cookie set there went nowhere, and the test passed without it. So on a phone project each
 * method and object of it fails at once, by name.
 */
import type { BrowserContext } from '@playwright/test';

/** `context` with everything a test can ask of it refused by name. */
export function refusingContext(context: BrowserContext): BrowserContext {
  return new Proxy(context, {
    get(target, property) {
      const value: unknown = Reflect.get(target, property);
      // What a context does not have reads as missing (`then`, so it can be awaited), and Playwright's own internals stay.
      if (value === undefined || typeof property === 'symbol' || property.startsWith('_')) return value;
      const refuse = (): never => {
        throw new Error(`not routed to the phone yet: context.${property}`);
      };
      return typeof value === 'function' ? refuse : refuse();
    },
  });
}
