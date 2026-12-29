import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pretendSystem } from '../../src/core/gateway/demo-system.js';
import { takesScreenshot } from '../../src/core/gateway/serve.js';
import { MAX_AGENT_ASKS } from '../../src/core/gateway/gateway.js';
import { type Crowd, befriend, crowd, settle } from '../mesh/helpers.js';
import { type Node, node, task } from './helpers.js';

/**
 * A friend's request never runs on and on (BLG-427): turns and time, approvals asked, screenshots
 * by command, the asking Claude asking again, and how many requests one person may have open.
 */

let net: Crowd;
beforeAll(async () => {
  net = await crowd();
}, 30_000);
afterAll(async () => {
  await net?.close();
});

async function pair(a: string, b: string, extraB: Parameters<typeof node>[2] = {}): Promise<[Node, Node]> {
  const x = await node(net, a);
  const y = await node(net, b, extraB);
  await befriend(x.person, y.person);
  return [x, y];
}

describe('screenshots by command', () => {
  it('knows a command that takes a screenshot', () => {
    for (const command of ['screencapture -x /tmp/a.png', '/usr/sbin/screencapture -l1 a.png', 'cd /tmp && screencapture a.png', 'python3 -c "from PIL import ImageGrab; ImageGrab.grab()"', 'scrot out.png'])
      expect(takesScreenshot('Bash', { command }), command).toBe(true);
    for (const command of ['ls screenshots', 'cat screencapture.log', 'echo screencaptured', 'open note.txt'])
      expect(takesScreenshot('Bash', { command }), command).toBe(false);
    expect(takesScreenshot('Read', { command: 'screencapture' })).toBe(false);
  });

  it('need the screen, and count toward the 4 screenshots with the tool’s', async () => {
    const system = pretendSystem();
    const [kay, bob] = await pair('limF1', 'limF2', { system });
    kay.trust(bob.id, 'trusted');
    bob.trust(kay.id, 'full');
    const seen: Array<string | undefined> = [];
    const ok: boolean[] = [];
    const shoot = async (input: Parameters<typeof bob.claude.answer>[0]): Promise<void> => {
      const call = { command: 'screencapture -x /tmp/shot.png' };
      const veto = input.vetTool?.('Bash', call);
      seen.push(veto);
      if (!veto) ok.push(await input.canUseTool('Bash', call));
    };
    // Not asked for the screen: a command can't take one either.
    bob.claude.answer = async (input) => (await shoot(input), 'ok');
    const blind = kay.gw.ask({ person: 'limF2', ask: 'look around', by: 'agent' });
    await settle(() => task(kay, blind.id)?.state === 'done');
    expect(seen[0]).toContain("wasn't let in to see limF2's screen");

    // Asked for it: two with the tool, two by command, and then neither.
    seen.length = 0;
    bob.claude.answer = async (input) => {
      await input.taskTools!.screenshot!();
      await input.taskTools!.screenshot!();
      await shoot(input);
      await shoot(input);
      await shoot(input);
      await expect(input.taskTools!.screenshot!()).rejects.toThrow('At most 4 screenshots per request');
      return 'ok';
    };
    const look = kay.gw.ask({ person: 'limF2', ask: 'what is on screen?', needs: ['screen'], by: 'agent' });
    await settle(() => task(kay, look.id)?.state === 'done');
    expect(ok).toEqual([true, true]);
    expect(seen.slice(0, 2)).toEqual([undefined, undefined]);
    expect(seen[2]).toContain('At most 4 screenshots per request');
  }, 60_000);
});

describe('your Claude asking again', () => {
  it('one conversation’s Claude asks the same person at most MAX_AGENT_ASKS times in 10 minutes', async () => {
    const [kay, bob] = await pair('limH1', 'limH2');
    kay.trust(bob.id, 'trusted');
    bob.claude.hold();
    for (let i = 0; i < MAX_AGENT_ASKS; i++) kay.gw.ask({ person: 'limH2', ask: `open this text full screen (${i})`, by: 'agent', conversation: 'ws:abc' });
    expect(() => kay.gw.ask({ person: 'limH2', ask: 'open this text full screen, again', by: 'agent', conversation: 'ws:abc' })).toThrow(new RegExp(`${MAX_AGENT_ASKS} requests`));
    // Another conversation, you yourself, or a file: not held back.
    expect(() => kay.gw.ask({ person: 'limH2', ask: 'something else', by: 'agent', conversation: 'ws:other' })).not.toThrow();
    expect(() => kay.gw.ask({ person: 'limH2', ask: 'from me', by: 'person', conversation: 'ws:abc' })).not.toThrow();
    expect(() => kay.gw.ask({ person: 'limH2', kind: 'file', ask: '', path: '/tmp/notes.txt', by: 'agent', conversation: 'ws:abc' })).not.toThrow();
    bob.claude.open();
  }, 60_000);
});

describe('requests one person may have open', () => {
  it('5 at most: the sixth is declined', async () => {
    const [kay, bob] = await pair('limI1', 'limI2');
    kay.trust(bob.id, 'trusted');
    bob.trust(kay.id, 'full');
    bob.claude.hold();
    const sent = Array.from({ length: 6 }, (_, i) => kay.gw.ask({ person: 'limI2', ask: `job ${i}`, by: 'person' }));
    await settle(() => task(kay, sent[5]!.id)?.state === 'declined');
    await settle(() => sent.slice(0, 5).every((t) => ['working', 'queued'].includes(task(bob, t.id)?.state ?? '')));
    expect(bob.gw.book.all().filter((t) => t.direction === 'received' && !['declined', 'failed', 'done', 'cancelled'].includes(t.state))).toHaveLength(5);
    bob.claude.open();
  }, 60_000);
});
