import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Crowd, befriend, crowd, settle } from '../mesh/helpers.js';
import { type Node, node, task } from './helpers.js';

/**
 * A request replayed later (BLG-1077): a mailbox handing over a copy it kept, after the task has gone
 * from the list (KEEP_TASKS newer ones) and a restart has forgotten the frame ids. It never runs twice.
 */

let net: Crowd;
beforeAll(async () => {
  net = await crowd();
}, 30_000);
afterAll(async () => {
  await net?.close();
});

type Inject = { onFrame: (from: string, via: 'mesh' | 'room', raw: unknown) => void; courier: { seen: Map<string, Set<string>> } };

/** What reached this gateway, as it came. */
function tap(n: Node): unknown[] {
  const seen: unknown[] = [];
  const gw = n.gw as unknown as Inject;
  const real = gw.onFrame.bind(gw);
  gw.onFrame = (from, via, raw) => {
    seen.push(raw);
    real(from, via, raw);
  };
  return seen;
}

const requestIn = (frames: unknown[], id: string): Record<string, unknown> => {
  const hit = frames.find((f) => (f as { m?: { t?: string; id?: string } }).m?.t === 'task_request' && (f as { m: { id: string } }).m.id === id) as { m: Record<string, unknown> };
  return hit.m;
};

describe('a replayed request', () => {
  it('runs once, even after its task left the list and the frame ids were forgotten', async () => {
    const kay = await node(net, 'repA1');
    const bob = await node(net, 'repA2');
    await befriend(kay.person, bob.person);
    kay.trust(bob.id, 'trusted');
    bob.trust(kay.id, 'trusted');
    const frames = tap(bob);
    const t = kay.gw.ask({ person: 'repA2', ask: 'say hi', by: 'agent' });
    await settle(() => task(kay, t.id)?.state === 'done');
    expect(bob.claude.runs).toHaveLength(1);
    const original = requestIn(frames, t.id);
    // 200 newer tasks later, after a restart: the task and the frame ids are gone.
    bob.gw.book.remove(t.id);
    (bob.gw as unknown as Inject).courier.seen.clear();
    (bob.gw as unknown as Inject).onFrame(kay.id, 'mesh', { f: 'replayed-frame-0001', m: original });
    await new Promise((r) => setTimeout(r, 300));
    expect(bob.claude.runs).toHaveLength(1);
    expect(task(bob, t.id)).toBeUndefined();
  }, 60_000);

  it('is refused when older than its sender would still send it', async () => {
    const kay = await node(net, 'repB1');
    const bob = await node(net, 'repB2');
    await befriend(kay.person, bob.person);
    kay.trust(bob.id, 'trusted');
    bob.trust(kay.id, 'trusted');
    const frames = tap(bob);
    const t = kay.gw.ask({ person: 'repB2', ask: 'say hi', by: 'agent' });
    await settle(() => task(kay, t.id)?.state === 'done');
    const stale = { ...requestIn(frames, t.id), id: 't_never-seen-before-01', ts: Date.now() - 9 * 24 * 60 * 60 * 1000 };
    (bob.gw as unknown as Inject).onFrame(kay.id, 'mesh', { f: 'replayed-frame-0002', m: stale });
    await new Promise((r) => setTimeout(r, 300));
    expect(bob.claude.runs).toHaveLength(1);
    expect(task(bob, 't_never-seen-before-01')).toBeUndefined();
  }, 60_000);
});
