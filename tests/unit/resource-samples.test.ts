import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';

/**
 * shyden-labs/playwright-devices#293: the iPhone 18 Pro simulator's runner was starved in round 53259302026 (a bare
 * `mkdir` step timed out at 2 min) and lost in round 53252158940, while the iPhone Duo's was not. Nothing sampled the
 * runner outside WebDriverAgent's build and the boot, so what took it is unknown. The setup and the journey each
 * sample it every 30 s to standard error, which their steps' consoles keep (the journey's also goes to its console log).
 */
const helperPath = 'research/devices/ci/resources.zsh';
const helper = existsSync(helperPath) ? readFileSync(helperPath, 'utf8') : '';
const setup = readFileSync('research/devices/ci/setup-ios-sim.zsh', 'utf8');
const journey = readFileSync('research/devices/run-journey.zsh', 'utf8');
const workflow = readFileSync('.github/workflows/devices-sim.yml', 'utf8');
const body = (name: string) => new RegExp(String.raw`^${name}\(\) \{\n([\s\S]*?)\n\}`, 'm').exec(helper)?.[1] ?? '';

describe('resource samples', () => {
  it.each([
    ['memory pressure', 'memory_pressure -Q'],
    ['swap in use', 'sysctl -n vm.swapusage'],
    ['the load average', 'sysctl -n vm.loadavg'],
    ['free disk', 'df -h /'],
    ['the five processes using most CPU', 'ps -Aco pcpu=,comm= -r'],
    ['the five processes using most memory', 'ps -Aco rss=,comm= -m'],
  ])('a sample line names %s', (_, command) => {
    expect(body('resources_line')).toContain(command);
  });

  it("names the simulator's state by its UDID, so a lost device shows in the sample", () => {
    expect(body('resources_line')).toMatch(/xcrun simctl list devices \| grep -F "\$\{UDID:-none\}"/);
  });

  it("gives the setup step the simulator's UDID, so its samples name the device too", () => {
    expect(workflow).toContain('- id: setup\n        env:\n          UDID: ${{ steps.sim.outputs.udid }}\n');
  });

  it('samples every 30 s to standard error in the background, keeping the sampler id', () => {
    const sampler = body('sample_resources');
    expect(sampler).toMatch(/while :; do resources_line >&2; sleep 30; done/);
    expect(sampler).toMatch(/\) &\n\s*resources_pid=\$!/);
  });

  it('samples the whole setup: started before its first step and stopped when the script exits', () => {
    const source = setup.indexOf('source ${0:A:h}/resources.zsh');
    const start = setup.indexOf('\nsample_resources\n');
    const firstStep = setup.indexOf('\nfind_runner\nif');
    expect(source).toBeGreaterThan(-1);
    expect(start).toBeGreaterThan(source);
    expect(start).toBeLessThan(firstStep);
    expect(setup).toMatch(/trap 'kill \$resources_pid 2>\/dev\/null' EXIT/);
    expect(setup).not.toContain('monitor=$!');
  });

  // zsh runs no EXIT trap on a signal it does not trap, so a step GitHub stopped on its limit left the sampler running
  // (orphans at round 53274371406's clean-up; measured locally: the sampler outlived INT and TERM to its script).
  it.each([
    ['the setup', setup],
    ['the journey', journey],
  ])('%s exits on INT and TERM, so its EXIT clean-up stops the sampler', (_, script) => {
    expect(script).toContain("trap 'exit 130' INT\ntrap 'exit 143' TERM\n");
  });

  it('samples the simulator journey from before the boot wait until the run stops', () => {
    expect(journey).toContain('source $repo/research/devices/ci/resources.zsh');
    const lines = journey.split('\n').map((line) => line.trim());
    const start = lines.indexOf('sample_resources; pids+=$resources_pid');
    expect(start).toBeGreaterThan(-1);
    expect(lines[start + 1]).toMatch(/^timed 'boot' /);
  });
});
