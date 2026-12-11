import { type RefObject, useLayoutEffect, useRef, useState } from 'react';
import type { BranchState, BranchStep, BranchTone } from '@beluga/core/branch-state.js';
import type { MergeMethod } from '@beluga/workspaces/pr.js';
import { lastMethod, rememberMethod } from '../dialogs/native/PullRequestSheet.js';
import { Icon, type IconName } from '../components/Icon.js';
import { type ActionItem, ActionsDropdown } from '../components/SpecMenu.js';
import { Button, Tip, cx } from '../components/ui.js';
import { useActions } from '../lib/actions.js';
import { toast, useApi, useBeluga } from '../lib/beluga.js';
import { updateWords } from '@beluga/shared/update-words.js';
import { MERGE_METHODS } from '../lib/pr-checks.js';
import { showGitTrouble } from '../lib/git-trouble.js';
import { askBeforeWork } from '../lib/work-confirm.js';
import { SHIP_BUTTON_CHOICES, isShipButton } from '../lib/ship-button.js';
import { useWsBusy, whileBusy } from '../lib/ws-busy.js';
import s from './BranchControl.module.css';

const PILL_ICON: Record<BranchTone, IconName> = { merged: 'merge', ok: 'check', error: 'alert', warn: 'alert', wait: 'clock', info: 'branch', muted: 'branch' };

export type BranchFold = 'none' | 'pill' | 'all';

const STEP_ICON: Partial<Record<BranchStep['id'], IconName>> = { merge_pr: 'merge', merge: 'merge', merge_push: 'up', land: 'merge', land_on: 'merge', land_off: 'branch', merge_auto: 'clock', cancel_auto: 'x', update_branch: 'refresh', mark_ready: 'check', open_pr: 'pr', continue_after_merge: 'branch', archive: 'archive', delete: 'x', commit: 'commit', pr: 'pr', pr_draft: 'pr', pr_original: 'pr', pr_own: 'pr', push: 'up', push_main: 'up', update_main: 'download', rerun_checks: 'refresh' };

const STEP_SHORT: Partial<Record<BranchStep['id'], string>> = { pr: 'Create PR', open_pr: 'Open PR', pr_draft: 'Draft PR', pr_original: 'Create PR', pr_own: 'Own PR', pr_claude: 'Create PR', pr_custom: 'Create PR', merge_pr: 'Merge', merge: 'Merge', merge_push: 'Merge', land: 'Land', land_on: 'Straight', land_off: 'Keep', merge_auto: 'Auto-merge', merge_admin: 'Merge', cancel_auto: 'Cancel', update_branch: 'Update', mark_ready: 'Ready', review_claude: 'Review', fix_checks: 'Fix Checks', resolve_pr: 'Resolve Conflicts', merge_claude: 'Resolve Conflicts', push: 'Push', push_main: 'Push', update_main: 'Update', rerun_checks: 'Re-run' };

/**
 * A step in a word or two, for the folded toolbar: the icon alone didn't say enough ("PR" alone didn't
 * either), and a bare "Resolve" or "Fix" read as the review comments or anything at all (BLG-753).
 */
export const shortLabel = (step: BranchStep): string => STEP_SHORT[step.id] ?? step.label.replace(/…$/, '').split(' ')[0]!;

/**
 * Folded, a quiet pill (no pull request, nothing to fix: "3 changes") is only an icon that reads as
 * a warning, so it goes: its words move to the step's tip.
 */
export const pillHidden = (branch: BranchState, fold: BranchFold): boolean => fold !== 'none' && !branch.pr && Boolean(branch.steps[0]) && (branch.tone === 'muted' || branch.tone === 'info');

/** Where each way to ship sits in the menu, whichever leads: Create PR's ways, then the merges. */
const SHIP_ORDER: ReadonlyArray<BranchStep['id']> = ['pr', 'pr_claude', 'pr_draft', 'pr_original', 'merge', 'merge_push'];

/** The steps in their usual order: the pinned one back in its place among the others (BLG-1260). */
export function inPlace(steps: readonly BranchStep[]): readonly BranchStep[] {
  const rank = (id: BranchStep['id']): number => SHIP_ORDER.indexOf(id);
  const ship = steps.filter((x) => rank(x.id) >= 0).sort((a, b) => rank(a.id) - rank(b.id));
  const others = steps.filter((x) => rank(x.id) < 0);
  // The merge without GitHub sits after a Commit… that leads, as it did.
  return steps[0] && rank(steps[0].id) < 0 ? [...others.slice(0, 1), ...ship, ...others.slice(1)] : [...ship, ...others];
}

const EASE_OUT = 'cubic-bezier(0.2, 0, 0, 1)';

/**
 * When `key` changes within `scope` (the same worktree), the element eases from the width it had to its new one (the Web Animations
 * API, so nothing re-renders meanwhile).
 * Its words (`[data-swap]`) slide up into place meanwhile. With Reduce Motion, it just changes.
 */
function useSmoothWidth(ref: RefObject<HTMLElement | null>, key: string | undefined, scope: string): void {
  const width = useRef<number | undefined>(undefined);
  const shown = useRef({ key, scope });
  // Only a change in place: another worktree's button just shows.
  const changed = shown.current.scope === scope && shown.current.key !== key;
  useLayoutEffect(() => {
    const el = ref.current;
    const from = width.current;
    shown.current = { key, scope };
    if (!el) return;
    const to = el.getBoundingClientRect().width;
    width.current = to;
    if (!changed || from === undefined || Math.abs(from - to) < 1 || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    // Clipped and left-aligned while it moves: its icon stays put, and longer words don't spill out.
    el.style.overflow = 'hidden';
    el.style.justifyContent = 'flex-start';
    el.querySelector('[data-swap]')?.animate([{ opacity: 0, transform: 'translateY(5px)' }, { opacity: 1, transform: 'none' }], { duration: 280, easing: EASE_OUT });
    const run = el.animate([{ width: `${from}px` }, { width: `${to}px` }], { duration: 280, easing: EASE_OUT });
    const done = (): void => {
      el.style.removeProperty('overflow');
      el.style.removeProperty('justify-content');
    };
    run.onfinish = done;
    run.oncancel = done;
  });
}

interface BranchProps {
  wsId: string;
  branch: BranchState;
  fold?: BranchFold;
}

/**
 * Where a worktree's branch stands, as a small pill beside its name on the title line (Merged in
 * purple, Ready to merge in green, Conflicts in red…, its pull request's number too). It sits with
 * the name rather than the buttons, so the right side keeps only what you can do. It opens the pull
 * request when there is one. Folded (`pill` or `all`), it keeps its icon and number, its words in its tip.
 */
export function BranchPill({ wsId, branch, fold = 'none' }: BranchProps) {
  const actions = useActions();
  if (pillHidden(branch, fold)) return null;
  const pill = (
    <span className={cx(s.pill, s[`pill_${branch.tone}`])} data-branch-state={branch.kind}>
      <Icon name={PILL_ICON[branch.tone]} size={10} />
      {fold === 'none' ? branch.label : null}
      {branch.pr ? <span className={s.pillPr}>#{branch.pr.number}</span> : null}
    </span>
  );
  return (
    <Tip label={`${fold === 'none' ? '' : `${branch.label}: `}${branch.detail}${branch.pr ? ' · open the pull request' : ''}`}>
      {branch.pr ? (
        <button type="button" className={s.pillButton} onClick={() => actions.run({ type: 'ws', id: wsId, action: 'pr' })}>
          {pill}
        </button>
      ) : (
        pill
      )}
    </Tip>
  );
}

/**
 * The step a worktree's branch needs next, as one button. Its chevron has the other steps: one-click
 * ones (git or GitHub does them) and the ones Claude does, marked with Claude's icon. In a narrow
 * toolbar it folds: `all` keeps the step's icon and one short word ("PR", "Merge"), the full words
 * moving to its tip. Where the branch stands is the BranchPill beside the worktree's name.
 */
export function BranchControl({ wsId, branch, fold = 'none' }: BranchProps) {
  const api = useApi();
  const { client } = useBeluga();
  const actions = useActions();
  const [method, setMethod] = useState<MergeMethod>(lastMethod);
  // This worktree's, not the component's: it's the same one when you switch to another worktree.
  const busy = useWsBusy(wsId);
  const [main, ...rest] = branch.steps;
  // A new main step (one just pinned): the button eases to its new width, and its words slide in.
  const button = useRef<HTMLButtonElement>(null);
  useSmoothWidth(button, main?.id, wsId);

  const merge = (how: MergeMethod, mode?: 'auto' | 'admin'): void => {
    setMethod(how);
    rememberMethod(how);
    // Workbench says how it went (a toast), and GitHub's new state shows here.
    // Couldn't reach GitHub (gh logged out, no network): the card says why and how to fix it.
    void whileBusy(wsId, async () => showGitTrouble(wsId, await api.workbench.mergePr(wsId, { method: how, ...(mode ? { [mode]: true } : {}) }), 'none'));
  };
  const run = (step: BranchStep): void => {
    if (busy) return;
    switch (step.id) {
      case 'merge_pr':
        return merge(method);
      case 'merge_auto':
        return merge(method, 'auto');
      case 'merge_admin':
        return merge(method, 'admin');
      case 'cancel_auto':
        return void whileBusy(wsId, () => api.workbench.cancelMergeWhenReady(wsId));
      case 'push':
        // Straight to GitHub; trouble reaching it opens its card (Try Again just says it's set up).
        return void whileBusy(wsId, async () => showGitTrouble(wsId, await api.workbench.pushPr(wsId), 'none'));
      case 'rerun_checks':
        return void whileBusy(wsId, async () => showGitTrouble(wsId, await api.workbench.rerunChecks(wsId), 'none'));
      case 'update_branch':
      case 'mark_ready':
        return void whileBusy(wsId, async () => showGitTrouble(wsId, await api.workbench.prStep(wsId, step.id === 'mark_ready' ? 'ready' : 'update_branch'), 'none'));
      case 'resolve_pr':
      case 'fix_checks':
      case 'continue_after_merge':
        return askBeforeWork(wsId, step.id);
      case 'open_pr':
      case 'pr_claude':
      case 'pr_custom':
        // With your agent: the sheet, for anything extra for this one (or nothing).
        return actions.run({ type: 'ws', id: wsId, action: 'pr' });
      case 'pr':
      case 'pr_draft':
        // Straight to GitHub, no Claude in between (Workbench toasts how it went; trouble reaching GitHub opens its card).
        return void whileBusy(wsId, async () => showGitTrouble(wsId, await api.workbench.quickPr(wsId, step.id === 'pr_draft' ? { draft: true } : {}), step.id === 'pr_draft' ? 'pr_draft' : 'pr'));
      case 'pr_original':
        // Into the fork's original (BLG-727): pushed to the fork, opened there for its maintainers.
        return void whileBusy(wsId, async () => showGitTrouble(wsId, await api.workbench.quickPr(wsId, { original: true }), 'pr_original'));
      case 'pr_own':
        // A fork's PR that can't be pushed to (BLG-948): a branch and pull request of your own. Once
        // it's yours, trying again is a plain Create PR.
        return void whileBusy(wsId, async () => showGitTrouble(wsId, await api.workbench.quickPr(wsId, { own: true }), 'pr'));
      case 'merge_push':
        // The merge sheet is the confirmation: it says main goes to origin too.
        return askBeforeWork(wsId, 'merge_push');
      case 'land':
        // Straight to main, now: committed into the main folder only (not pushed); how it went is a toast, and a line in its chat.
        return void whileBusy(wsId, () => api.workspaces.land(wsId));
      case 'push_main':
        // What Straight to main committed on main goes to origin; how it went is a toast.
        return void whileBusy(wsId, () => api.git.pushMain(wsId));
      case 'update_main':
        // After a merge on GitHub: main in the main folder catches up. Updated or a fetch problem is the daemon's toast; the rest is said here.
        return void whileBusy(wsId, async () => {
          const words = updateWords(await api.git.updateMain(wsId));
          if (!words.said) toast(client, words.text, 'warn');
        });
      case 'land_on':
      case 'land_off':
        return void whileBusy(wsId, () => api.workspaces.setLandOnBase(wsId, step.id === 'land_on'));
      default:
        return actions.run({ type: 'ws', id: wsId, action: step.id });
    }
  };
  const iconOf = (step: BranchStep): IconName => (step.claude ? 'claude' : (STEP_ICON[step.id] ?? 'branch'));
  const labelOf = (step: BranchStep): string => (step.id === 'merge_pr' ? (MERGE_METHODS.find((m) => m.method === method)?.label ?? step.label) : step.label);

  // Squash, merge commit or rebase: picking one merges that way (and is remembered).
  const methods: ActionItem[] = main?.id === 'merge_pr' ? MERGE_METHODS.map((m) => ({ label: m.label, hint: m.hint, checked: m.method === method, onSelect: () => void merge(m.method) })) : [];
  // Work with no PR yet: the ways to ship carry a pin, and the pinned one is the main button (BLG-1260).
  // Settings › Workspaces has the same choice. The main way stays listed too, where it always sits,
  // so pinning another doesn't move the rows under your pointer.
  const shipIds = new Set<string>(branch.steps.map((x) => x.id));
  const pinnable = new Set<string>(branch.pr ? [] : SHIP_BUTTON_CHOICES.filter((c) => shipIds.has(c.value)).map((c) => c.value));
  const pinning = pinnable.size > 1 && main !== undefined && pinnable.has(main.id);
  const listed = pinning ? inPlace(branch.steps) : rest;
  const pinOf = (step: BranchStep): ActionItem['pin'] =>
    pinning && pinnable.has(step.id) ? { on: step.id === main?.id, label: 'Make this the main button', onLabel: 'This is the main button', onPin: () => (isShipButton(step.id) ? void api.session.setPrefs({ shipButton: step.id }) : undefined) } : undefined;
  const items: ActionItem[] = [
    ...methods,
    ...listed.map((step, i) => {
      const pin = pinOf(step);
      return { label: labelOf(step), hint: step.claude ? `Agent · ${step.hint}` : step.hint, icon: iconOf(step), ...(step.danger ? { danger: true } : {}), ...(pin ? { pin } : {}), separate: i === 0 && methods.length > 0, onSelect: () => requestAnimationFrame(() => run(step)) };
    }),
  ];
  if (!main) return null;
  const hidePill = pillHidden(branch, fold);
  const variant = main.id === 'merge_pr' || main.id === 'merge' || main.id === 'merge_push' ? 'merge' : 'primary';

  return (
    <span className={s.wrap} role="group" aria-label={`Branch: ${branch.label}`}>
      <Tip label={`${hidePill ? `${branch.detail} · ` : ''}${fold === 'all' ? `${labelOf(main)}: ` : ''}${main.claude ? `Agent · ${main.hint}` : main.hint}`}>
        <Button ref={button} size="large" variant={variant} icon={iconOf(main)} aria-label={fold === 'all' ? labelOf(main) : undefined} className={cx(s.main, items.length > 0 && s.mainSplit, branch.tone === 'error' && s.mainError, branch.tone === 'merged' && s.mainMerged)} disabled={busy} data-branch-step={main.id} data-tool-ws={wsId} onClick={() => run(main)}>
          <span className={s.swap} data-swap>
            {busy ? (fold === 'all' ? '…' : 'Working…') : fold === 'all' ? shortLabel(main) : labelOf(main)}
          </span>
        </Button>
      </Tip>
      {items.length ? (
        <ActionsDropdown items={items} align="end">
          <Button size="large" variant={variant} className={cx(s.more, branch.tone === 'error' && s.mainError, branch.tone === 'merged' && s.mainMerged)} disabled={busy} aria-label="Other steps for this branch" data-branch-more={wsId}>
            <Icon name="chevronDown" size={11} />
          </Button>
        </ActionsDropdown>
      ) : null}
    </span>
  );
}
