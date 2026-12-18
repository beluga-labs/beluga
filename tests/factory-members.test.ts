import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import createTestnet, { type Testnet } from 'hyperdht/testnet.js';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { deviceKeys, hex, newSeed } from '../src/companion/device-crypto.js';
import { DeviceBook } from '../src/companion/devices.js';
import { CompanionHost } from '../src/companion/host.js';
import { Store, initialState } from '../src/core/store.js';
import { DaemonServer } from '../src/daemon/server.js';
import { INVITE_TTL_MS, InviteBook, checkHello, joinHello, joinSecrets, parseJoinTicket } from '../src/factory/invites.js';
import { MemberBook } from '../src/factory/members.js';
import { FactoryHere, writeFactoryFile } from '../src/factory/service.js';
import { SocketClient } from '../src/ipc/socket-client.js';
import { DeviceSet } from '../src/machines/controllers.js';
import { Machines } from '../src/machines/machines.js';
import { attachMachines } from '../src/machines/registry.js';
import { generateIdentity } from '../src/net/crypto.js';
import { meshKeys, proveOwnership } from '../src/net/mesh/keys.js';
import { INVITE_CODE_RE, INVITE_LINK_RE } from '../src/shared/factory.js';
import { TerminalManager } from '../src/terminal/pty-host.js';
import { waitFor } from './helpers.js';

/**
 * A factory's own identity, member book, invites and firewall (BLG-1522): an invite works once and
 * only for 24 hours, a joiner must prove the card they bring, only a live member's apps come in, and
 * the factory always keeps an admin. On a local DHT, two accounts join one factory and drive it.
 */

const dirs: string[] = [];
const tmp = (): string => {
  const d = mkdtempSync(path.join(os.tmpdir(), 'beluga-factory-'));
  dirs.push(d);
  return d;
};
const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** An account with an app of theirs in its device set: its card, and its signed roster. */
async function account(name: string) {
  const identity = generateIdentity();
  const keys = deviceKeys(newSeed());
  const set = new DeviceSet({ file: path.join(tmp(), 'device-set.json'), keys, identity });
  const app = set.appCert(`${name}'s Mac`, 'macos');
  const mesh = await meshKeys(identity);
  return { name, identity, keys, set, app, mesh, card: mesh.card };
}

describe('invites', () => {
  it('an invite works once, and not after 24 hours', () => {
    let now = 1_000_000;
    const file = path.join(tmp(), 'invites.json');
    const book = new InviteBook(file, () => now);
    const inv = book.create({ role: 'member' });
    const shown = InviteBook.shown(inv, 'a'.repeat(64));
    expect(shown.link).toMatch(INVITE_LINK_RE);
    expect(shown.code).toMatch(INVITE_CODE_RE);
    expect(parseJoinTicket(shown.link)).toEqual({ via: 'link', factory: 'a'.repeat(64), token: inv.token });
    expect(parseJoinTicket(`${shown.code.slice(0, 4)}-${shown.code.slice(4, 8)}-${shown.code.slice(8)}`.toLowerCase())).toEqual({ via: 'code', code: shown.code });
    // Its token carries 128 bits.
    expect(Buffer.from(inv.token, 'base64url')).toHaveLength(16);
    expect(statSync(file).mode & 0o777).toBe(0o600);

    expect('refused' in book.use(inv.id, 'alice-peer-id-0001')).toBe(false);
    expect(book.use(inv.id, 'bob-peer-id-00001')).toEqual({ refused: expect.stringMatching(/already used/) });
    expect(book.live()).toHaveLength(0);

    const later = book.create();
    now += INVITE_TTL_MS - 1;
    expect(book.live().map((r) => r.id)).toEqual([later.id]);
    now += 1;
    expect(book.use(later.id, 'carol-peer-id-001')).toEqual({ refused: expect.stringMatching(/expired/) });
    // It is kept across a restart.
    expect(new InviteBook(file, () => now).get(later.id)?.token).toBe(later.token);
  });

  it('a joiner whose signature doesn’t match their card is refused', async () => {
    const alice = await account('alice');
    const mallory = await account('mallory');
    const { auth } = await joinSecrets({ via: 'link', token: randomBytes(16).toString('base64url') });
    const hh = randomBytes(32);
    const roster = alice.set.roster();
    const good = joinHello(alice.mesh, 'Alice', roster, auth, hh);
    expect(checkHello(auth, hh, alice.card.address, JSON.stringify(good)).ok).toBe(true);

    // Alice's (public) card, signed on this connection by someone else's keys.
    const forged = { ...good, own: proveOwnership(mallory.mesh, hh) };
    expect(checkHello(auth, hh, alice.card.address, JSON.stringify(forged))).toMatchObject({ ok: false, reason: expect.stringMatching(/prove/) });
    // Her card, dialed from another key.
    expect(checkHello(auth, hh, mallory.card.address, JSON.stringify(good)).ok).toBe(false);
    // Another connection's signatures.
    expect(checkHello(auth, randomBytes(32), alice.card.address, JSON.stringify(good)).ok).toBe(false);
    // Without the invite's secret.
    const { auth: other } = await joinSecrets({ via: 'code', code: 'ABCDEFGHJKLM' });
    expect(checkHello(other, hh, alice.card.address, JSON.stringify(good))).toMatchObject({ ok: false, wrongSecret: true });
    // Someone else's roster on her hello.
    const swapped = joinHello(alice.mesh, 'Alice', mallory.set.roster(), auth, hh);
    expect(checkHello(auth, hh, alice.card.address, JSON.stringify(swapped)).ok).toBe(false);
  }, 30_000);
});

describe('the member book', () => {
  it('lets in only the apps in a live member’s newest roster', async () => {
    const alice = await account('alice');
    const bob = await account('bob');
    const file = path.join(tmp(), 'members.json');
    const book = new MemberBook({ file });
    book.join(alice.card, 'Alice', 'admin', alice.set.roster());
    book.join(bob.card, 'Bob', 'admin', bob.set.roster());
    expect(statSync(file).mode & 0o777).toBe(0o600);

    expect(book.admit(alice.app.link)?.member.peerId).toBe(alice.card.peerId);
    expect(book.admit(bob.app.link)?.cert.device).toBe(bob.app.device);
    // A device in nobody's roster.
    expect(book.admit(hex(deviceKeys(newSeed()).link.publicKey))).toBeUndefined();
    // Someone's roster can't be handed in for another member.
    expect(book.takeRoster(alice.card.peerId, bob.set.roster())).toEqual([]);
    expect(book.admit(bob.app.link)?.member.peerId).toBe(bob.card.peerId);

    // Alice adds a second app: her newer roster lets it in. Forgetting it cuts it off.
    const laptop = deviceKeys(newSeed());
    const cert = alice.set.issue({ device: hex(laptop.device.publicKey), link: hex(laptop.link.publicKey), box: hex(laptop.box.publicKey), name: 'Laptop', platform: 'linux', role: 'app' });
    alice.set.add(cert);
    expect(book.admit(cert.link)).toBeUndefined();
    book.takeRoster(alice.card.peerId, alice.set.roster(), alice.set.forgotten());
    expect(book.admit(cert.link)?.member.peerId).toBe(alice.card.peerId);
    alice.set.forget(cert.device);
    const cut = book.takeRoster(alice.card.peerId, alice.set.roster(), alice.set.forgotten());
    expect(cut.map((c) => c.device)).toEqual([cert.device]);
    expect(book.admit(cert.link)).toBeUndefined();
    // An older roster doesn't bring it back.
    expect(book.admit(cert.link)).toBeUndefined();

    // A removed member's devices are refused at once, and that is kept.
    const removed: string[] = [];
    book.onChange((c) => removed.push(...c.map((x) => x.device)));
    book.remove(alice.card.peerId, bob.card.peerId);
    expect(removed).toEqual([bob.app.device]);
    expect(book.admit(bob.app.link)).toBeUndefined();
    expect(new MemberBook({ file }).admit(bob.app.link)).toBeUndefined();
    expect(new MemberBook({ file }).admit(alice.app.link)?.member.name).toBe('Alice');
  }, 30_000);

  it('roles: any admin makes an admin, two admins both pass, and the last admin stays', async () => {
    const [alice, bob, carol] = await Promise.all([account('alice'), account('bob'), account('carol')]);
    const book = new MemberBook({ file: path.join(tmp(), 'members.json') });
    book.join(alice.card, 'Alice', 'admin');
    book.join(bob.card, 'Bob', 'member');
    book.join(carol.card, 'Carol', 'member');
    const [a, b, c] = [alice.card.peerId, bob.card.peerId, carol.card.peerId];

    // The last admin can't be removed, leave, or be made a member.
    expect(() => book.remove(a, a)).toThrow(/needs an admin/);
    expect(() => book.leave(a)).toThrow(/needs an admin/);
    expect(() => book.setRole(a, a, 'member')).toThrow(/needs an admin/);
    // A member can't change roles.
    expect(() => book.setRole(b, b, 'admin')).toThrow(/Only an admin/);
    expect(() => book.remove(b, c)).toThrow(/Only an admin/);

    book.setRole(a, b, 'admin');
    expect(book.isAdmin(a) && book.isAdmin(b)).toBe(true);
    // Bob, an admin now, makes Carol one too.
    book.setRole(b, c, 'admin');
    expect(book.admins().map((m) => m.name).sort()).toEqual(['Alice', 'Bob', 'Carol']);
    // With others, an admin can step down or leave.
    book.setRole(c, a, 'member');
    book.leave(c);
    expect(book.admins().map((m) => m.name)).toEqual(['Bob']);
    expect(() => book.setRole(b, b, 'member')).toThrow(/needs an admin/);
    expect(() => book.remove(b, b)).toThrow(/needs an admin/);
    // A member leaves on their own.
    book.leave(a);
    expect(book.live().map((m) => m.name)).toEqual(['Bob']);
  }, 30_000);
});

// ---- on a test network: two accounts join one factory, and each app's door opens it

let testnet: Testnet;
beforeAll(async () => {
  testnet = await createTestnet(3);
}, 30_000);
afterAll(async () => {
  await testnet.destroy();
});

const TOKEN = 't'.repeat(32);

async function install(name: string, opts: { factory?: boolean } = {}) {
  const dir = tmp();
  const identity = generateIdentity();
  const store = new Store(initialState(`${name}'s room`));
  store.dispatch({ type: 'identity', selfId: identity.peerId, isHost: true });
  const devices = new DeviceBook(path.join(dir, 'devices.json'));
  const terminals = new TerminalManager();
  const session = { store, intents: { subscribe: () => () => undefined }, attend: () => undefined, detach: () => undefined };
  const server = new DaemonServer({ session: session as never, token: TOKEN, version: '0.9.0', terminals });
  let host!: CompanionHost;
  let factory: FactoryHere | undefined;
  const machines: Machines = new Machines({
    dir,
    identity,
    devices,
    node: () => host.dhtNode(),
    address: () => host.address(),
    relayUrl: () => host.relayUrl(),
    name: () => name,
    youName: () => name,
    version: '0.9.0',
    platform: 'linux',
    removePhone: () => undefined,
    onChange: () => host.machinesChanged(),
    adopt: (socket, hello, device) => server.adoptMachine(socket, hello, device),
    backoffMs: [100, 200, 400],
    retryMs: 300,
    pollMs: 60_000,
    staggerMs: 0,
    ...(opts.factory ? { factory: { admit: (l: string) => factory?.port.admit(l), takeRoster: (p: string, r: never, f: never) => factory?.port.takeRoster(p, r, f) ?? [] } } : {}),
  });
  attachMachines(session, machines);
  server.routeMachines((id, ws, hello) => machines.door.open(id, ws, hello));
  host = new CompanionHost({
    identity,
    store,
    devices,
    call: async () => ({ ok: true, value: undefined }),
    macName: () => name,
    version: '0.9.0',
    thumbsDir: path.join(dir, 'thumbs'),
    uploadsDir: path.join(dir, 'uploads'),
    dht: { bootstrap: testnet.bootstrap, host: '127.0.0.1' },
    coalesceMs: 50,
    machines,
  });
  if (opts.factory) {
    writeFactoryFile(dir, { v: 1, name, icon: 'server', createdAt: Date.now() });
    factory = new FactoryHere({ home: dir, about: () => machines.factoryAbout(), node: () => host.dhtNode(), version: '0.9.0', cutOff: (d) => machines.closeLinks(d, 4010, 'You are no longer a member of this factory') });
  }
  const port = await server.listen();
  cleanup.push(async () => {
    await factory?.stop();
    await machines.stop();
    await server.close();
    await host.stop();
    terminals.closeAll();
  });
  await host.start();
  machines.start();
  await factory?.start();
  return { name, dir, identity, host, machines, store, server, port, factory };
}

async function screenOn(app: Awaited<ReturnType<typeof install>>, id: string): Promise<SocketClient> {
  const client = await SocketClient.connect({ url: `ws://127.0.0.1:${app.port}/machine/${id}`, token: TOKEN, kind: 'test', version: '0.9.0', connect: (url) => new WebSocket(url) as never, timeoutMs: 20_000 });
  cleanup.push(() => client.close());
  return client;
}

describe('a factory on a test network', () => {
  it('two accounts join one factory with invites, and each app’s door opens it as that member', async () => {
    const box = await install('build-box', { factory: true });
    const alice = await install('Alice');
    const bob = await install('Bob');

    // The factory's own terminal makes the first invite: an admin's. Alice uses its link.
    const first = await box.factory!.invite();
    const joinedA = await alice.machines.joinFactory(first.link);
    expect(joinedA).toMatchObject({ kind: 'joined', role: 'admin', factory: { name: 'build-box', id: box.machines.factoryAbout().id } });
    // The link worked once.
    await expect(bob.machines.joinFactory(first.link)).rejects.toThrow();

    // Bob joins with a second invite's code, as a member.
    const second = await box.factory!.invite();
    expect(await bob.machines.joinFactory(second.code)).toMatchObject({ kind: 'joined', role: 'member' });
    expect(box.factory!.members.live().map((m) => [m.name, m.role])).toEqual([
      ['Alice', 'admin'],
      ['Bob', 'member'],
    ]);
    // Neither took the factory's account, nor the factory theirs.
    expect(box.factory!.members.get(alice.identity.peerId)).toBeDefined();
    expect(alice.machines.list()).toEqual([]);

    // Each app's door opens the factory: its own snapshot, and what happens there shows live in both.
    const idA = alice.machines.factories()[0]!.cert.device.slice(0, 16);
    const idB = bob.machines.factories()[0]!.cert.device.slice(0, 16);
    const screenA = await screenOn(alice, idA);
    const screenB = await screenOn(bob, idB);
    expect(screenA.store.getDomain().room).toBe("build-box's room");
    expect(screenB.store.getDomain().room).toBe("build-box's room");
    box.store.dispatch({ type: 'system', text: 'on the factory', id: 'f1', ts: 1 });
    await waitFor(() => screenA.store.getDomain().log.some((l) => l.id === 'f1') && screenB.store.getDomain().log.some((l) => l.id === 'f1'), 10_000);
    expect(box.server.clients.list().map((c) => c.kind)).toEqual(['machine', 'machine']);

    // Removing Bob cuts his app off at once, and the firewall refuses it from then on.
    box.factory!.members.remove(alice.identity.peerId, bob.identity.peerId);
    await waitFor(() => box.server.clients.size === 1, 10_000);
    expect(box.machines.admit(bob.machines.set.self()!.link)).toBeUndefined();
    expect(box.machines.admit(alice.machines.set.self()!.link)?.owner).toBe(alice.identity.peerId);
  }, 120_000);
});
