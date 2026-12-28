import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REAL_EFFECTS } from '../../src/devices/phone-effects.ts';
import { awaitLateAnswers, type TabSocket } from '../../src/devices/safari-late-answers.ts';

const TARGET = { method: 'Target.targetCreated', params: { targetInfo: { targetId: 'page-54', type: 'page' } } };

/** A tab's socket as ios_webkit_debug_proxy serves it; the test sends what Safari says. */
class FakeSocket implements TabSocket {
  readonly sent: { id: number; method: string; params: { targetId: string; message: string } }[] = [];
  closed = false;
  private readonly listeners = new Map<string, ((event: { data?: unknown }) => void)[]>();
  addEventListener(type: string, listener: (event: { data?: unknown }) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  send(text: string): void {
    this.sent.push(JSON.parse(text) as (typeof this.sent)[number]);
  }
  close(): void {
    this.closed = true;
    this.emit('close');
  }
  emit(type: string, data?: object): void {
    for (const listener of this.listeners.get(type) ?? []) listener({ data: JSON.stringify(data) });
  }
  /** Safari's answer to the question this socket was sent. */
  answer(): void {
    const { id } = JSON.parse(this.sent[0]?.params.message ?? '{}') as { id: number };
    this.emit('message', {
      method: 'Target.dispatchMessageFromTarget',
      params: { targetId: 'page-54', message: JSON.stringify({ id, result: {} }) },
    });
  }
}

/** Starts the wait on one tab, and says whether it is over. */
async function start(tabs: object[] = [{ webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/1' }]) {
  const socket = new FakeSocket();
  const opened: string[] = [];
  const asked: string[] = [];
  const state = { done: false };
  const wait = awaitLateAnswers('http://127.0.0.1:9222', {
    fetchFn: (url) => (asked.push(url), Promise.resolve({ json: () => Promise.resolve(tabs) })),
    open: (url) => (opened.push(url), socket),
  }).then(() => {
    state.done = true;
  });
  // Kept handled while a test is still arranging its failure.
  wait.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(0);
  return { socket, opened, asked, state, wait };
}

describe('awaitLateAnswers (shyden-labs/playwright-devices#188)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("asks Safari's tab one question and waits for its answer, dropping every late one before it", async () => {
    // Real iPhone Air, 2026-12-19: {"result":{},"id":81}, owed to the test before, reached the next test's new
    // connection; Playwright closed it and crashed with "reading 'childFrames'".
    const { socket, opened, asked, state, wait } = await start();
    expect(asked).toEqual(['http://127.0.0.1:9222/json']);
    expect(opened).toEqual(['ws://127.0.0.1:9222/devtools/page/1']);

    socket.emit('message', { result: {}, id: 81 });
    socket.emit('message', TARGET);
    expect(socket.sent).toHaveLength(1);
    expect(socket.sent[0]).toMatchObject({ method: 'Target.sendMessageToTarget', params: { targetId: 'page-54' } });
    expect(JSON.parse(socket.sent[0]?.params.message ?? '')).toMatchObject({ method: 'Runtime.evaluate', params: { expression: '0' } });

    const late = { targetId: 'page-54', message: JSON.stringify({ id: 80, result: {} }) };
    socket.emit('message', { method: 'Target.dispatchMessageFromTarget', params: late });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(state.done).toBe(false);

    socket.answer();
    await wait;
    expect(socket.closed).toBe(true);
  });

  it('asks nothing of a target that is not a page', async () => {
    const { socket } = await start();
    socket.emit('message', { method: 'Target.targetCreated', params: { targetInfo: { targetId: 'worker-1', type: 'worker' } } });
    expect(socket.sent).toEqual([]);
  });

  it('fails at 15 s, saying Safari did not answer, and closes the socket', async () => {
    const { socket, wait } = await start();
    socket.emit('message', TARGET);
    const failure = expect(wait).rejects.toThrow(
      "Safari's tab did not answer within 15000 ms: it may be showing a dialog, or its page may be stuck",
    );
    await vi.advanceTimersByTimeAsync(15_000);
    await failure;
    expect(socket.closed).toBe(true);
  });

  it('fails when the socket closes before Safari answers', async () => {
    const { socket, wait } = await start();
    socket.emit('close');
    await expect(wait).rejects.toThrow("the connection to Safari's tab closed before it answered");
  });

  it('waits for nothing when the proxy lists no tab: connecting names that', async () => {
    const { opened, wait } = await start([]);
    await wait;
    expect(opened).toEqual([]);
  });

  it('uses the real fetch and WebSocket by default, as the phone connection calls it', async () => {
    const socket = new FakeSocket();
    const opened: string[] = [];
    vi.stubGlobal('fetch', () => Promise.resolve({ json: () => Promise.resolve([{ webSocketDebuggerUrl: 'ws://tab' }]) }));
    vi.stubGlobal(
      'WebSocket',
      // A constructor that answers the fake in its own place.
      function open(url: string) {
        opened.push(url);
        return socket;
      },
    );

    const wait = REAL_EFFECTS.awaitLateAnswers('http://127.0.0.1:9222');
    await vi.advanceTimersByTimeAsync(0);
    socket.emit('message', TARGET);
    socket.answer();
    await wait;

    expect(opened).toEqual(['ws://tab']);
  });
});
