/**
 * Waits until Safari has answered everything it was asked before, so no late answer reaches the next connection
 * (shyden-labs/playwright-devices#188).
 *
 * A test that times out can leave Safari owing it an answer: busy with a finger drag, it gave one 2 s later (real
 * iPhone Air, 2026-12-19). ios_webkit_debug_proxy passed it to the next test's connection to the same tab, and
 * Playwright closes a connection on an answer it never asked for: 5 of the 22 tests after a timed-out one failed on
 * "Cannot read properties of undefined (reading 'childFrames')". Safari answers in order, so once it has answered a
 * question of our own, nothing older is left.
 */

/** The part of a WebSocket this needs. */
export interface TabSocket {
  addEventListener(type: 'message' | 'close' | 'error', listener: (event: { data?: unknown }) => void): void;
  send(text: string): void;
  close(): void;
}

export interface LateAnswersOptions {
  fetchFn?: (url: string) => Promise<{ json(): Promise<unknown> }>;
  open?: (url: string) => TabSocket;
}

/** Safari owed its longest answer for about 2 s; a page showing a dialog never answers. */
const ANSWER_CEILING_MS = 15_000;

/** Our question's id, far above any Playwright reaches, so no late answer can pass for ours. */
const QUESTION_ID = 1_000_000_000;

interface TargetMessage {
  method?: string;
  params?: { targetInfo?: { targetId: string; type: string }; message?: string };
}

/** Asks the tab behind `socket` for nothing much, and waits for the answer. */
function answered(socket: TabSocket): Promise<void> {
  return new Promise((resolve, reject) => {
    const ceiling = setTimeout(() => {
      reject(new Error(`Safari's tab did not answer within ${ANSWER_CEILING_MS} ms: it may be showing a dialog, or its page may be stuck`));
    }, ANSWER_CEILING_MS);
    socket.addEventListener('close', () => {
      clearTimeout(ceiling);
      reject(new Error("the connection to Safari's tab closed before it answered"));
    });
    socket.addEventListener('message', ({ data }) => {
      const { method, params } = JSON.parse(String(data)) as TargetMessage;
      if (method === 'Target.targetCreated' && params?.targetInfo?.type === 'page') {
        const question = { id: QUESTION_ID, method: 'Runtime.evaluate', params: { expression: '0' } };
        const { targetId } = params.targetInfo;
        socket.send(
          JSON.stringify({
            id: QUESTION_ID,
            method: 'Target.sendMessageToTarget',
            params: { targetId, message: JSON.stringify(question) },
          }),
        );
      }
      if (method !== 'Target.dispatchMessageFromTarget') return;
      const { id } = JSON.parse(String(params?.message)) as { id?: number };
      if (id !== QUESTION_ID) return;
      clearTimeout(ceiling);
      resolve();
    });
  });
}

/** Waits on every tab the proxy at `proxyUrl` lists; none listed is for connecting to name. */
export async function awaitLateAnswers(
  proxyUrl: string,
  { fetchFn = fetch, open = (url) => new WebSocket(url) }: LateAnswersOptions = {},
): Promise<void> {
  const tabs = (await (await fetchFn(`${proxyUrl}/json`)).json()) as { webSocketDebuggerUrl: string }[];
  await Promise.all(
    tabs.map(async ({ webSocketDebuggerUrl }) => {
      const socket = open(webSocketDebuggerUrl);
      try {
        await answered(socket);
      } finally {
        socket.close();
      }
    }),
  );
}
