import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

/**
 * shyden-labs/playwright-devices#126: `playwright-devices start iphone` reads its WebDriverAgent build from
 * ~/Library/Caches/playwright-devices/wda (src/devices/cli/main.ts). The run script's simulator build lived in
 * that same folder with no setup.json, so the package found no build there and every project needed
 * PLAYWRIGHT_DEVICES_WDA_DIR. The default folder is now the package's alone; the simulator path has its own.
 */
const script = readFileSync('research/devices/run-journey.zsh', 'utf8')
  .split('\n')
  .filter((line) => !line.trimStart().startsWith('#'))
  .join('\n');

describe("run-journey.zsh keeps the package's WebDriverAgent folder to the package", () => {
  it('keeps the simulator build in its own folder, wda-sim', () => {
    expect(script).toContain('wda=$HOME/Library/Caches/playwright-devices/wda-sim\n');
  });

  it('never names the default folder', () => {
    expect(script).not.toMatch(/Caches\/playwright-devices\/wda(?![-\w])/);
  });

  it('starts the real iPhone through the packaged command, which reads the default folder', () => {
    expect(script).toContain('launcher=(node $repo/src/devices/cli/main.ts start iphone $udid --)');
  });
});
