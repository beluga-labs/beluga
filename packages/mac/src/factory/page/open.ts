import type { Actions } from '../../lib/actions.js';
import type { FactoryTab } from './page-model.js';

/** Open a factory's page (BLG-1528), from the sidebar, People or Settings (which closes for it). */
export function openFactoryPage(actions: Pick<Actions, 'run'>, ui: { patch: (p: { settings: undefined }) => void } | undefined, id: string, tab?: FactoryTab): void {
  ui?.patch({ settings: undefined });
  actions.run({ type: 'view', view: { kind: 'factory', id, ...(tab ? { tab } : {}) } });
}
