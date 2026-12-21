import { describe, expect, it } from 'vitest';
import type { FactoryView } from '../src/shared/factory.js';
import { factoryWork } from '../packages/mac/src/factory/page/page-model.js';

/** The factory page's Work (BLG-1639): only what you may see, who made each, and what runs it now. */

const YOU = 'you0000000000000';
const MIA = 'mia0000000000000';
const THEO = 'theo000000000000';

const view = (role: 'admin' | 'member'): FactoryView =>
  ({
    name: 'lucebox',
    you: { peerId: YOU, role, signIns: [] },
    members: [
      { peerId: YOU, name: 'Kayra', role, online: true, running: 0, queued: 0 },
      { peerId: MIA, name: 'Mia', role: 'member', online: true, running: 0, queued: 0 },
      { peerId: THEO, name: 'Theo', role: 'member', online: false, running: 0, queued: 0 },
    ],
    items: [
      { item: { kind: 'worktree', id: 'w-mia-open' }, title: 'webhooks', project: 'bob-api', owned: { owner: MIA, access: 'open', letIn: [] }, running: true },
      { item: { kind: 'chat', id: 'c-mine-private' }, title: 'pricing', owned: { owner: YOU, access: 'private', letIn: [] }, running: false },
      { item: { kind: 'worktree', id: 'w-theo-claimed' }, title: 'add-auth', owned: { owner: THEO, access: 'claimed', letIn: [] }, running: false },
      { item: { kind: 'chat', id: 'c-theo-private' }, title: 'secret plan', owned: { owner: THEO, access: 'private', letIn: [] }, running: false },
      { item: { kind: 'chat', id: 'c-mia-let-in' }, title: 'review', owned: { owner: MIA, access: 'private', letIn: [YOU] }, running: false },
      { item: { kind: 'plan', id: 'p1' }, title: 'Not work rows', owned: { owner: MIA, access: 'open', letIn: [] }, running: false },
    ],
    queue: [{ id: 'ws:w-mia-open', what: 'webhooks', owner: MIA, runsWith: { kind: 'local', endpoint: 'http://127.0.0.1:11434', model: 'qwen3-coder:30b' }, state: 'running', position: 0, at: 1 }],
    runners: [],
  }) as unknown as FactoryView;

describe('the factory page’s Work', () => {
  it('shows a member only what they may see: not someone else’s Private, unless let in', () => {
    const ids = factoryWork(view('member')).map((r) => r.id);
    expect(ids).toEqual(['c-mine-private', 'w-mia-open', 'w-theo-claimed', 'c-mia-let-in']);
    expect(ids).not.toContain('c-theo-private');
  });

  it('shows an admin everything, as the factory does', () => {
    expect(factoryWork(view('admin')).map((r) => r.id)).toContain('c-theo-private');
  });

  it('says who made each, whether you can only watch it, and what runs it now', () => {
    const rows = new Map(factoryWork(view('member')).map((r) => [r.id, r]));
    expect(rows.get('c-mine-private')).toMatchObject({ by: 'You', mine: true, watchOnly: false });
    expect(rows.get('w-mia-open')).toMatchObject({ by: 'Mia', watchOnly: false, running: 'Running with qwen3-coder:30b on lucebox', project: 'bob-api' });
    expect(rows.get('w-theo-claimed')).toMatchObject({ by: 'Theo', access: 'claimed', watchOnly: true });
    expect(rows.get('w-theo-claimed')?.running).toBeUndefined();
  });
});
