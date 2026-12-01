// PROBE script for run-journey.zsh: runs keys.probe.ts on the device side run-journey started.
import { spawnSync } from 'node:child_process';

const project = { 'ios-webkit': 'iphone', 'android-cdp': 'android-cdp', 'android-playwright': 'android-playwright' }[
  process.env.DEVICE_ROUTE ?? ''
];
if (!project) throw new Error(`run-keys: unknown DEVICE_ROUTE ${process.env.DEVICE_ROUTE ?? '(unset)'}`);
const run = spawnSync(
  'npx',
  ['playwright', 'test', '--config', 'research/devices/probes/keys.config.ts', '--project', project, '--reporter', 'list'],
  { stdio: 'inherit', env: { ...process.env, JOURNEY_REPORT: `keys-${project}` } },
);
process.exit(run.status ?? 1);
