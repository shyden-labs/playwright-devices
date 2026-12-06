/**
 * The only lines npm-ci.test.ts and install-script-approvals.test.ts let through (Shyden's ruling,
 * 2026-12-06, shyden-labs/playwright-devices#114): the post-publish smoke job installs the version
 * just published the way a project does, the version read from the tag, pinned, locked and installed with `npm ci` outside the script,
 * and reads the installed manifest.
 * Each line is matched whole and only in publish.yml; post-publish-smoke-exemption.test.ts proves
 * each is found once there, inside the smoke job.
 */
export const SMOKE_LINES = [
  'until [ "$(npm view "$PACKAGE@$version" version 2>/dev/null)" = "$version" ]; do',
  'npm pkg set "dependencies.$PACKAGE=$version"',
  'npm install --package-lock-only --ignore-scripts',
  'npm ci --ignore-scripts',
  "const manifest = require('./node_modules/@shyden-labs/playwright-devices/package.json');",
] as const;

/** A guard's `<file>:<line> <text>` findings, less those for the smoke job's lines in publish.yml. */
export function withoutSmokeExemption(findings: string[]): string[] {
  return findings.filter((finding) => {
    const match = /^(?:workflows\/)?publish\.yml:\d+ (.*)$/.exec(finding);
    return match === null || !(SMOKE_LINES as readonly string[]).includes(match[1] as string);
  });
}
