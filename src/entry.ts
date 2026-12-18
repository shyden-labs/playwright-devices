/**
 * Runs an installed command's `main` when that command is the program node started, and does nothing when a
 * test imports it (shyden-labs/playwright-devices#165). npm starts an installed bin through a symlink,
 * node_modules/.bin/<name>: node gives the link as argv[1] but the real file as import.meta.url, so the link
 * is resolved before comparing. repo-template's scripts/cli.ts compares without resolving, which is right for
 * `node scripts/x.ts` but left both bins exiting 0 without running (shyden-labs/repo-template#393).
 *
 *   await runIfEntry(import.meta.url, main);
 *
 * The call is awaited at the top of the module, so an error thrown by `main` rejects the module and node
 * prints it and exits 1.
 */
import { existsSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export interface Proc {
  argv: string[];
  exit(code: number): void;
}

/** The file a program path names, through any symlink; a path that does not exist is given back unchanged. */
export function startedFile(path: string): string {
  return existsSync(path) ? realpathSync(path) : path;
}

export async function runIfEntry(
  moduleUrl: string,
  main: (args: string[]) => number | Promise<number>,
  proc: Proc = process,
  resolve: (path: string) => string = startedFile,
): Promise<void> {
  const program = proc.argv[1];
  if (program === undefined || moduleUrl !== pathToFileURL(resolve(program)).href) return;
  proc.exit(await main(proc.argv.slice(2)));
}
