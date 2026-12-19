import { setPrefs } from '../../lib/prefs.js';
import { setPlaceFilter } from './place-filter.js';

/**
 * Show a factory's work (BLG-1587): it is in the sidebar with yours, so this closes Settings and shows
 * the sidebar's chats filtered to everyone's there.
 */
export function showFactoryWork(ui: { patch: (p: { settings: undefined }) => void } | undefined, id: string): void {
  ui?.patch({ settings: undefined });
  setPrefs({ sidebar: true, sidebarMode: 'chats' });
  setPlaceFilter({ whose: 'everyone', place: id, group: 'none' });
}
