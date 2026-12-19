/**
 * A page's `popup` event, with each new tab handed over on the target's own real input
 * (shyden-labs/playwright-devices#158). Playwright would hand over its raw page, whose taps are faked on a phone
 * and refused on a desktop browser, and on the iPhone it never hears of a new tab at all. So the target emits each
 * tab here, already wrapped, and `withPopups` answers `on`, `once`, `off` and `waitForEvent` for that one event.
 */
import { EventEmitter } from 'node:events';
import type { Page } from '@playwright/test';

/** Playwright's own default for `waitForEvent`. */
const POPUP_TIMEOUT_MS = 30_000;

type PopupPredicate = (popup: Page) => boolean | Promise<boolean>;

export interface Popups {
  /** Hands `popup` to whoever listens. */
  emit(popup: Page): void;
  /** Says the target can see no more tabs: every wait, now and later, fails with `error`. */
  fail(error: Error): void;
  on: (listener: (popup: Page) => void) => void;
  once: (listener: (popup: Page) => void) => void;
  off: (listener: (popup: Page) => void) => void;
  wait(asked?: PopupPredicate | { predicate?: PopupPredicate; timeout?: number }): Promise<Page>;
}

/** `onListen` runs once, when a test first listens or waits: on the iPhone looking for new tabs costs a request each time. */
export function createPopups(onListen: () => void = () => undefined): Popups {
  const events = new EventEmitter();
  let listening = false;
  let failure: Error | undefined;
  const listen = (): void => {
    if (listening) return;
    listening = true;
    onListen();
  };
  const off = (listener: (popup: Page) => void): void => {
    events.off('popup', listener);
  };
  return {
    emit: (popup) => {
      events.emit('popup', popup);
    },
    fail: (error) => {
      failure = error;
      events.emit('failed', error);
    },
    on: (listener) => {
      events.on('popup', listener);
      listen();
    },
    once: (listener) => {
      events.once('popup', listener);
      listen();
    },
    off,
    wait: (asked = {}) => {
      const { predicate = () => true, timeout = POPUP_TIMEOUT_MS } = typeof asked === 'function' ? { predicate: asked } : asked;
      return new Promise((resolve, reject) => {
        if (failure !== undefined) {
          reject(failure);
          return;
        }
        let timer: NodeJS.Timeout | undefined;
        const settle = (done: () => void): void => {
          clearTimeout(timer);
          off(offered);
          events.off('failed', failed);
          done();
        };
        const failed = (error: unknown): void => {
          settle(() => {
            reject(error instanceof Error ? error : new Error(String(error)));
          });
        };
        const offered = (popup: Page): void => {
          Promise.resolve(popup)
            .then(predicate)
            .then((wanted) => {
              if (!wanted) return;
              settle(() => {
                resolve(popup);
              });
            })
            .catch(failed);
        };
        if (timeout > 0) {
          timer = setTimeout(() => {
            failed(new Error(`Timeout ${timeout}ms exceeded while waiting for event "popup"`));
          }, timeout);
        }
        events.on('popup', offered);
        events.on('failed', failed);
        listen();
      });
    },
  };
}

/** `page` with its `popup` event answered by `popups`, and with the methods in `own` in place of its own. */
export function withPopups(page: Page, popups: Popups, own: Partial<Pick<Page, 'bringToFront' | 'close'>> = {}): Page {
  const subscribe: Record<string, (listener: (popup: Page) => void) => void> = {
    on: popups.on,
    addListener: popups.on,
    once: popups.once,
    off: popups.off,
    removeListener: popups.off,
  };
  return new Proxy(page, {
    get(target, prop, receiver: Page) {
      if (typeof prop === 'string' && Object.hasOwn(own, prop)) return own[prop as keyof typeof own];
      const theirs = (...args: unknown[]): unknown =>
        (Reflect.get(target, prop, target) as (...a: unknown[]) => unknown).apply(target, args);
      const popupCall = typeof prop === 'string' && Object.hasOwn(subscribe, prop) ? subscribe[prop] : undefined;
      if (popupCall !== undefined) {
        return (event: string, listener: (popup: Page) => void) => {
          if (event !== 'popup') return theirs(event, listener);
          popupCall(listener);
          return receiver;
        };
      }
      if (prop === 'waitForEvent') {
        return (event: string, asked?: Parameters<Popups['wait']>[0]) => (event === 'popup' ? popups.wait(asked) : theirs(event, asked));
      }
      const value: unknown = Reflect.get(target, prop, target);
      return typeof value === 'function' ? theirs : value;
    },
  });
}

/** Why input on a tab that is not in front is refused: the touch would land on the tab that is. */
export function behindAnother(raw: Page): Error {
  return new Error(`cannot touch ${raw.url()}: its tab is behind another; call bringToFront() on it first`);
}

/** Puts a tab's page on real input; `requireFront` runs before each input and fails when the tab is behind another. */
export type WrapTab = (raw: Page, requireFront: () => Promise<void>) => Page;

/** Runs `close` for each of `open` in turn, whatever fails, then reports the first failure. */
export async function closeEach<T>(open: T[], close: (tab: T) => Promise<void>): Promise<void> {
  const failures: unknown[] = [];
  for (const tab of open) {
    await close(tab).catch((error: unknown) => {
      failures.push(error);
    });
  }
  if (failures.length > 0) throw failures[0];
}
