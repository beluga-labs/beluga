import { useEffect } from 'react';
import { Icon } from '../components/Icon.js';
import { useApp, useBeluga } from './beluga.js';
import { showUndo, undoKey, undoNow, useUndoable } from './undo.js';
import s from './UndoBar.module.css';

/**
 * The Undo bar: for a few seconds after you settle a chat, put it off till later or archive it,
 * what you did and Undo (⌘Z does the same). A new one replaces the last. The archive's comes
 * from the daemon (its toast carries the undo), so every way to archive offers it.
 */
export function UndoBar() {
  const shown = useUndoable();
  useUndoKeys();
  useArchiveUndo();
  if (!shown?.bar) return null;
  return (
    <div className={s.wrap} role="status" aria-live="polite">
      <div key={shown.id} className={s.toast} data-undo-bar="">
        <Icon name="check" size={13} className={s.icon} />
        <span className={s.text}>{shown.text}</span>
        <button type="button" className={s.undo} onClick={undoNow}>
          Undo
        </button>
      </div>
    </div>
  );
}

function useUndoKeys(): void {
  useEffect(() => {
    window.addEventListener('keydown', undoKey);
    return () => window.removeEventListener('keydown', undoKey);
  }, []);
}

/** The daemon's "Archived…" for an archive you asked for here: Undo restores it. */
function useArchiveUndo(): void {
  const { client } = useBeluga();
  const toast = useApp((st) => st.toast);
  useEffect(() => {
    const undo = toast?.undo;
    if (undo?.kind !== 'restore_ws') return;
    const name = client.store.getState().projects.flatMap((p) => p.workspaces).find((w) => w.id === undo.id)?.name;
    showUndo(name ? `Archived ${name}` : 'Archived', () => void client.api.workspaces.restore(undo.id), { bar: true });
  }, [toast, client]);
}
