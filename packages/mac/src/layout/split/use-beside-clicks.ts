import { useEffect } from 'react';
import { useActions } from '../../lib/actions.js';
import { useBeluga } from '../../lib/beluga.js';
import { openChatBeside, viewOfRow } from './split-actions.js';

/**
 * ⌥-click a chat in the sidebar: it opens beside the one on screen (BLG-1498), as ⌥-click opens a
 * file to the side in an editor. The row's own click (and the selection's ⌘ and ⇧) never sees it.
 */
export function useBesideClicks(): void {
  const { client } = useBeluga();
  const actions = useActions();
  useEffect(() => {
    const click = (e: MouseEvent): void => {
      if (!e.altKey || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0 || !(e.target instanceof Element)) return;
      // A row's own buttons (its fold arrow, its menu) keep their ⌥-click.
      if (e.target.closest('button, a, input, [data-no-drag]')) return;
      const row = e.target.closest<HTMLElement>('nav[aria-label="Sidebar"] [data-chat-row]');
      const view = viewOfRow(row?.dataset.chatRow);
      if (!view) return;
      e.preventDefault();
      e.stopPropagation();
      openChatBeside(client, actions, view);
    };
    window.addEventListener('click', click, true);
    return () => window.removeEventListener('click', click, true);
  }, [client, actions]);
}
