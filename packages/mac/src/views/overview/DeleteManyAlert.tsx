import { Alert } from '../../components/Alert.js';
import { useDeletePlans, useFamilyNotice } from '../../dialogs/native/FamilyNotice.js';
import type { OverviewItem } from './overview-model.js';
import { deleteWords, needsUnpushedCheck, pickedWords, unpushedLosses } from './overview-selection.js';
import m from '../../dialogs/native/menus.module.css';

/**
 * "Delete these for good?" for several Overview rows at once: what goes, which worktrees would
 * lose commits nobody pushed (named, before you can say yes), and the threads that go with them.
 */
export function DeleteManyAlert({ items, onCancel, onDelete }: { items: readonly OverviewItem[]; onCancel: () => void; onDelete: () => void }) {
  const family = useFamilyNotice(
    items.map((i) => i.ws.id),
    'delete',
  );
  const { plans, done: own } = useDeletePlans(items.filter(needsUnpushedCheck).map((i) => i.ws.id));
  const done = own && family.checked;
  const losses = unpushedLosses(items, plans);
  const loses = losses.length > 0 || family.loses;
  const what = pickedWords(items);
  const live = items.filter((i) => !i.archived && i.ws.kind === 'worktree').length;
  return (
    <Alert
      icon="alert"
      tone="danger"
      title={loses ? `Delete ${what} and unpushed work?` : `Delete ${what} permanently?`}
      message={
        <>
          <p>{deleteWords(items)}</p>
          {losses.length ? (
            <>
              <p>
                {losses.length === 1 ? 'This one has' : 'These have'} commits that were never pushed or merged. Deleting loses them:
              </p>
              <ul className={m.subjects}>
                {losses.map((l) => (
                  <li key={l.id}>
                    <strong>{l.name}</strong>: {l.plan.unpushed} {l.plan.unpushed === 1 ? 'commit' : 'commits'} on <code>{l.plan.branch}</code>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          <p>You can’t undo this.{live ? ` To keep the work, archive ${items.length === 1 ? 'it' : 'them'} instead.` : ''}</p>
          {!done ? <p className={m.muted}>Checking for commits that were never pushed…</p> : null}
        </>
      }
      confirm={{ label: loses ? 'Delete Anyway' : 'Delete', destructive: true, disabled: !done, onClick: onDelete }}
      onCancel={onCancel}
    >
      {family.box}
    </Alert>
  );
}
