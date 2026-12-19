#!/usr/bin/env node
/**
 * The one-suite checks from the command line (shyden-labs/playwright-devices#16 AC 7):
 *
 *   one-suite --group phones=ios-webkit,android-cdp --group desktop=chromium,firefox,webkit,msedge \
 *     --list desktop-list.json --list ios-list.json=ios-webkit --list android-list.json=android-cdp \
 *     --report desktop.json --report ios.json=ios-webkit --report android.json=android-cdp \
 *     [--assertions desktop-assertions.json --assertions ios-assertions.json ...]
 *
 * `--list` takes `playwright test --list --reporter=json` output and `--report` a JSON report; a
 * `=target` suffix names a file whose project has no name (a device run). Prints one total per
 * target, then every problem, and exits 1 on any problem. `--help` prints the usage.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative } from 'node:path';
import type { JSONReport } from '@playwright/test/reporter';
import { runIfEntry } from '../entry.ts';
import { checkOneSuite, repoFolder, testsByTarget, type TargetTests } from './check.ts';

export interface NamedFile {
  file: string;
  /** The target for a project with no name; empty when the file's projects are named. */
  target: string;
}

export interface Args {
  lists: NamedFile[];
  reports: NamedFile[];
  assertions: string[];
  groups: Record<string, string[]>;
}

export interface Io {
  read: (file: string) => string;
  log: (line: string) => void;
  error: (line: string) => void;
  /** Whether `path` is on this machine. */
  exists: (path: string) => boolean;
  /** The repository: every test id starts from here. */
  cwd: () => string;
}

const USAGE = 'usage: one-suite --group <name>=<target>,... --list <file>[=<target>] --report <file>[=<target>] [--assertions <file>]';

const FLAGS = new Set(['--list', '--report', '--assertions', '--group']);

/** Adds one flag's value to the arguments read so far. */
function addArg(args: Args, flag: string, value: string): void {
  const [left = '', right = ''] = value.split('=');
  if (flag === '--group') {
    const targets = right.split(',').filter((t) => t !== '');
    if (left === '' || targets.length === 0) throw new Error(`--group needs name=target,target: "${value}"`);
    args.groups[left] = targets;
  } else if (flag === '--assertions') args.assertions.push(value);
  else (flag === '--list' ? args.lists : args.reports).push({ file: left, target: right });
}

export function parseArgs(argv: string[]): Args {
  const args: Args = { lists: [], reports: [], assertions: [], groups: {} };
  for (let i = 0; i < argv.length; i += 2) {
    const flag = String(argv[i]);
    const value = argv[i + 1];
    if (!FLAGS.has(flag)) throw new Error(`unknown argument "${flag}"`);
    if (value === undefined) throw new Error(`${flag} needs a value`);
    addArg(args, flag, value);
  }
  if (Object.keys(args.groups).length === 0 || args.lists.length === 0 || args.reports.length === 0) throw new Error(USAGE);
  return args;
}

export const defaultIo: Io = {
  read: (file) => readFileSync(file, 'utf8'),
  log: console.log,
  error: console.error,
  exists: existsSync,
  cwd: () => process.cwd(),
};

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

function readJson(io: Io, file: string): unknown {
  try {
    return JSON.parse(io.read(file));
  } catch (error) {
    throw new Error(`cannot read ${file}: ${messageOf(error)}`, { cause: error });
  }
}

/**
 * The report's test folder from this repository. A report written in another checkout (a container, another machine)
 * names its own paths, so its config file is found here by the longest ending of its path, and the folder is taken
 * from there (shyden-labs/playwright-devices#93).
 */
function folderOf(io: Io, file: string, rootDir: string, configFile: string | undefined): string {
  const cwd = io.cwd();
  const inside = relative(cwd, rootDir);
  if (!inside.startsWith('..') && !isAbsolute(inside)) return repoFolder(cwd, rootDir);
  const outside = `${file} was written outside this checkout (${cwd}): its rootDir is ${rootDir}, and`;
  if (configFile === undefined || configFile === '') throw new Error(`${outside} it names no config file to find here`);
  const parts = configFile.split('/').filter(Boolean);
  const endings = parts.map((_, start) => join(cwd, ...parts.slice(start)));
  const found = endings.find((ending) => io.exists(ending));
  if (found === undefined) throw new Error(`${outside} its config file ${configFile} is not found here by any ending of its path`);
  return repoFolder(cwd, join(dirname(found), relative(dirname(configFile), rootDir)));
}

/**
 * Every target's tests across all `files`, combined: a suite run in shards gives one report per shard, each holding
 * the same targets (shyden-labs/playwright-devices#81). One target with the same test in two files is refused.
 */
function targetsOf(io: Io, files: NamedFile[]): Map<string, TargetTests> {
  const combined = new Map<string, TargetTests>();
  const seenIn = new Map<string, string>();
  for (const { file, target } of files) {
    const report = readJson(io, file) as JSONReport;
    const rootDir = (report.config as Partial<JSONReport['config']> | undefined)?.rootDir;
    if (rootDir === undefined) io.log(`one-suite: ${file} names no config.rootDir, so its test ids stay as its own config gives them`);
    const configFile = (report.config as Partial<JSONReport['config']> | undefined)?.configFile;
    const folder = rootDir === undefined ? '' : folderOf(io, file, rootDir, configFile);
    for (const [name, { tests }] of testsByTarget(report, target, folder)) {
      for (const test of tests) {
        const key = `${name}\u0000${test.id}`;
        const earlier = seenIn.get(key);
        if (earlier !== undefined && earlier !== file) throw new Error(`${name} has "${test.id}" in both ${earlier} and ${file}`);
        seenIn.set(key, file);
      }
      const entry = combined.get(name) ?? { tests: [] };
      entry.tests.push(...tests);
      combined.set(name, entry);
    }
  }
  return combined;
}

export function main(argv: string[], io: Io = defaultIo): number {
  // The GNU Coding Standards' `--help`: on standard output, successfully, whatever else is given.
  if (argv.includes('--help')) {
    io.log(USAGE);
    return 0;
  }
  try {
    const args = parseArgs(argv);
    const listed = targetsOf(io, args.lists);
    const ran = targetsOf(io, args.reports);
    const assertions =
      args.assertions.length === 0
        ? undefined
        : (Object.assign({}, ...args.assertions.map((file) => readJson(io, file))) as Record<string, Record<string, number>>);
    const { totals, problems } = checkOneSuite({ listed, ran, groups: args.groups, ...(assertions === undefined ? {} : { assertions }) });
    for (const line of totals) io.log(`one-suite: ${line}`);
    for (const line of problems) io.error(`one-suite: ${line}`);
    return problems.length === 0 ? 0 : 1;
  } catch (error) {
    io.error(`one-suite: ${messageOf(error)}`);
    return 1;
  }
}

await runIfEntry(import.meta.url, main);
