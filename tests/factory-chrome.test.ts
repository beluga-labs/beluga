import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Running } from '../src/machines/desktop/desktop.js';
import { Chromes, type ChromePorts } from '../src/factory/chrome/chromes.js';
import { chromeEnv, socketsOf, tagOf } from '../src/factory/chrome/model.js';
import { FactoryChromeHere } from '../src/factory/chrome/service.js';
import { FactoryCare } from '../src/factory/doctor/care.js';
import type { PlaceFacts } from '../src/factory/doctor/rules.js';
import { MemberHomes } from '../src/factory/member-home.js';
import type { RunSummary, Sentinel } from '../src/core/sentinel/model.js';

/** A Chrome for each person on a factory, and what looks after its whales (docs/factory.md). */

const ada = 'a'.repeat(32);
const mia = 'm'.repeat(32);
const boss = 'b'.repeat(32);

function setup(over: Partial<ChromePorts> = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'beluga-chrome-'));
  let port = 6000;
  let now = 1_000_000;
  const ended: string[] = [];
  const program = (name: string): Running => {
    let end: ((code: number | null) => void) | undefined;
    return { display: Promise.resolve(':1'), onExit: (l) => void (end = l), kill: () => (ended.push(name), end?.(0)) };
  };
  const account = new Map<string, readonly string[]>();
  const chromes = new Chromes(new MemberHomes(dir), {
    find: (p) => `/usr/bin/${p}`,
    exists: () => true,
    claude: () => '/usr/bin/claude',
    freePort: async () => ++port,
    writePasswords: async () => '/x',
    startXvnc: () => program('screen'),
    startOn: (p) => program(path.basename(p)),
    waitForPort: async () => undefined,
    ids: async (owner) => [`id-${tagOf(owner)}`],
    account: async (owner) => account.get(owner) ?? [],
    random: (n) => new Uint8Array(n).map(() => Math.floor(Math.random() * 256)),
    totalMemory: () => 64 * 1024 ** 3,
    linux: true,
    now: () => now,
    changed: () => undefined,
    ...over,
  });
  const by = { peer: undefined as string | undefined };
  const members = new Set([ada, mia, boss]);
  let asks: readonly string[] = [];
  const here = new FactoryChromeHere(chromes, { name: () => 'box', isAdmin: (p) => p === boss, isMember: (p) => members.has(p), asks: { get: () => asks, set: (p) => void (asks = p) }, care: () => undefined, whaleName: (id) => id, asker: () => by.peer });
  const as = (peer: string, method: string, ...args: unknown[]) => ((by.peer = peer), here.call(`factory.chrome.${method}`, ['f', ...args]));
  return { dir, chromes, here, as, account, ended, members, later: (ms: number) => void (now += ms) };
}

describe('a Chrome for each person on a factory', () => {
  it('its screen opens for its owner alone: not for another member, nor for an admin', async () => {
    const f = setup();
    const { port } = (await f.as(ada, 'open', 'mine')) as { port: number };
    const own = (await f.as(boss, 'open', 'factory')) as { port: number };
    expect([ada, mia, boss].map((p) => Boolean(f.here.reach(p, port)))).toEqual([true, false, false]);
    expect([ada, boss].map((p) => Boolean(f.here.reach(p, own.port)))).toEqual([false, true]);
    await expect(f.as(mia, 'open', 'factory')).rejects.toThrow(/Only an admin/);
    // A stream that is open ends for someone who left, and once its Chrome is stopped.
    const open = f.here.reach(ada, port)!;
    f.members.delete(ada);
    expect(open.still()).toBe(false);
    expect(readFileSync(path.join(new MemberHomes(f.dir).of(ada).dir, 'chrome-helper'), 'utf8')).toContain(`USER=${tagOf(ada)} `);
    expect(socketsOf(ada)).not.toBe(socketsOf(mia));
    if (process.platform !== 'win32') expect(statSync(new MemberHomes(f.dir).of(ada).chrome).mode & 0o077).toBe(0);
  });

  it('a run has only its owner’s, while it works for them alone; and none of Beluga’s keys are in it', async () => {
    const f = setup();
    let alone = true;
    expect(f.here.forRun(ada, () => alone)).toBeUndefined();
    await f.as(ada, 'open', 'mine');
    await f.as(mia, 'open', 'mine');
    const run = f.here.forRun(ada, () => alone)!;
    expect(await run.ids()).toEqual([`id-${tagOf(ada)}`]);
    alone = false;
    expect([await run.ids(), await run.wake()]).toEqual([[], expect.stringMatching(/another person joined/)]);
    expect(chromeEnv({ PATH: '/bin', ANTHROPIC_API_KEY: 'k', GH_TOKEN: 't' }, '/home', ':1')).toEqual({ PATH: '/bin', HOME: '/home', DISPLAY: ':1', XDG_SESSION_TYPE: 'x11' });
  });

  it('is ready once it is signed in to the account its owner’s work uses, and not after that ended', async () => {
    const f = setup();
    await f.as(ada, 'open', 'mine');
    f.account.set(ada, ['id-of-another-computer']);
    await f.chromes.checkAccount(ada, true);
    expect(f.chromes.view(ada).state).toBe('sign-in');
    f.account.set(ada, [`id-${tagOf(ada)}`]);
    await f.chromes.checkAccount(ada, true);
    expect(f.chromes.view(ada).state).toBe('ready');
    f.account.set(ada, []);
    await f.chromes.checkAccount(ada, true);
    expect(f.chromes.view(ada).state).toBe('sign-in');
  });

  it('one nobody uses makes room for another, never one in use; unused ones stop', async () => {
    const f = setup({ totalMemory: () => 4 * 1024 ** 3 });
    await f.as(ada, 'open', 'mine');
    await expect(f.as(mia, 'open', 'mine')).rejects.toThrow(/in use/);
    f.later(3 * 60_000);
    await f.as(mia, 'open', 'mine');
    expect([f.chromes.isOn(ada), f.chromes.isOn(mia)]).toEqual([false, true]);
    // Closed first, so it keeps its sign-ins; then its screen.
    expect(f.ended).toEqual(['google-chrome-stable', 'screen']);
    f.later(11 * 60_000);
    f.chromes.tick();
    expect(f.chromes.isOn(mia)).toBe(false);
  });
});

describe('what looks after whales on a factory', () => {
  const whale = (id: string, server = 'slack') => ({ id, name: id, steps: [{ kind: 'claude', id: 'a', name: 'A', where: 'mac', prompt: `Use mcp__${server}__post` }] }) as unknown as Sentinel;
  const failed = (used: string[] = []) => ({ id: 'run_1', state: 'failed', why: 'It said no', steps: [{ id: 'a', state: 'failed', used }] }) as unknown as RunSummary;
  function care(facts: Record<string, Omit<PlaceFacts, 'name'>>, repair: (owner: string) => void = () => undefined) {
    let now = 5_000_000;
    const went: string[] = [];
    let repairs = 0;
    const c = new FactoryCare({ dir: null, name: () => 'box', ownerOf: (s) => (s.id.startsWith('mia') ? mia : ada), facts: async (o) => facts[o] ?? { tools: [], agents: [] }, repair: async (o) => (repairs++, repair(o)), goOn: (id) => went.push(id), changed: () => undefined, now: () => now });
    return { c, went, repairs: () => repairs, later: (ms: number) => void (now += ms) };
  }
  const slack = (state: 'ready' | 'sign-in' | 'failed') => ({ tools: [{ id: 'tool-000000000001', name: 'slack', label: 'Slack', kind: 'web' as const, state }], agents: [] });

  it('asks once for all that wait, for its owner only, and lets them go on by themselves', async () => {
    const facts = { [ada]: slack('sign-in'), [mia]: slack('ready') };
    const { c, went } = care(facts);
    expect(await c.before(whale('one'), [])).toMatch(/Slack on box needs you to sign in/);
    expect(await c.before(whale('two'), [])).toMatch(/Slack/);
    expect(await c.before(whale('mias'), [])).toBeUndefined();
    // One that doesn't use it is not held up.
    expect(await c.before(whale('other', 'linear'), [])).toBeUndefined();
    expect(c.waiting(ada).map((x) => x.whales)).toEqual([['one', 'two']]);
    expect(c.waiting(mia)).toEqual([]);
    await c.recheck();
    expect(went).toEqual([]);
    facts[ada] = slack('ready');
    await c.recheck();
    expect([went, c.waiting(ada)]).toEqual([['one', 'two'], []]);
  });

  it('puts right what is safe, tells it from the whale’s own mistake, and never tries for ever', async () => {
    const facts = { [ada]: slack('failed') };
    const works = care(facts, () => void (facts[ada] = slack('ready')));
    expect(await works.c.failed(whale('one'), failed() as never, [])).toEqual({ again: expect.stringMatching(/slack/) });
    // Nothing is wrong there: the cause is the whale's to find.
    expect(await works.c.failed(whale('one'), failed() as never, [])).toBeUndefined();

    const stuck = care({ [ada]: slack('failed') });
    for (let i = 0; i < 6; i++) expect(await stuck.c.failed(whale('one'), failed() as never, [])).toBeUndefined();
    expect(stuck.repairs()).toBe(2);
    stuck.later(31 * 60_000);
    await stuck.c.failed(whale('one'), failed() as never, []);
    expect(stuck.repairs()).toBe(3);
  });
});
