/**
 * A phone test's `context` (shyden-labs/playwright-devices#132) and `browser` (shyden-labs/playwright-devices#207).
 * Playwright's own are a headless desktop browser's, which no phone sees: a cookie set there went nowhere, a page
 * opened there never showed on the phone, and the test passed without it. So on a phone project each method and
 * object of them fails at once, by name.
 */
import type { Browser, BrowserContext } from '@playwright/test';

/** `target` with everything a test can ask of it refused as `<name>.<property>`, but what `kept` answers instead. */
function refusing<T extends object>(target: T, name: string, kept: Partial<T> = {}): T {
  return new Proxy(target, {
    get(_, property) {
      if (Object.hasOwn(kept, property)) return Reflect.get(kept, property);
      const value: unknown = Reflect.get(target, property);
      // What it does not have reads as missing (`then`, so it can be awaited), and Playwright's own internals stay.
      if (value === undefined || typeof property === 'symbol' || property.startsWith('_')) return value;
      const refuse = (): never => {
        throw new Error(`not routed to the phone yet: ${name}.${property}`);
      };
      return typeof value === 'function' ? refuse : refuse();
    },
  });
}

/** `context` with everything a test can ask of it refused by name. */
export function refusingContext(context: BrowserContext): BrowserContext {
  return refusing(context, 'context');
}

/**
 * `browser` with everything a test can ask of it refused by name. `newContext()` alone answers, as Playwright makes
 * a test's own `context` with it, and gives a context that refuses all but what Playwright then calls: `on` and `close`.
 */
export function refusingBrowser(browser: Browser): Browser {
  return refusing(browser, 'browser', {
    newContext: async (options) => {
      const context = await browser.newContext(options);
      return refusing(context, 'context', { close: context.close.bind(context), on: context.on.bind(context) });
    },
  });
}
