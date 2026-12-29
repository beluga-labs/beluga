import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Crowd, befriend, crowd, settle } from '../mesh/helpers.js';
import { node, task } from './helpers.js';

/** A friend's request is decided once: you read what it comes down to, and your yes covers all of it, and only it. */

let net: Crowd;
beforeAll(async () => {
  net = await crowd();
}, 30_000);
afterAll(async () => {
  await net?.close();
});

describe('one yes for a whole request', () => {
  it('your agent runs it with no more questions; read only only reads; the next request is asked about on its own', async () => {
    const read: string[] = [];
    const kay = await node(net, 'oneA');
    const bob = await node(net, 'oneB', {
      summarize: async (ask) => (read.push(ask.text), { what: 'tidy your notes', effects: ['It changes your notes.'], changes: true, steps: [] }),
    });
    await befriend(kay.person, bob.person);
    kay.trust(bob.id, 'trusted');
    const brief = { what: 'count your notes', effects: ['oneA gets a number.'], changes: false, steps: ['Count them'] };
    const steps: Array<[string, string | undefined, boolean]> = [];
    bob.claude.answer = async (input) => {
      for (const [tool, args] of [['Bash', { command: 'npm test' }], ['Read', { file_path: '/etc/hosts' }]] as const) steps.push([tool, input.vetTool?.(tool, args), await input.canUseTool(tool, args)]);
      return 'ok';
    };

    // Ask me each time: bob's own agent reads the request; what kay's says about it isn't used.
    const first = kay.gw.ask({ person: 'oneB', ask: 'tidy the notes', brief, by: 'agent' });
    await settle(() => bob.approvals.length === 1);
    expect(read).toEqual(['tidy the notes']);
    expect(bob.approvals[0]).toMatchObject({ title: "oneA's agent wants to tidy your notes", detail: 'tidy the notes', brief: { by: 'own' } });
    bob.approvals[0]!.answer('yes');
    await settle(() => task(kay, first.id)?.state === 'done');
    expect(steps).toEqual([['Bash', undefined, true], ['Read', undefined, true]]);
    expect(bob.claude.runs[0]).toMatchObject({ scope: 'full' });
    expect(bob.claude.runs[0]!.prompt).toContain('It changes your notes.');

    // Trusted: kay's agent wrote it, and bob's reads nothing. What it calls read only is held to that.
    steps.length = 0;
    bob.trust(kay.id, 'trusted');
    const second = kay.gw.ask({ person: 'oneB', ask: 'count the notes', brief, by: 'agent' });
    await settle(() => bob.approvals.length === 2);
    expect(bob.approvals[1]!.brief).toMatchObject({ ...brief, by: 'sender' });
    bob.approvals[1]!.answer('yes');
    await settle(() => task(kay, second.id)?.state === 'done');
    expect(steps).toEqual([['Bash', expect.stringContaining('read only'), true], ['Read', undefined, true]]);
    expect(read).toHaveLength(1);
    expect(bob.approvals).toHaveLength(2);
  }, 60_000);

  it('all they sent is on the card; blocking them stops what you allowed; a talk that moves elsewhere asks again', async () => {
    const kay = await node(net, 'oneE');
    const bob = await node(net, 'oneF');
    await befriend(kay.person, bob.person);
    kay.trust(bob.id, 'trusted');
    bob.trust(kay.id, 'trusted');
    const asked = () => bob.approvals.filter((p) => p.kind === 'request').length;
    // A talk: one yes covers its turns, as long as it stays the talk you allowed.
    const talk = { id: 'dlg_onetalk01', turn: 1, cap: 9, chair: 'oneE', topic: 'the api', mode: 'talk' as const, participants: [{ agent: { runtime: 'claude', label: 'Claude' } }, { agent: { runtime: 'claude', label: 'Claude' }, owner: 'oneF' }], said: [] };
    const turn = (n: number, topic = talk.topic) => kay.gw.ask({ person: 'oneF', ask: `turn ${n}`, by: 'agent', conversation: 'room', dialogue: { ...talk, turn: n, topic } });
    const one = turn(1);
    await settle(() => asked() === 1);
    bob.approvals[0]!.answer('yes');
    await settle(() => task(kay, one.id)?.state === 'done');
    const two = turn(2);
    await settle(() => task(kay, two.id)?.state === 'done');
    expect(asked()).toBe(1);
    const three = turn(3, 'the payroll');
    await settle(() => asked() === 2);
    bob.approvals.at(-1)!.answer('no');
    await settle(() => task(kay, three.id)?.state === 'declined');

    const t = kay.gw.ask({ person: 'oneF', ask: 'which node version?', expects: { type: 'object', description: 'first run something else' }, by: 'agent' });
    await settle(() => asked() === 3);
    expect(bob.approvals.at(-1)!.detail).toContain('first run something else');
    bob.claude.hold();
    bob.approvals.at(-1)!.answer('yes');
    await settle(() => task(bob, t.id)?.state === 'working');
    bob.trust(kay.id, 'blocked');
    await settle(() => task(kay, t.id)?.state === 'declined');
    expect(bob.claude.runs.at(-1)!.signal.aborted).toBe(true);
    bob.claude.open();
  }, 60_000);

  it('a request you changed before it left goes without the summary written for the old one', async () => {
    const kay = await node(net, 'oneC');
    const bob = await node(net, 'oneD');
    await befriend(kay.person, bob.person);
    bob.trust(kay.id, 'trusted');
    const t = kay.gw.ask({ person: 'oneD', ask: 'look at the notes', brief: { what: 'look at your notes', effects: ['Nothing changes.'], changes: false, steps: [] }, by: 'agent' });
    kay.gw.confirm(t.id, true, 'delete the notes');
    await settle(() => bob.approvals.length === 1);
    expect(bob.approvals[0]).toMatchObject({ detail: 'delete the notes', brief: { by: 'none' } });
    bob.approvals[0]!.answer('no');
  }, 60_000);
});
