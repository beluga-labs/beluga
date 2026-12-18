import { channelOf } from '@beluga/core/store.js';
import { type FactoryItem, type FactoryView, mayWork } from '@beluga/shared/factory.js';
import { useApp, useMachine } from '../../lib/beluga.js';
import { useFactories } from '../join/factories.js';
import { youIn } from '../page/page-model.js';

/**
 * The factory item on this page (BLG-1529): a chat, worktree, plan or sentinel on a factory you're in,
 * opened on that computer's pane (its id starts the factory's). Undefined anywhere else, so nothing
 * of a factory shows on your own work.
 */
export interface FactoryItemHere {
  readonly factory: FactoryView;
  readonly item: FactoryItem;
  readonly you: string | undefined;
  readonly mine: boolean;
  /** You may type and act in it (open, yours, or you were let in). */
  readonly mayWork: boolean;
}

export function useFactoryItem(): FactoryItemHere | undefined {
  const machine = useMachine();
  const channel = useApp((st) => channelOf(st.view));
  const self = useApp((st) => st.network.self?.peerId);
  const factories = useFactories();
  if (!machine || !channel.startsWith('ws:')) return undefined;
  const id = channel.slice(3);
  const factory = factories.find((f) => f.id.startsWith(machine));
  const item = factory?.items.find((it) => it.item.id === id);
  if (!factory || !item) return undefined;
  const you = youIn(factory, self);
  return { factory, item, you, mine: item.owned.owner === you, mayWork: you ? mayWork(item.owned, you) : item.owned.access === 'open' };
}

/** The factory this page is on (any page of its computer), for the Runs With chip. */
export function useFactoryHere(): FactoryView | undefined {
  const machine = useMachine();
  const factories = useFactories();
  return machine ? factories.find((f) => f.id.startsWith(machine)) : undefined;
}
