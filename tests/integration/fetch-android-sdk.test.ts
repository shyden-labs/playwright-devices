/**
 * The Android emulator jobs download the SDK parts the cache lacks through research/devices/ci/fetch-android-sdk.sh
 * (shyden-labs/playwright-devices#52 AC2): a failed download is tried again within its own step, a pause apart,
 * each failure named, and fails only at its limit of tries, naming it (Shyden's download rule, 2026-12-13).
 * Proven with a stand-in sdkmanager that fails, hangs or succeeds as told.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';

const SCRIPT = 'research/devices/ci/fetch-android-sdk.sh';
const PACKAGES = ['emulator', 'system-images;android-36;google_apis_playstore;x86_64'];

let dir = '';
let calls = '';

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'fetch-android-sdk-'));
  calls = join(dir, 'calls');
  // Fails its first STUB_FAILS calls as round 42's download did, or sleeps when STUB_HANGS is set.
  const stub = join(dir, 'sdkmanager');
  writeFileSync(
    stub,
    [
      '#!/usr/bin/env bash',
      'echo "$*" >> "$STUB_CALLS"',
      'n=$(wc -l < "$STUB_CALLS")',
      // exec, so the try's time limit stops the one process holding the output open.
      'if [ -n "${STUB_HANGS:-}" ]; then exec sleep 30; fi',
      'if [ "$n" -le "${STUB_FAILS:-0}" ]; then',
      '  echo "Warning: An error occurred while preparing SDK package Android Emulator: Premature EOF."',
      '  exit 1',
      'fi',
      'echo "done"',
    ].join('\n'),
  );
  chmodSync(stub, 0o755);
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function fetch(env: Record<string, string>) {
  const run = spawnSync('bash', [SCRIPT, ...PACKAGES], {
    encoding: 'utf8',
    env: {
      ...process.env,
      SDKMANAGER: join(dir, 'sdkmanager'),
      STUB_CALLS: calls,
      FETCH_PAUSE_SECONDS: '0',
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const out = `${run.stdout}${run.stderr}`;
  const made = existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n') : [];
  return { status: run.status, out, made, report: `status ${String(run.status)}, error ${String(run.error)}\n${out}` };
}

it('tries a failed download again, naming each failure, and succeeds when a later try does', () => {
  const { status, out, made, report } = fetch({ STUB_FAILS: '2' });
  expect(status, report).toBe(0);
  expect(made, report).toEqual(Array(3).fill(`--install ${PACKAGES.join(' ')}`));
  expect(out, report).toContain(
    '::warning::sdkmanager --install, try 1 of 3, failed (exit 1): Warning: An error occurred while preparing SDK package Android Emulator: Premature EOF.',
  );
  expect(out, report).toContain('::warning::sdkmanager --install, try 2 of 3, failed (exit 1)');
  expect(out, report).not.toContain('try 3 of 3, failed');
  expect(out, report).not.toContain('::error::');
});

it('fails at its limit of tries, naming the limit and the last error', () => {
  const { status, out, made, report } = fetch({ STUB_FAILS: '99' });
  expect(status, report).toBe(1);
  expect(made, report).toHaveLength(3);
  expect(out, report).toContain('::warning::sdkmanager --install, try 3 of 3, failed (exit 1)');
  expect(out, report).toContain(
    `::error::sdkmanager --install ${PACKAGES.join(' ')} failed all 3 tries; last error: Warning: An error occurred while preparing SDK package Android Emulator: Premature EOF.`,
  );
});

it('stops a stalled try at its own limit, naming the stall, and tries again', () => {
  const { status, out, made, report } = fetch({ STUB_HANGS: '1', FETCH_TRIES: '2', FETCH_TRY_SECONDS: '1' });
  expect(status, report).toBe(1);
  expect(made, report).toHaveLength(2);
  expect(out, report).toContain('::warning::sdkmanager --install, try 1 of 2, stopped after its limit of 1 s');
  expect(out, report).toContain('::error::sdkmanager --install');
}, 15_000);

it('downloads once when the first try succeeds', () => {
  const { status, out, made, report } = fetch({});
  expect(status, report).toBe(0);
  expect(made, report).toHaveLength(1);
  expect(out, report).not.toContain('::warning::');
});
