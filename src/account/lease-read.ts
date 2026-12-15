import { existsSync } from 'node:fs';
import path from 'node:path';
import { dhtFromEnv } from '../companion/launch.js';
import { hex } from '../companion/device-crypto.js';
import { loadDeviceKeys } from '../machines/device-key.js';
import { type Lease, dhtLeaseBoard } from '../machines/lease.js';
import { createNode } from '../net/p2p.js';
import type { Identity } from '../net/crypto.js';
import { THIS_COMPUTER } from '../shared/assistant.js';

/**
 * The lease as it stands, for a sign-in from a file (BLG-1347): read once over a DHT node of its own,
 * before the companion (and its node) starts. Unreadable or slow counts as none: the decision then
 * rests on the file's device set alone.
 */

const READ_MS = 8_000;

export async function readLeaseOnce(identity: Identity): Promise<Lease | undefined> {
  const { dht } = dhtFromEnv();
  const node = await createNode(dht ?? {});
  try {
    const read = dhtLeaseBoard(async () => node).read(identity);
    return await Promise.race([read, new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), READ_MS).unref?.())]);
  } catch {
    return undefined;
  } finally {
    await node.destroy().catch(() => undefined);
  }
}

/** This install's own device key (hex), when it has made one: never made here. */
export function thisDeviceKey(home: string): string | undefined {
  const file = path.join(home, 'device-key.json');
  if (!existsSync(file)) return undefined;
  try {
    return hex(loadDeviceKeys(file).device.publicKey);
  } catch {
    return undefined;
  }
}

/** "This Mac", "This PC": how the sign-in names this device. */
export const thisComputerName = (): string => THIS_COMPUTER.charAt(0).toUpperCase() + THIS_COMPUTER.slice(1);
