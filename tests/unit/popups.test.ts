import type { Page } from '@playwright/test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPopups, withPopups } from '../../src/devices/popups.ts';

/** A page stand-in that records what reaches Playwright's own page. */
function fakePage(calls: string[] = []): Page {
  return {
    on: (event: string) => calls.push(`on ${event}`),
    off: (event: string) => calls.push(`off ${event}`),
    waitForEvent: (event: string) => {
      calls.push(`wait for ${event}`);
      return Promise.resolve('theirs');
    },
    bringToFront: () => {
      calls.push('bring to front');
      return Promise.resolve();
    },
    title: () => Promise.resolve('first'),
  } as unknown as Page;
}

const tab = (name: string) => ({ name }) as unknown as Page;

describe('withPopups (shyden-labs/playwright-devices#158)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('answers waitForEvent("popup") with the next page opened', async () => {
    const popups = createPopups();
    const waiting = withPopups(fakePage(), popups).waitForEvent('popup');
    const second = tab('second');
    popups.emit(second);
    popups.emit(tab('third'));
    expect(await waiting).toBe(second);
  });

  it('passes over pages the predicate refuses, given alone or in the options', async () => {
    const popups = createPopups();
    const page = withPopups(fakePage(), popups);
    const isThird = (popup: Page) => (popup as unknown as { name: string }).name === 'third';
    const alone = page.waitForEvent('popup', isThird);
    const inOptions = page.waitForEvent('popup', { predicate: isThird });
    const third = tab('third');
    popups.emit(tab('second'));
    popups.emit(third);
    expect(await alone).toBe(third);
    expect(await inOptions).toBe(third);
  });

  it('fails a wait at its timeout, naming the event, 30 s when none is given', async () => {
    vi.useFakeTimers();
    const page = withPopups(fakePage(), createPopups());
    const given = expect(page.waitForEvent('popup', { timeout: 500 })).rejects.toThrow(
      'Timeout 500ms exceeded while waiting for event "popup"',
    );
    const byDefault = expect(page.waitForEvent('popup')).rejects.toThrow('Timeout 30000ms exceeded while waiting for event "popup"');
    await vi.advanceTimersByTimeAsync(30_000);
    await given;
    await byDefault;
  });

  it('fails a wait with what its predicate threw, an Error or not', async () => {
    const popups = createPopups();
    const page = withPopups(fakePage(), popups);
    const waitThrowing = (thrown: unknown) =>
      page.waitForEvent('popup', () => {
        throw thrown;
      });
    const withError = expect(waitThrowing(new Error('not this one'))).rejects.toThrow('not this one');
    const withText = expect(waitThrowing('nor this')).rejects.toThrow('nor this');
    popups.emit(tab('second'));
    await withError;
    await withText;
  });

  it('waits without limit at timeout 0, as Playwright does', async () => {
    vi.useFakeTimers();
    const popups = createPopups();
    const waiting = withPopups(fakePage(), popups).waitForEvent('popup', { timeout: 0 });
    await vi.advanceTimersByTimeAsync(600_000);
    const second = tab('second');
    popups.emit(second);
    expect(await waiting).toBe(second);
  });

  it('hands every popup to each listener until it is taken off, and only one to a once listener', () => {
    const popups = createPopups();
    const page = withPopups(fakePage(), popups);
    const [heard, once] = [vi.fn(), vi.fn()];
    expect(page.on('popup', heard)).toBe(page);
    page.once('popup', once);
    popups.emit(tab('second'));
    popups.emit(tab('third'));
    page.off('popup', heard);
    popups.emit(tab('fourth'));
    expect(heard).toHaveBeenCalledTimes(2);
    expect(once).toHaveBeenCalledOnce();
  });

  it('tells the route when a test first listens, and not again', async () => {
    const onListen = vi.fn();
    const popups = createPopups(onListen);
    const page = withPopups(fakePage(), popups);
    expect(onListen).not.toHaveBeenCalled();
    const waiting = page.waitForEvent('popup');
    page.on('popup', () => undefined);
    expect(onListen).toHaveBeenCalledOnce();
    popups.emit(tab('second'));
    await waiting;
  });

  it('fails every wait, now and later, once the route can no longer see new tabs', async () => {
    const popups = createPopups();
    const page = withPopups(fakePage(), popups);
    const now = expect(page.waitForEvent('popup')).rejects.toThrow('proxy gone');
    popups.fail(new Error('proxy gone'));
    await now;
    await expect(page.waitForEvent('popup')).rejects.toThrow('proxy gone');
  });

  it("leaves every other event and method to the page, and takes the route's own methods first", async () => {
    const calls: string[] = [];
    const bringToFront = vi.fn(() => Promise.resolve());
    const page = withPopups(fakePage(calls), createPopups(), { bringToFront });
    page.on('console', () => undefined);
    page.off('console', () => undefined);
    expect(await page.waitForEvent('console')).toBe('theirs');
    expect(await page.title()).toBe('first');
    await page.bringToFront();
    expect(bringToFront).toHaveBeenCalledOnce();
    expect(calls).toEqual(['on console', 'off console', 'wait for console']);
  });
});
