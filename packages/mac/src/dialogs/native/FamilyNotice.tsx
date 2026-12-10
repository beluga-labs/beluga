import { type ReactElement, useEffect, useState } from 'react';
import { threadsGo } from '@beluga/shared/threads.js';
import type { DeletePlan } from '@beluga/workspaces/types.js';
import { findWorkspace } from '@beluga/ui/workspace-models.js';
import { useApi, useApp } from '../../lib/beluga.js';
import { sameDeep } from '../../lib/stable.js';
import { threadFamily } from '../../lib/thread-family.js';
import { count } from './pick.js';
import s from './menus.module.css';

/** How long Delete waits on the unpushed-commits check before letting you choose anyway: a busy Beluga can answer very late. */
export const DELETE_CHECK_MS = 10_000;

/** What goes with the picked chats: a plain statement, as it's no choice (core/threads/family.ts). */
export interface FamilyNotice {
  readonly box: ReactElement | null;
  /** Deleting their threads loses work: uncommitted files, or commits pushed nowhere. */
  readonly loses: boolean;
  /** Every thread's branch is checked, or the check took too long. */
  readonly checked: boolean;
}

/**
 * The part of an archive or delete dialog about the chats' threads and the worktrees in their
 * folders: how many go, how many work and would stop, and for a delete what each one would lose.
 */
export function useFamilyNotice(picked: string | readonly string[], action: 'archive' | 'delete'): FamilyNotice {
  const family = useApp((st) => {
    const f = threadFamily(st, picked, action);
    return { ...f, threads: f.ids.flatMap((id) => findWorkspace(st.projects, id) ?? []).map((w) => ({ id: w.id, name: w.name, files: w.archived ? 0 : (w.status?.changed ?? 0), branch: w.kind === 'worktree' && !w.external && Boolean(w.branch) })) };
  }, sameDeep);
  const deleting = action === 'delete';
  const { plans, done } = useDeletePlans(deleting ? family.threads.filter((t) => t.branch).map((t) => t.id) : []);
  const losses = deleting ? family.threads.flatMap((t) => ({ ...t, plan: plans.get(t.id) ?? undefined })).filter((t) => t.files || t.plan) : [];
  const one = typeof picked === 'string' || picked.length === 1;
  if (!family.count && !family.handmade.length) return { box: null, loses: false, checked: true };
  const hand = family.handmade.length;
  const box = (
    <div data-family-notice="">
      {family.count ? <p>{threadsGo(action, family, one).join(' ')}</p> : null}
      {losses.length ? (
        <>
          <p>
            <strong>Work you would lose in these threads:</strong>
          </p>
          <ul className={s.subjects}>
            {losses.map((t) => (
              <li key={t.id}>
                <strong>{t.name}</strong>: {[t.files ? count(t.files, 'uncommitted file') : '', t.plan ? `${count(t.plan.unpushed, 'commit')} pushed nowhere` : ''].filter(Boolean).join(', ')}
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {done ? null : <p className={s.muted}>Checking the threads for commits that were never pushed…</p>}
      {hand ? (
        <p>{`${hand === 1 ? 'One worktree in the chat’s folder is' : `${hand} worktrees in the chat’s folder are`} removed too. Branches stay. A worktree with uncommitted changes, or with something at work in it, is kept.`}</p>
      ) : null}
    </div>
  );
  return { box, loses: losses.length > 0, checked: done };
}

/**
 * What each worktree's branch would lose, asked once the dialog opens: the map fills as answers
 * come, and `done` is true once all answered or DELETE_CHECK_MS passed (a late answer still lands).
 */
export function useDeletePlans(ids: readonly string[]): { readonly plans: ReadonlyMap<string, DeletePlan | null>; readonly done: boolean } {
  const api = useApi();
  const key = ids.join('\n');
  const [plans, setPlans] = useState<ReadonlyMap<string, DeletePlan | null>>(new Map());
  const [late, setLate] = useState(false);
  useEffect(() => {
    let live = true;
    const timer = setTimeout(() => live && setLate(true), DELETE_CHECK_MS);
    for (const id of ids) {
      const put = (plan: DeletePlan | null): void => {
        if (live) setPlans((was) => new Map([...was, [id, plan]]));
      };
      api.workspaces.deletePlan(id).then(
        (plan) => put(plan ?? null),
        () => put(null),
      );
    }
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [api, key]);
  return { plans, done: late || ids.every((id) => plans.has(id)) };
}
