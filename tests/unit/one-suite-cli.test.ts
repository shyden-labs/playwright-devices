import { describe, expect, it } from 'vitest';
import { defaultIo, main, parseArgs } from '../../src/one-suite/cli.ts';

const report = (projects: string[], titles: string[], status = 'expected', spec = 'a.spec.ts', rootDir: string | null = '/repo') =>
  JSON.stringify({
    config: { projects: projects.map((name) => ({ name })), ...(rootDir === null ? {} : { rootDir }) },
    suites: [
      {
        title: spec,
        file: spec,
        specs: titles.map((title) => ({
          title,
          file: spec,
          tags: [],
          tests: projects.map((projectName) => ({ projectName, annotations: [], status })),
        })),
      },
    ],
  });

function run(args: string[], files: Record<string, string>) {
  const out: string[] = [];
  const err: string[] = [];
  const read = (file: string) => {
    const body = files[file];
    if (body === undefined) throw new Error(`ENOENT: ${file}`);
    return body;
  };
  const code = main(args, { read, log: (line) => out.push(line), error: (line) => err.push(line), cwd: () => '/repo' });
  return { code, out, err };
}

describe('parseArgs', () => {
  it('reads lists, reports, assertions and groups, each repeatable, with an optional =target', () => {
    expect(
      parseArgs([
        '--list',
        'list.json',
        '--list',
        'phone-list.json=ios-webkit',
        '--report',
        'run.json',
        '--group',
        'desktop=chromium,firefox',
        '--assertions',
        'a.json',
      ]),
    ).toEqual({
      lists: [
        { file: 'list.json', target: '' },
        { file: 'phone-list.json', target: 'ios-webkit' },
      ],
      reports: [{ file: 'run.json', target: '' }],
      assertions: ['a.json'],
      groups: { desktop: ['chromium', 'firefox'] },
    });
  });

  it('refuses an unknown flag, a flag with no value, and a group with no targets, naming each', () => {
    expect(() => parseArgs(['--bogus', 'x'])).toThrow('unknown argument "--bogus"');
    expect(() => parseArgs(['--list'])).toThrow('--list needs a value');
    expect(() => parseArgs(['--group', 'desktop='])).toThrow('--group needs name=target,target: "desktop="');
  });

  it('refuses a run with no group, no list or no report', () => {
    expect(() => parseArgs(['--list', 'l.json', '--report', 'r.json'])).toThrow('usage: one-suite');
    expect(() => parseArgs(['--group', 'd=chromium', '--report', 'r.json'])).toThrow('usage: one-suite');
    expect(() => parseArgs(['--group', 'd=chromium', '--list', 'l.json'])).toThrow('usage: one-suite');
  });
});

describe('main', () => {
  const files = {
    'list.json': report(['chromium', 'firefox'], ['reads', 'taps']),
    'run.json': report(['chromium', 'firefox'], ['reads', 'taps']),
  };
  const args = ['--list', 'list.json', '--report', 'run.json', '--group', 'desktop=chromium,firefox'];

  it('prints one total per target and passes when every check holds', () => {
    expect(run(args, files)).toEqual({ code: 0, out: ['one-suite: chromium: 2 tests', 'one-suite: firefox: 2 tests'], err: [] });
  });

  it('prints the totals and every problem, and fails', () => {
    const failing = { ...files, 'run.json': report(['chromium', 'firefox'], ['reads', 'taps'], 'skipped') };
    expect(run(args, failing)).toEqual({
      code: 1,
      out: ['one-suite: chromium: 2 tests', 'one-suite: firefox: 2 tests'],
      err: [
        'one-suite: chromium skipped "a.spec.ts › reads"',
        'one-suite: chromium skipped "a.spec.ts › taps"',
        'one-suite: firefox skipped "a.spec.ts › reads"',
        'one-suite: firefox skipped "a.spec.ts › taps"',
      ],
    });
  });

  it('merges the assertion files and checks them', () => {
    const withCounts = {
      ...files,
      'a1.json': JSON.stringify({ chromium: { 'a.spec.ts › reads': 3, 'a.spec.ts › taps': 1 } }),
      'a2.json': JSON.stringify({ firefox: { 'a.spec.ts › reads': 2, 'a.spec.ts › taps': 1 } }),
    };
    expect(run([...args, '--assertions', 'a1.json', '--assertions', 'a2.json'], withCounts).err).toEqual([
      'one-suite: assertions in "a.spec.ts › reads" differ in the desktop group: chromium 3, firefox 2',
    ]);
  });

  it('combines the tests one target has across several list and report files (shyden-labs/playwright-devices#81)', () => {
    // Measured on 0.2.2 by Shyden Site: one chromium test in each of two spec files, listed and run as two shards,
    // printed "chromium: 1 tests"; only the last file's tests counted.
    const shards = {
      'la.json': report(['chromium'], ['reads'], 'expected', 'a.spec.ts'),
      'lb.json': report(['chromium'], ['reads'], 'expected', 'b.spec.ts'),
      'ra.json': report(['chromium'], ['reads'], 'expected', 'a.spec.ts'),
      'rb.json': report(['chromium'], ['reads'], 'expected', 'b.spec.ts'),
    };
    const shardArgs = [
      '--group',
      'desktop=chromium',
      '--list',
      'la.json',
      '--list',
      'lb.json',
      '--report',
      'ra.json',
      '--report',
      'rb.json',
    ];
    expect(run(shardArgs, shards)).toEqual({ code: 0, out: ['one-suite: chromium: 2 tests'], err: [] });
  });

  it('judges every shard: a skip in the first of two report files still fails the check', () => {
    const shards = {
      'la.json': report(['chromium'], ['reads'], 'expected', 'a.spec.ts'),
      'lb.json': report(['chromium'], ['reads'], 'expected', 'b.spec.ts'),
      'ra.json': report(['chromium'], ['reads'], 'skipped', 'a.spec.ts'),
      'rb.json': report(['chromium'], ['reads'], 'expected', 'b.spec.ts'),
    };
    const shardArgs = [
      '--group',
      'desktop=chromium',
      '--list',
      'la.json',
      '--list',
      'lb.json',
      '--report',
      'ra.json',
      '--report',
      'rb.json',
    ];
    expect(run(shardArgs, shards)).toEqual({
      code: 1,
      out: ['one-suite: chromium: 2 tests'],
      err: ['one-suite: chromium skipped "a.spec.ts › reads"'],
    });
  });

  it('fails, naming the target, the test and both files, when one target has the same test in two files', () => {
    const twice = {
      'list.json': report(['chromium'], ['reads']),
      'ra.json': report(['chromium'], ['reads']),
      'rb.json': report(['chromium'], ['reads']),
    };
    const twiceArgs = ['--group', 'desktop=chromium', '--list', 'list.json', '--report', 'ra.json', '--report', 'rb.json'];
    expect(run(twiceArgs, twice)).toEqual({
      code: 1,
      out: [],
      err: ['one-suite: chromium has "a.spec.ts › reads" in both ra.json and rb.json'],
    });
  });

  it('accepts the same test twice for one target within one file, as a repeated run writes it', () => {
    const repeated = { 'list.json': report(['chromium'], ['reads']), 'run.json': report(['chromium', 'chromium'], ['reads']) };
    const repeatedArgs = ['--group', 'desktop=chromium', '--list', 'list.json', '--report', 'run.json'];
    expect(run(repeatedArgs, repeated).code).toBe(0);
  });

  it('matches one test across reports whose configs keep their tests in different folders (shyden-labs/playwright-devices#85)', () => {
    const folders = {
      'desktop-list.json': report(['chromium'], ['reads'], 'expected', 'homepage.spec.ts', '/repo/tests/e2e'),
      'desktop-run.json': report(['chromium'], ['reads'], 'expected', 'homepage.spec.ts', '/repo/tests/e2e'),
      'phone-list.json': report(['ios-webkit'], ['reads'], 'expected', 'e2e/homepage.spec.ts', '/repo/tests'),
      'phone-run.json': report(['ios-webkit'], ['reads'], 'expected', 'e2e/homepage.spec.ts', '/repo/tests'),
    };
    const folderArgs = ['--group', 'desktop=chromium', '--group', 'phones=ios-webkit'].concat([
      '--list',
      'desktop-list.json',
      '--list',
      'phone-list.json',
      '--report',
      'desktop-run.json',
      '--report',
      'phone-run.json',
    ]);
    expect(run(folderArgs, folders)).toEqual({
      code: 0,
      out: ['one-suite: chromium: 1 tests', 'one-suite: ios-webkit: 1 tests'],
      err: [],
    });
  });

  it('keeps the ids of a report that names no config.rootDir, and says so once for that file', () => {
    const bare = {
      'list.json': report(['chromium'], ['reads', 'taps'], 'expected', 'a.spec.ts', null),
      'run.json': report(['chromium'], ['reads', 'taps']),
    };
    const bareArgs = ['--group', 'desktop=chromium', '--list', 'list.json', '--report', 'run.json'];
    expect(run(bareArgs, bare)).toEqual({
      code: 0,
      out: [
        'one-suite: list.json names no config.rootDir, so its test ids stay as its own config gives them',
        'one-suite: chromium: 2 tests',
      ],
      err: [],
    });
  });

  it('fails closed, naming the file, when a report cannot be read or is not JSON', () => {
    expect(run(args, { 'list.json': files['list.json'] })).toEqual({
      code: 1,
      out: [],
      err: ['one-suite: cannot read run.json: ENOENT: run.json'],
    });
    expect(run(args, { ...files, 'run.json': 'not json' }).err[0]).toMatch(/^one-suite: cannot read run\.json: .*JSON/);
  });

  it('names what a reader threw even when it is not an Error', () => {
    const code = main(args, {
      read: () => {
        throw 'disk gone'; // eslint-disable-line @typescript-eslint/only-throw-error -- a reader that throws a plain value
      },
      log: () => undefined,
      error: (line) => {
        expect(line).toBe('one-suite: cannot read list.json: disk gone');
      },
      cwd: () => '/repo',
    });
    expect(code).toBe(1);
  });

  it('prints the usage and fails on bad arguments', () => {
    expect(run(['--bogus'], files)).toEqual({ code: 1, out: [], err: ['one-suite: unknown argument "--bogus"'] });
  });
});

describe('defaultIo', () => {
  it('reads a file as text', () => {
    expect(JSON.parse(defaultIo.read('tests/fixtures/one-suite/android-playwright-report.json'))).toHaveProperty('suites');
  });

  it("gives the process's own folder as the repository", () => {
    expect(defaultIo.cwd()).toBe(process.cwd());
  });
});
