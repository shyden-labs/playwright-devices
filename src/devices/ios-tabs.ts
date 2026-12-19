/**
 * Safari's tabs on an iPhone (shyden-labs/playwright-devices#158). Playwright lists them only as it connects, so a
 * tab opened later is found in the debug proxy's own list and driven by a connection of its own. Playwright's
 * `bringToFront` does nothing there, so a tab comes to the front as a person brings it: by Safari's tab button.
 * All measured on the real iPhone Air, 2026-12-19.
 */
import type { Page } from '@playwright/test';
import { realClock } from './clock.ts';
import { behindAnother, closeEach, createPopups, withPopups, type Popups, type WrapTab } from './popups.ts';
import type { WdaClock } from './wda-client.ts';

/** One tab in ios_webkit_debug_proxy's list, known by its debugger address. */
export interface SafariTab {
  webSocketDebuggerUrl: string;
}

/** A tab's page, and what lets go of the connection that drives it. */
export interface ConnectedTab {
  page: Page;
  release: () => Promise<void>;
}

/** Safari as the debug proxy shows it. */
export interface SafariTabs {
  list(): Promise<SafariTab[]>;
  connect(tab: SafariTab): Promise<ConnectedTab>;
}

/** Brings a tab to the front by Safari's own buttons; `isFront` says when it is. */
export interface TabSwitcher {
  showTab(title: string, isFront: () => Promise<boolean>): Promise<void>;
}

export interface IosTabsOptions {
  first: { page: Page; tab: SafariTab };
  safari: SafariTabs;
  switcher: TabSwitcher;
  wrap: WrapTab;
  clock?: WdaClock;
}

/** Pause between looks at the proxy's list: a new tab was listed within 0.3 s of the tap. */
const POLL_MS = 250;

/** How long Safari may take to stop listing a closed tab. */
const CLOSE_CEILING_MS = 5_000;

/** Whether this page's tab is in front; run in the page by `page.evaluate`. */
export function visibility(): string {
  return document.visibilityState;
}

/** Closes this page's tab, once the call that asked has been answered; run in the page by `page.evaluate`. */
export function closeSoon(): void {
  setTimeout(() => {
    window.close();
  }, 50);
}

interface Opened extends ConnectedTab {
  id: string;
}

/** The first tab on real input, its popups with it, and what closes every tab opened since. */
export function iosTabs({ first, safari, switcher, wrap, clock = realClock }: IosTabsOptions): {
  page: Page;
  closeOpened: () => Promise<void>;
} {
  const firstId = first.tab.webSocketDebuggerUrl;
  const ids = async (): Promise<string[]> => (await safari.list()).map((tab) => tab.webSocketDebuggerUrl);
  const opened: Opened[] = [];
  const popupsOf = new Map<Page, Popups>();
  let front = first.page;
  let watching: Promise<void> | undefined;
  let stopped = false;

  const isFront = async (raw: Page): Promise<boolean> => (await raw.evaluate(visibility)) === 'visible';

  async function connect(id: string): Promise<Opened> {
    const tab = { id, ...(await safari.connect({ webSocketDebuggerUrl: id })) };
    opened.push(tab);
    return tab;
  }

  async function close(tab: Opened): Promise<void> {
    opened.splice(opened.indexOf(tab), 1);
    if (front === tab.page) front = opened.at(-1)?.page ?? first.page;
    try {
      if (!(await ids()).includes(tab.id)) return;
      await tab.page.evaluate(closeSoon);
      const deadline = clock.now() + CLOSE_CEILING_MS;
      // Each look waits for the one before: a recursive wait, not a loop.
      const gone = async (): Promise<void> => {
        if (!(await ids()).includes(tab.id)) return;
        if (clock.now() >= deadline)
          throw new Error(`Safari still lists the tab ${tab.page.url()} ${CLOSE_CEILING_MS} ms after it was closed`);
        await clock.sleep(POLL_MS);
        return gone();
      };
      await gone();
    } finally {
      await tab.release();
    }
  }

  /** Tells the tab in front, the only one a touch can reach, of each tab listed since `known`, until the run ends. */
  async function watch(known: string[]): Promise<void> {
    if (stopped) return;
    const listed = await ids();
    if (opened.some((tab) => tab.page === front && !listed.includes(tab.id))) front = latestOf(listed);
    for (const id of listed.filter((each) => !known.includes(each) && !opened.some((tab) => tab.id === each))) {
      const opener = front;
      const tab = await connect(id);
      front = tab.page;
      popupsOf.get(opener)?.emit(tabPage(tab.page, () => close(tab)));
    }
    await clock.sleep(POLL_MS);
    return watch(listed);
  }

  /** The page of the tab opened last of those in `listed`, or the first tab's: what Safari shows once the one in front closes. */
  function latestOf(listed: string[]): Page {
    return opened.findLast((tab) => listed.includes(tab.id))?.page ?? first.page;
  }

  function startWatching(): void {
    watching ??= ids()
      .then(watch)
      .catch((error: unknown) => {
        const reason = error instanceof Error ? error : new Error(String(error));
        for (const popups of popupsOf.values()) popups.fail(reason);
      });
  }

  function tabPage(raw: Page, closeTab?: () => Promise<void>): Page {
    const popups = createPopups(startWatching);
    popupsOf.set(raw, popups);
    const requireFront = async (): Promise<void> => {
      if (!(await isFront(raw))) throw behindAnother(raw);
    };
    return withPopups(wrap(raw, requireFront), popups, {
      bringToFront: async () => {
        await switcher.showTab(await raw.title(), () => isFront(raw));
        front = raw;
      },
      ...(closeTab === undefined ? {} : { close: closeTab }),
    });
  }

  return {
    page: tabPage(first.page),
    closeOpened: async () => {
      stopped = true;
      await watching;
      const unheard = (await ids()).filter((id) => id !== firstId && !opened.some((tab) => tab.id === id));
      await closeEach([...opened, ...unheard], async (tab) => close(typeof tab === 'string' ? await connect(tab) : tab));
    },
  };
}
