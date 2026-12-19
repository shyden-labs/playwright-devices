/**
 * The npm tarball carries the built code (shyden-labs/playwright-devices#178). repo-template's build-release.yml
 * packs with plain `npm pack`, which runs only the package's own lifecycle scripts, and a release dry run's tarball
 * held 6 files and no dist/. This packs a clean copy of the committed files, with no dist/, the way the release
 * does (npm's own `npm pack --dry-run --json`), and checks every file `exports` and `bin` name is in it, and that each
 * command just built answers `--help` with its usage (shyden-labs/playwright-devices#209).
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, expect, it } from 'vitest';

const repo = resolve('.');
const clean = mkdtempSync(join(tmpdir(), 'clean-pack-'));
afterAll(() => {
  rmSync(clean, { recursive: true, force: true });
});

/** Runs `command`, failing the test with its output when it does not exit 0. */
function run(command: string, args: string[], cwd: string): string {
  // HUSKY=0 (husky's documented switch): the clean copy has no .git for husky's `prepare` to install into.
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', env: { ...process.env, HUSKY: '0' } });
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} exited ${String(result.status)}: ${result.stderr}`);
  return result.stdout;
}

interface PackageJson {
  exports: Record<string, Record<string, string>>;
  bin: Record<string, string>;
}

it('packs dist/ with every file exports and bin name, from a checkout with no build, and each command answers --help', () => {
  const archive = join(clean, 'head.tar');
  run('git', ['archive', '--format=tar', '-o', archive, 'HEAD'], repo);
  run('tar', ['-xf', archive, '-C', clean], repo);
  rmSync(archive);
  symlinkSync(join(repo, 'node_modules'), join(clean, 'node_modules'));

  // Lifecycle scripts print to the same stdout, before npm's JSON and with no newline (husky's "HUSKY=0 skip install"
  // ran straight into it, measured 2026-12-18), so the JSON starts at its first `[` and newline.
  const output = run('npm', ['pack', '--dry-run', '--json'], clean);
  const [packed] = JSON.parse(output.slice(output.indexOf('[\n'))) as [{ files: { path: string }[] }];
  const files = new Set(packed.files.map((file) => file.path));
  const manifest = JSON.parse(readFileSync(join(clean, 'package.json'), 'utf8')) as PackageJson;
  const named = [...Object.values(manifest.exports).flatMap((targets) => Object.values(targets)), ...Object.values(manifest.bin)].map(
    (path) => path.replace(/^\.\//, ''),
  );

  expect(named.filter((path) => !files.has(path))).toEqual([]);
  for (const [name, path] of Object.entries(manifest.bin)) {
    expect(run(process.execPath, [join(clean, path), '--help'], clean)).toMatch(new RegExp(`^usage: ${name} `));
  }
}, 120_000);
