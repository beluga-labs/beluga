import type { Actions } from '../../lib/actions.js';
import { useActions } from '../../lib/actions.js';
import { useBeluga } from '../../lib/beluga.js';
import { useMachines } from '../../machines/use-machines.js';
import type { FactoryView } from '@beluga/shared/factory.js';
import type { FactoryTab } from './page-model.js';
import { setPrefs } from '../../lib/prefs.js';
import { setPlaceFilter } from '../sidebar/place-filter.js';

/**
 * Open a factory (BLG-1587): its work is in the sidebar with yours, so this shows the sidebar's chats
 * filtered to everyone's there. With a tab (its Queue, its People), that page (BLG-1528; BLG-1588 moves them).
 */
export function openFactoryPage(actions: Pick<Actions, 'run'>, ui: { patch: (p: { settings: undefined }) => void } | undefined, id: string, tab?: FactoryTab): void {
  ui?.patch({ settings: undefined });
  if (tab) return actions.run({ type: 'view', view: { kind: 'factory', id, tab } });
  setPrefs({ sidebar: true, sidebarMode: 'chats' });
  setPlaceFilter({ whose: 'everyone', place: id, group: 'none' });
}

/**
 * Open a chat or worktree of a factory (BLG-1529) on the factory computer's own pane, where its owner,
 * Knock and Runs With show. None while the factory isn't one of the computers this Mac reaches.
 */
export function useOpenItem(factory: Pick<FactoryView, 'id'>): ((wsId: string) => void) | undefined {
  const { home } = useBeluga();
  const actions = useActions();
  const machine = useMachines(home).find((m) => factory.id.startsWith(m.id));
  if (!machine) return undefined;
  return (wsId) => actions.run({ type: 'view', view: { kind: 'machine', machine: machine.id, view: { kind: 'workspace', id: wsId, tab: 'chat' } } });
}
