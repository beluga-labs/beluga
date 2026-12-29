import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { encodeFrame, parseClientFrame } from '../src/ipc/protocol.js';
import { ownDevicesPort } from '../src/machines/own-devices.js';

/** The link this daemon opens itself for a move or a board task (no page of that computer open). */

class Link extends EventEmitter {
  isOpen = true;
  constructor(private readonly drops: ReadonlySet<string>) {
    super();
  }
  send(text: string): void {
    const f = parseClientFrame(text);
    const say = (frame: object): void => queueMicrotask(() => void this.emit('message', encodeFrame(frame as never)));
    if (f?.t === 'hello') say({ t: 'welcome', clientId: 'x', version: '1', ipc: 1, snapshot: {}, seq: 0, clients: 1 });
    if (f?.t !== 'call') return;
    if (this.drops.has(f.method)) return void queueMicrotask(() => this.close());
    say({ t: 'result', id: f.id, ok: true, value: f.method === 'workspaces.startWorktree' ? 'wt-1' : 'ok' });
  }
  close(): void {
    this.isOpen = false;
    this.emit('close', 1006);
  }
}

describe('a daemon’s own link to another computer', () => {
  it('says which worktree it made there, so its .env files are offered, and opens again after a drop', async () => {
    const made: string[][] = [];
    const drops = new Set<string>();
    let opened = 0;
    const record = { name: 'mini' };
    const port = ownDevicesPort({ book: { get: () => record as never }, drives: () => true, openLink: async () => (opened++, new Link(drops) as never), list: () => [], madeThere: (id, ws) => void made.push([id, ws]) }, { version: '1' });
    await port.link!('m1', async (remote) => {
      await remote.call('workspaces.startWorktree', 'p', 'do it');
      drops.add('workspaces.moveLand');
      await expect(remote.call('workspaces.moveLand', 'token')).rejects.toThrow(/may have run there/);
      drops.clear();
      expect(await remote.call('workspaces.moveCheck', 'w')).toBe('ok');
    });
    expect(made).toEqual([['m1', 'wt-1']]);
    expect(opened).toBe(2);
  });
});
