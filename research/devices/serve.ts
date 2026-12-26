/**
 * Serves the journey page to the phones, simulators and emulators
 * (shyden-labs/playwright-devices#7). Only the one page is served: nothing
 * else in the repository is reachable from the network.
 */
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os';
import { lanAddress } from '../../src/devices/lan.ts';

export interface JourneyResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

/** The answer to a request for `path`: the journey page, or 404. */
export function journeyResponse(path: string, html: string): JourneyResponse {
  if (path.split('?')[0] === '/journey.html') {
    return { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }, body: html };
  }
  return { status: 404, headers: { 'content-type': 'text/plain' }, body: 'not found' };
}

/**
 * The host in the URL the device opens: the Mac's Wi-Fi address by default, or `JOURNEY_HOST_ALIAS` (an Android
 * emulator's 10.0.2.2, its alias for the host's loopback) on a CI runner with no Wi-Fi
 * (shyden-labs/playwright-devices#38).
 */
export function journeyHost(env: NodeJS.ProcessEnv, interfaces: NodeJS.Dict<NetworkInterfaceInfo[]>): string {
  const alias = env.JOURNEY_HOST_ALIAS;
  return alias === undefined || alias === '' ? lanAddress(interfaces) : alias;
}

/**
 * Serves the journey at `host`: where `journeyHost` says by default, which the phones reach; a desktop
 * browser on the same machine opens it on loopback (shyden-labs/playwright-devices#68). It listens on every
 * address, so the Android routes reach it at localhost through adb reverse (shyden-labs/playwright-devices#169).
 */
export async function startJourneyServer(
  htmlPath: string,
  host: string = journeyHost(process.env, networkInterfaces()),
): Promise<{ baseURL: string; close: () => Promise<void> }> {
  const html = await readFile(htmlPath, 'utf8');
  const server = createServer((request, response) => {
    const { status, headers, body } = journeyResponse(request.url ?? '/', html);
    response.writeHead(status, headers).end(body);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '0.0.0.0', resolve);
  });
  const { port } = server.address() as AddressInfo;
  return {
    baseURL: `http://${host}:${port}`,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
      }),
  };
}
