import type { Page } from '@playwright/test';
import { describe, expect, it, vi } from 'vitest';
import { androidTabs } from '../../src/devices/android-tabs.ts';

/** A Chrome tab stand-in: `open` is a touch opening another from it, `close` closes it, as Playwright tells both. */
function fakeTab(url: string, calls: string[] = []) {
  const listeners: Record<string, ((page: Page) => void)[]> = {};
  const tell = (event: string, page: Page) => {
    for (const listener of listeners[event] ?? []) listener(page);
  };
  let closed = false;
  const page = {
    url: () => url,
    on: (event: string, listener: (page: Page) => void) => {
      (listeners[event] ??= []).push(listener);
      return page;
    },
    isClosed: () => closed,
    bringToFront: () => {
      calls.push(`front ${url}`);
      return Promise.resolve();
    },
    close: () => {
      calls.push(`close ${url}`);
      closed = true;
      tell('close', page as unknown as Page);
      return Promise.resolve();
    },
  };
  return {
    page: page as unknown as Page,
    open: (other: Page) => {
      tell('popup', other);
    },
  };
}

/** Wraps each tab as the session does, keeping the check each tab's input makes first. */
function tabsFrom(first: Page) {
  const checks = new Map<Page, () => Promise<void>>();
  const tabs = androidTabs({
    first,
    wrap: (raw, requireFront) => {
      checks.set(raw, requireFront);
      return raw;
    },
  });
  return { tabs, touch: (raw: Page) => (checks.get(raw) as () => Promise<void>)() };
}

describe('androidTabs (shyden-labs/playwright-devices#158)', () => {
  it('answers a popup from a page on real input, and hears the popup of a popup', async () => {
    const [first, second, third] = [fakeTab('/1'), fakeTab('/2'), fakeTab('/3')];
    const { tabs, touch } = tabsFrom(first.page);
    const opening = tabs.page.waitForEvent('popup');
    first.open(second.page);
    const popup = await opening;
    const next = popup.waitForEvent('popup');
    second.open(third.page);
    expect((await next).url()).toBe('/3');
    await expect(touch(third.page)).resolves.toBeUndefined();
  });

  it('refuses, before any touch, input on a tab behind another, naming it and what to do', async () => {
    const [first, second] = [fakeTab('http://localhost/1'), fakeTab('/2')];
    const { touch } = tabsFrom(first.page);
    await expect(touch(first.page)).resolves.toBeUndefined();
    first.open(second.page);
    await expect(touch(first.page)).rejects.toThrow(
      'cannot touch http://localhost/1: its tab is behind another; call bringToFront() on it first',
    );
    await expect(touch(second.page)).resolves.toBeUndefined();
  });

  it('brings a tab to the front, and takes its input from then on', async () => {
    const calls: string[] = [];
    const [first, second] = [fakeTab('/1', calls), fakeTab('/2', calls)];
    const { tabs, touch } = tabsFrom(first.page);
    first.open(second.page);
    await tabs.page.bringToFront();
    expect(calls).toEqual(['front /1']);
    await expect(touch(first.page)).resolves.toBeUndefined();
    await expect(touch(second.page)).rejects.toThrow('cannot touch /2');
  });

  it("shows the tab's opener again once the tab in front closes", async () => {
    const [first, second, third] = [fakeTab('/1'), fakeTab('/2'), fakeTab('/3')];
    const { touch } = tabsFrom(first.page);
    first.open(second.page);
    second.open(third.page);
    await third.page.close();
    await expect(touch(second.page)).resolves.toBeUndefined();
  });

  it('skips an opener that has itself closed', async () => {
    const [first, second, third] = [fakeTab('/1'), fakeTab('/2'), fakeTab('/3')];
    const { touch } = tabsFrom(first.page);
    first.open(second.page);
    second.open(third.page);
    await second.page.close();
    await expect(touch(third.page)).resolves.toBeUndefined();
    await third.page.close();
    await expect(touch(first.page)).resolves.toBeUndefined();
  });

  it('closes every tab still open that a test opened, listened for or not, and never the first', async () => {
    const calls: string[] = [];
    const [first, second, third] = [fakeTab('/1', calls), fakeTab('/2', calls), fakeTab('/3', calls)];
    const { tabs } = tabsFrom(first.page);
    first.open(second.page);
    first.open(third.page);
    await second.page.close();
    await tabs.closeOpened();
    expect(calls).toEqual(['close /2', 'close /3']);
  });

  it('closes the rest when one tab will not close, and reports it', async () => {
    const calls: string[] = [];
    const [first, second, third] = [fakeTab('/1', calls), fakeTab('/2', calls), fakeTab('/3', calls)];
    second.page.close = vi.fn(() => Promise.reject(new Error('stuck')));
    const { tabs } = tabsFrom(first.page);
    first.open(second.page);
    first.open(third.page);
    await expect(tabs.closeOpened()).rejects.toThrow('stuck');
    expect(calls).toEqual(['close /3']);
  });
});
