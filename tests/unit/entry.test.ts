import { describe, it, expect } from 'vitest';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runIfEntry, startedFile } from '../../src/entry.ts';

/**
 * The installed commands' entry check (shyden-labs/playwright-devices#165). npm starts an installed bin through
 * a symlink, node_modules/.bin/<name>: node gives the link as argv[1] but the real file as import.meta.url, so
 * the link is resolved before the two are compared. Without that, `npx playwright-devices` exited 0 and did
 * nothing (measured on the ticket). The symlink is stood in by `resolve`: a unit test writes no file.
 */

const REAL = '/project/node_modules/@shyden-labs/playwright-devices/dist/src/devices/cli/main.js';
const LINK = '/project/node_modules/.bin/playwright-devices';
const URL_OF_REAL = pathToFileURL(REAL).href;
const links: Record<string, string> = { [LINK]: REAL };
const resolve = (path: string): string => links[path] ?? path;

function harness(argv: string[]) {
  const exits: number[] = [];
  const ran: string[][] = [];
  return {
    proc: { argv, exit: (code: number) => void exits.push(code) },
    main: (args: string[]) => (ran.push(args), 2),
    exits,
    ran,
  };
}

describe('runIfEntry', () => {
  it('runs main when started through a symlink to the module, with the arguments after it', async () => {
    const h = harness(['node', LINK, '--help']);
    await runIfEntry(URL_OF_REAL, h.main, h.proc, resolve);
    expect({ ran: h.ran, exits: h.exits }).toEqual({ ran: [['--help']], exits: [2] });
  });

  it('runs main when started as the module itself', async () => {
    const h = harness(['node', REAL]);
    await runIfEntry(URL_OF_REAL, h.main, h.proc, resolve);
    expect({ ran: h.ran, exits: h.exits }).toEqual({ ran: [[]], exits: [2] });
  });

  it('waits for an async main, then exits with the code it resolves to', async () => {
    const h = harness(['node', LINK]);
    await runIfEntry(URL_OF_REAL, () => Promise.resolve(5), h.proc, resolve);
    expect(h.exits).toEqual([5]);
  });

  it('does nothing when another program started, so a test can import the module', async () => {
    const h = harness(['node', '/project/node_modules/.bin/vitest']);
    await runIfEntry(URL_OF_REAL, h.main, h.proc, resolve);
    expect({ ran: h.ran, exits: h.exits }).toEqual({ ran: [], exits: [] });
  });

  it('does nothing when node started with no program, as in a REPL', async () => {
    const h = harness(['node']);
    await runIfEntry(URL_OF_REAL, h.main, h.proc, resolve);
    expect({ ran: h.ran, exits: h.exits }).toEqual({ ran: [], exits: [] });
  });
});

describe('startedFile', () => {
  it('gives back a path that does not exist unchanged', () => {
    expect(startedFile('/no/such/program.js')).toBe('/no/such/program.js');
  });

  it('gives back the real path of a file that exists', () => {
    const self = fileURLToPath(import.meta.url);
    expect(startedFile(self)).toBe(self);
  });
});
