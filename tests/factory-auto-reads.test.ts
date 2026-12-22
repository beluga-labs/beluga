import { describe, expect, it } from 'vitest';
import { ownerReadWhy } from '../packages/mac/src/factory/item/owner-actions.js';
import { toastsFailure } from '../src/ipc/client.js';
import type { FactoryItem, FactoryView } from '../src/shared/factory.js';

/** Watching another member's chat: what the page reads by itself is never asked for, so nothing is refused over and over. */

const members: FactoryView['members'] = [
  { peerId: 'kayra', name: 'Kayra', role: 'member', online: true, running: 0, queued: 0 },
  { peerId: 'mia', name: 'Mia', role: 'member', online: true, running: 0, queued: 0 },
];
const side = (you: string, over: Partial<FactoryItem['owned']> = {}, role: 'member' | 'admin' = 'member') => ({
  factory: { you: { peerId: you, role, signIns: [] }, members },
  item: { owned: { owner: 'kayra', access: 'open' as const, letIn: [], ...over } },
  you,
});
const POLLED = ['agent.steps', 'workspaces.scratch', 'workbench.setupLog', 'workbench.prConversation', 'workbench.excerpt', 'preview.open'] as const;

describe('what a chat’s page reads by itself on a factory', () => {
  it.each(POLLED)('%s: not for a watcher, also on an Open chat; for its owner, whoever is let in and an admin', (method) => {
    expect(ownerReadWhy(side('mia'), method)).toBe('Only Kayra, people they let in, or an admin can see this');
    expect(ownerReadWhy(side('mia', { access: 'claimed' }), method)).toBeDefined();
    expect(ownerReadWhy(side('kayra'), method)).toBeUndefined();
    expect(ownerReadWhy(side('mia', { letIn: ['mia'] }), method)).toBeUndefined();
    expect(ownerReadWhy(side('mia', {}, 'admin'), method)).toBeUndefined();
  });

  it('a refused repeating read raises no toast; something done on purpose still does', () => {
    expect(POLLED.map(toastsFailure)).toEqual(POLLED.map(() => false));
    expect([toastsFailure('session.stopAgent'), toastsFailure('workspaces.archive'), toastsFailure('session.submit')]).toEqual([true, true, true]);
  });
});
