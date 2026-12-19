import type { Page } from '@playwright/test';
import { describe, expect, it } from 'vitest';
import { iosTabs, type SafariTab } from '../../src/devices/ios-tabs.ts';

/** A clock whose sleeps pass at once, letting other work run between them. */
function fakeClock() {
  let now = 0;
  return {
    now: () => now,
    sleep: async (ms: number) => {
      now += ms;
      await new Promise((resolve) => setImmediate(resolve));
    },
  };
}

/** Safari stand-in: its tabs by name, the one in front, and what the route did to it. */
function fakeSafari({ stuck = [] as string[] } = {}) {
  const calls: string[] = [];
  let names = ['first'];
  let front = 'first';
  let listFails: Error | undefined;
  const tabOf = (name: string): SafariTab => ({ webSocketDebuggerUrl: name });
  const pageOf = (name: string): Page =>
    ({
      url: () => `/${name}`,
      title: () => Promise.resolve(`${name} title`),
      evaluate: (run: () => unknown) => {
        if (run.name === 'visibility') return Promise.resolve(front === name ? 'visible' : 'hidden');
        calls.push(`window.close ${name}`);
        if (!stuck.includes(name)) {
          names = names.filter((other) => other !== name);
          front = names.at(-1) as string;
        }
        return Promise.resolve();
      },
    }) as unknown as Page;
  const safari = {
    list: () => (listFails === undefined ? Promise.resolve(names.map(tabOf)) : Promise.reject(listFails)),
    connect: ({ webSocketDebuggerUrl: name }: SafariTab) => {
      calls.push(`connect ${name}`);
      return Promise.resolve({
        page: pageOf(name),
        release: () => {
          calls.push(`release ${name}`);
          return Promise.resolve();
        },
      });
    },
  };
  const switcher = {
    showTab: async (title: string, isFront: () => Promise<boolean>) => {
      calls.push(`show ${title}, front already: ${String(await isFront())}`);
      front = title.replace(' title', '');
    },
  };
  return {
    calls,
    open: (name: string) => {
      names = [...names, name];
      front = name;
    },
    closeItself: (name: string) => {
      names = names.filter((other) => other !== name);
      front = 'first';
    },
    break: (error: Error) => {
      listFails = error;
    },
    tabs: () => {
      const checks = new Map<string, () => Promise<void>>();
      const tabs = iosTabs({
        first: { page: pageOf('first'), tab: tabOf('first') },
        safari,
        switcher,
        wrap: (raw, requireFront) => {
          checks.set(raw.url(), requireFront);
          return raw;
        },
        clock: fakeClock(),
      });
      return { ...tabs, touch: (name: string) => (checks.get(`/${name}`) as () => Promise<void>)() };
    },
  };
}

describe('iosTabs (shyden-labs/playwright-devices#158)', () => {
  it('answers a popup with the new tab, reached by a connection of its own', async () => {
    const safari = fakeSafari();
    const { page, closeOpened } = safari.tabs();
    const opening = page.waitForEvent('popup');
    await new Promise((resolve) => setImmediate(resolve));
    safari.open('second');
    expect((await opening).url()).toBe('/second');
    expect(safari.calls).toEqual(['connect second']);
    await closeOpened();
  });

  it('hears a popup opened from the popup on the popup', async () => {
    const safari = fakeSafari();
    const { page, closeOpened } = safari.tabs();
    const opening = page.waitForEvent('popup');
    await new Promise((resolve) => setImmediate(resolve));
    safari.open('second');
    const second = await opening;
    const next = second.waitForEvent('popup');
    safari.open('third');
    expect((await next).url()).toBe('/third');
    await closeOpened();
  });

  it('refuses, before any touch, input on a tab behind another, naming it and what to do', async () => {
    const safari = fakeSafari();
    const { touch } = safari.tabs();
    await expect(touch('first')).resolves.toBeUndefined();
    safari.open('second');
    await expect(touch('first')).rejects.toThrow('cannot touch /first: its tab is behind another; call bringToFront() on it first');
  });

  it("brings a tab to the front through Safari's own tab button, by its title", async () => {
    const safari = fakeSafari();
    const { page, touch } = safari.tabs();
    safari.open('second');
    await page.bringToFront();
    expect(safari.calls).toEqual(['show first title, front already: false']);
    await expect(touch('first')).resolves.toBeUndefined();
  });

  it('closes a tab from its own page, waits until Safari lists it no more, then lets its connection go', async () => {
    const safari = fakeSafari();
    const { page, closeOpened } = safari.tabs();
    const opening = page.waitForEvent('popup');
    await new Promise((resolve) => setImmediate(resolve));
    safari.open('second');
    await (await opening).close();
    expect(safari.calls).toEqual(['connect second', 'window.close second', 'release second']);
    await closeOpened();
    expect(safari.calls).toHaveLength(3);
  });

  it('only lets go of a tab that closed itself', async () => {
    const safari = fakeSafari();
    const { page, closeOpened } = safari.tabs();
    const opening = page.waitForEvent('popup');
    await new Promise((resolve) => setImmediate(resolve));
    safari.open('second');
    await opening;
    safari.closeItself('second');
    await closeOpened();
    expect(safari.calls).toEqual(['connect second', 'release second']);
  });

  it('closes at the end every tab the test opened, one it never listened for too', async () => {
    const safari = fakeSafari();
    const { closeOpened } = safari.tabs();
    safari.open('second');
    await closeOpened();
    expect(safari.calls).toEqual(['connect second', 'window.close second', 'release second']);
  });

  it('fails naming a tab Safari will not close, after closing the rest', async () => {
    const safari = fakeSafari({ stuck: ['second'] });
    const { closeOpened } = safari.tabs();
    safari.open('second');
    safari.open('third');
    await expect(closeOpened()).rejects.toThrow('Safari still lists the tab /second 5000 ms after it was closed');
    expect(safari.calls).toContain('window.close third');
    expect(safari.calls).toContain('release second');
  });

  it('fails a wait with the reason when Safari can no longer list its tabs', async () => {
    const safari = fakeSafari();
    const { page } = safari.tabs();
    safari.break(new Error('proxy gone'));
    await expect(page.waitForEvent('popup')).rejects.toThrow('proxy gone');
  });

  it('asks Safari for nothing while no test listens', async () => {
    const safari = fakeSafari();
    safari.break(new Error('asked'));
    const { page } = safari.tabs();
    await new Promise((resolve) => setImmediate(resolve));
    expect(page.url()).toBe('/first');
    expect(safari.calls).toEqual([]);
  });
});
