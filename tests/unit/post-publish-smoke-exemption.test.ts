import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { SMOKE_LINES, withoutSmokeExemption } from './post-publish-smoke-exemption.ts';
import { withoutYamlComments, yamlBlock } from './source-text.ts';

/**
 * Shyden's ruling (2026-12-06, shyden-labs/playwright-devices#114): the post-publish smoke job is
 * exempt from npm-ci.test.ts and install-script-approvals.test.ts, that job only. It installs the
 * version just published the way a project does (plain `npm install`, the version from the tag),
 * which both guards refuse by design everywhere else.
 */
const publish = withoutYamlComments(readFileSync('.github/workflows/publish.yml', 'utf8'));
const smoke = yamlBlock(yamlBlock(publish, 'jobs'), 'smoke', '  ');

describe('the post-publish smoke exemption', () => {
  it.each(SMOKE_LINES)('names a line found once in publish.yml, inside the smoke job: %s', (line) => {
    const trimmed = publish.split('\n').map((l) => l.trim());
    expect(trimmed.filter((l) => l === line)).toHaveLength(1);
    expect(smoke.split('\n').map((l) => l.trim())).toContain(line);
  });

  it('drops a finding for an exempt line in publish.yml, by either guard', () => {
    const [line] = SMOKE_LINES;
    expect(withoutSmokeExemption([`publish.yml:129 ${line}`, `workflows/publish.yml:129 ${line}`])).toEqual([]);
  });

  it('keeps the same line in another workflow', () => {
    const [line] = SMOKE_LINES;
    expect(withoutSmokeExemption([`ci.yml:12 ${line}`])).toEqual([`ci.yml:12 ${line}`]);
  });

  it('keeps any other line in publish.yml', () => {
    const other = 'publish.yml:42 npm install "$OTHER@$version"';
    expect(withoutSmokeExemption([other])).toEqual([other]);
  });
});
