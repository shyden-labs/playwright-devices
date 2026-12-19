/**
 * Chrome's tabs on an Android phone (shyden-labs/playwright-devices#158). Playwright hears of each new tab, brings
 * one to the front and closes it, measured on both Android routes. But it makes every tab report itself visible, and
 * a tap meant for a tab behind landed on the one in front, so which tab is in front is kept here.
 */
import type { Page } from '@playwright/test';
import { behindAnother, closeEach, createPopups, withPopups, type WrapTab } from './popups.ts';

export interface AndroidTabsOptions {
  first: Page;
  wrap: WrapTab;
}

/** The first tab on real input, its popups with it, and what closes every tab opened since. */
export function androidTabs({ first, wrap }: AndroidTabsOptions): { page: Page; closeOpened: () => Promise<void> } {
  let front = first;
  const opened: Page[] = [];

  function tab(raw: Page): Page {
    const popups = createPopups();
    raw.on('popup', (popup) => {
      opened.push(popup);
      front = popup;
      popup.on('close', () => {
        if (front === popup) front = nearestOpen(raw);
      });
      openers.set(popup, raw);
      popups.emit(tab(popup));
    });
    const requireFront = (): Promise<void> => (front === raw ? Promise.resolve() : Promise.reject(behindAnother(raw)));
    return withPopups(wrap(raw, requireFront), popups, {
      bringToFront: async () => {
        await raw.bringToFront();
        front = raw;
      },
    });
  }

  const openers = new Map<Page, Page>();
  /** `raw`, or when it has closed the tab that opened it: what Chrome shows once the tab in front closes. */
  function nearestOpen(raw: Page): Page {
    const opener = openers.get(raw);
    return opener !== undefined && raw.isClosed() ? nearestOpen(opener) : raw;
  }

  return {
    page: tab(first),
    closeOpened: () =>
      closeEach(
        opened.filter((raw) => !raw.isClosed()),
        (raw) => raw.close(),
      ),
  };
}
