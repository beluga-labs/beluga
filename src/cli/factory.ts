import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { belugaHome } from '../core/home.js';
import { factoryDir, isFactory, readFactoryFile, writeFactoryFile } from '../factory/service.js';
import type { SocketClient } from '../ipc/socket-client.js';
import { hex } from '../companion/device-crypto.js';
import { loadDeviceKeys } from '../machines/device-key.js';
import { STANDBY_IDENTITY } from '../machines/identity-load.js';
import { readJson, writeJson } from '../net/mesh/files.js';
import { makeBackup, restoreBackup, saveBackup } from '../factory/backup.js';
import type { FactoryView, Invite, Role } from '../shared/factory.js';
import { type Exit, type Io, errorText } from './io.js';

/**
 * `beluga factory …` (BLG-1522): turn a headless Beluga into a factory, its own person that a team
 * joins, and run it from its own terminal. The terminal on the factory acts as its admin.
 */

export interface FactoryLink {
  list(): Promise<readonly FactoryView[]>;
  invite(id: string): Promise<Invite>;
  setRole(id: string, peerId: string, role: Role): Promise<unknown>;
  remove(id: string, peerId: string): Promise<unknown>;
}

export const factoryLinkOf = (client: SocketClient): FactoryLink => ({
  list: () => client.call('factory.list') as Promise<readonly FactoryView[]>,
  invite: (id) => client.call('factory.invite', id) as Promise<Invite>,
  setRole: (id, peerId, role) => client.call('factory.members.setRole', id, peerId, role),
  remove: (id, peerId) => client.call('factory.members.remove', id, peerId),
});

/** Why this Beluga can't become a factory: it holds someone's account (a member's key must never be on it). */
export function whyNotFactory(home: string): string | undefined {
  const set = readJson(path.join(home, 'device-set.json')) as { owner?: { peerId?: string } } | undefined;
  if (set?.owner?.peerId || existsSync(path.join(home, STANDBY_IDENTITY))) {
    return 'This Beluga is one of someone’s computers, with their account. A factory is its own person: set it up on a fresh Beluga (or after `beluga computers start-fresh`).';
  }
  return undefined;
}

/** This computer's id as a factory: its own device key. */
const ownId = (home: string): string => hex(loadDeviceKeys(path.join(home, 'device-key.json')).device.publicKey);

/** The factory this daemon is (the view whose id is its own), or a word on why not. */
async function here(link: FactoryLink, io: Io): Promise<FactoryView | undefined> {
  if (!isFactory(belugaHome())) {
    io.err('This Beluga isn’t a factory. `beluga factory setup` makes it one.\n');
    return undefined;
  }
  const id = ownId(belugaHome());
  const own = (await link.list()).find((f) => f.id === id);
  if (!own) io.err('Beluga here hasn’t started as a factory yet. Restart it (`beluga stop`, then `beluga up`) and try again.\n');
  return own;
}

export function inviteWords(invite: Invite, qr: (text: string) => readonly string[]): string {
  const code = invite.code ? `${invite.code.slice(0, 4)}-${invite.code.slice(4, 8)}-${invite.code.slice(8)}` : '';
  const hours = Math.max(1, Math.round((invite.expires - Date.now()) / 3_600_000));
  return [
    'Open this link in Beluga on your Mac or PC (Join a Factory), or type the code there:',
    '',
    ...qr(invite.link),
    '',
    `  ${invite.link}`,
    ...(code ? [`  ${code}`] : []),
    '',
    `It works once, for the next ${hours} hours.`,
    '',
  ].join('\n');
}

const qrOf = async (): Promise<(text: string) => readonly string[]> => (await import('./qr.js')).qrLines;

/** `beluga factory setup [--name <name>]`. */
export async function setupFactory(opts: { readonly name?: string; readonly ask: (q: string) => Promise<string> }, io: Io, deps: { readonly withLink: <T>(use: (link: FactoryLink) => Promise<T>) => Promise<T | undefined> }): Promise<Exit> {
  const home = belugaHome();
  if (!isFactory(home)) {
    const why = whyNotFactory(home);
    if (why) {
      io.err(`${why}\n`);
      return 1;
    }
    const fallback = os.hostname().split('.')[0] || 'Factory';
    const typed = opts.name ?? (await opts.ask(`What is this factory called? [${fallback}] `));
    const name = typed.trim().slice(0, 80) || fallback;
    writeFactoryFile(home, { v: 1, name, icon: 'server', createdAt: Date.now() });
    io.out(`This computer is the factory ${name} now: its own person, with its own key.\n`);
    const { installService, serviceEnv } = await import('./service.js');
    const installed = await installService(serviceEnv(), io).catch((err: unknown) => (io.err(`${errorText(err)}\n`), 1 as const));
    if (installed !== 0) io.err('Start Beluga with `beluga up` (or restart it, if it runs) so it runs as the factory.\n');
  } else {
    io.out(`This computer is already the factory ${readFactoryFile(home)?.name ?? ''}. Here is a new invite.\n`);
  }
  // The daemon starts as a factory: then the first invite (an admin's).
  for (let i = 0; i < 30; i++) {
    const done = await deps
      .withLink(async (link) => {
        const own = (await link.list()).find((f) => f.id === ownId(home));
        if (!own) return undefined;
        io.out(inviteWords(await link.invite(own.id), await qrOf()));
        return 0 as const;
      })
      .catch(() => undefined);
    if (done === 0) return 0;
    await new Promise((r) => setTimeout(r, 1000));
  }
  io.err('Beluga didn’t start as a factory. Run `beluga up`, then `beluga factory invite`.\n');
  return 1;
}

/** `beluga factory status`. */
export async function factoryStatus(link: FactoryLink, io: Io): Promise<Exit> {
  const f = await here(link, io);
  if (!f) return 1;
  const admins = f.members.filter((m) => m.role === 'admin').length;
  io.out(`${f.name} (${f.kind}, Beluga ${f.version})\n${f.members.length} member${f.members.length === 1 ? '' : 's'}, ${admins} admin${admins === 1 ? '' : 's'}${f.requests.length ? `, ${f.requests.length} asking to join` : ''}\n`);
  return 0;
}

/** `beluga factory invite`. */
export async function factoryInvite(link: FactoryLink, io: Io): Promise<Exit> {
  const f = await here(link, io);
  if (!f) return 1;
  io.out(inviteWords(await link.invite(f.id), await qrOf()));
  return 0;
}

/** `beluga factory members`. */
export async function factoryMembers(link: FactoryLink, io: Io): Promise<Exit> {
  const f = await here(link, io);
  if (!f) return 1;
  if (!f.members.length) io.out('Nobody has joined yet. `beluga factory invite` makes an invite.\n');
  for (const m of f.members) io.out(`${m.name.padEnd(24)} ${m.role}\n`);
  for (const r of f.requests) io.out(`${r.name.padEnd(24)} asking to join\n`);
  return 0;
}

const memberNamed = (f: FactoryView, which: string): FactoryView['members'][number] | undefined => {
  const lower = which.trim().toLowerCase();
  return f.members.find((m) => m.peerId === which || m.name.toLowerCase() === lower);
};

/** `beluga factory remove <name>` and `beluga factory role <name> admin|member`. */
export async function factoryChange(link: FactoryLink, which: string | undefined, role: string | undefined, io: Io): Promise<Exit> {
  if (!which) {
    io.err('Say whom: a member’s name, as `beluga factory members` lists them.\n');
    return 2;
  }
  if (role !== undefined && role !== 'admin' && role !== 'member') {
    io.err('A role is admin or member.\n');
    return 2;
  }
  const f = await here(link, io);
  if (!f) return 1;
  const m = memberNamed(f, which);
  if (!m) {
    io.err(`Nobody called ${which} is a member. \`beluga factory members\` lists them.\n`);
    return 1;
  }
  try {
    if (role) await link.setRole(f.id, m.peerId, role);
    else await link.remove(f.id, m.peerId);
  } catch (err) {
    io.err(`${errorText(err)}\n`);
    return 1;
  }
  io.out(role ? `${m.name} is ${role === 'admin' ? 'an admin' : 'a member'} now.\n` : `${m.name} is no longer a member; their apps were cut off.\n`);
  return 0;
}

/**
 * `beluga factory backup <file>`: the factory's own state in one file (0600), to set it up again on
 * another computer (backup.ts: never sign-ins or tokens). It holds the factory's own key: keep it safe.
 */
export function factoryBackup(file: string | undefined, io: Io): Exit {
  const home = belugaHome();
  if (!file) {
    io.err('Say where: `beluga factory backup <file>`.\n');
    return 2;
  }
  if (!isFactory(home)) {
    io.err('This Beluga isn’t a factory.\n');
    return 1;
  }
  saveBackup(path.resolve(file), makeBackup(factoryDir(home), path.join(home, 'identity.json')));
  io.out(`Saved to ${file} (only you can read it). It holds the factory’s own key, never a sign-in: keep it somewhere safe.\n`);
  return 0;
}

/** `beluga factory restore <file> [--replace]`: a backup brought back on this computer; members sign in again. Restart Beluga after. */
export function factoryRestore(file: string | undefined, replace: boolean, io: Io): Exit {
  const home = belugaHome();
  if (!file) {
    io.err('Say which: `beluga factory restore <file>`.\n');
    return 2;
  }
  try {
    const { restored } = restoreBackup(path.resolve(file), factoryDir(home), path.join(home, 'identity.json'), replace);
    io.out(`Restored ${restored.length} files. Restart Beluga here; members sign in to their agents again.\n`);
    return 0;
  } catch (err) {
    io.err(`${errorText(err)}\n`);
    return 1;
  }
}
