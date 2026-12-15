import type { AppState, View } from '@beluga/core/store.js';
import type { Plan } from '@beluga/core/plans/model.js';
import type { RunSummary, Sentinel, SentinelState } from '@beluga/core/sentinel/model.js';
import { planShelf } from '../../../../src/core/plans/owner.js';
import { anyRunning, isSentinelView, sidebarLine, sidebarSentinels } from '../sentinel/sentinel-model.js';
import { type UnreadEntry, sentinelEntries } from './attention-model.js';

/**
 * The bar of places at the sidebar's foot (PlacesBar.tsx): what each tile puts in the sidebar (its
 * mode), what it says of Sentinel, and the plans that still need a row.
 */

/** What the sidebar lists: the conversations, Work's plans and boards, Sentinel's runs, or Files' folders. */
export type SidebarMode = 'chats' | 'work' | 'sentinel' | 'files';

/** A place's mark: something waits for you, something is wrong, or something runs now. */
export type PlaceMark = 'needs' | 'problem' | 'live';

const MODES: ReadonlySet<string> = new Set<SidebarMode>(['chats', 'work', 'sentinel', 'files']);
const WORK_VIEWS: ReadonlySet<View['kind']> = new Set<View['kind']>(['tasks', 'task', 'issues', 'gh_issue', 'pulls', 'actions', 'gh_run', 'plans', 'plan', 'team_plan']);

/**
 * The mode a page belongs to: Work's lists and pages, Sentinel's, Files. Any other page (a chat, the
 * Overview) belongs to none, so the sidebar stays as it is: a run's chat opened from Sentinel's
 * sidebar keeps Sentinel's list beside it.
 */
export function modeOfView(view: View): SidebarMode | undefined {
  if (WORK_VIEWS.has(view.kind)) return 'work';
  if (isSentinelView(view.kind)) return 'sentinel';
  return view.kind === 'files' ? 'files' : undefined;
}

/** A saved mode (UI prefs), or Chats for anything else. */
export const sidebarModeOf = (raw: unknown): SidebarMode => (typeof raw === 'string' && MODES.has(raw) ? (raw as SidebarMode) : 'chats');

/** Sentinel's sidebar: each sentinel by name, with its runs (the chats it had) newest first. */
export function sentinelRunGroups(state: Pick<SentinelState, 'items' | 'runs'>): ReadonlyArray<{ readonly sentinel: Sentinel; readonly runs: readonly RunSummary[] }> {
  return [...state.items]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((sentinel) => ({ sentinel, runs: state.runs.filter((r) => r.sentinelId === sentinel.id).sort((a, b) => b.startedAt - a.startedAt) }));
}

/** How full a plan's bar is: its tasks done of all (none yet: empty). */
export const planShare = (done: number, total: number): number => (total > 0 ? Math.min(1, Math.max(0, done / total)) : 0);

/**
 * Sentinel's mark and hint. The sentinels have no rows in the sidebar, so the mark stands for all of
 * them, what matters most first, and the hint names the ones it is about.
 */
export function sentinelPlace(state: Parameters<typeof sentinelEntries>[0]): { readonly tip: string; readonly mark?: PlaceMark } {
  const line = sidebarLine(state.sentinel);
  if (!state.sentinel.enabled) return { tip: line.text };
  const all = sidebarSentinels(state.sentinel);
  // Its run waits for you, or the run's agent asks you something while the run goes on.
  const asking = new Set(sentinelEntries(state).flatMap((e: UnreadEntry) => (e.kind === 'sentinel' ? [e.sentinel.id] : [])));
  const needs = all.filter((x) => x.needs || asking.has(x.sentinel.id));
  const broken = all.filter((x) => x.broken);
  const failed = all.filter((x) => x.failed && !x.broken);
  const live = all.filter((x) => x.live && !needs.includes(x));
  const mark: PlaceMark | undefined = needs.length ? 'needs' : broken.length || failed.length ? 'problem' : live.length || anyRunning(state.sentinel) ? 'live' : undefined;
  const tip = [
    needs.length ? `${names(needs)} ${needs.length === 1 ? 'waits' : 'wait'} for you` : '',
    broken.length ? `${names(broken)}: ${broken[0]!.broken}` : '',
    failed.length ? `${names(failed)}: the last run failed` : '',
    live.length ? `${names(live)} ${live.length === 1 ? 'is' : 'are'} running` : '',
    // Its problem is one of those above, named.
    line.problem ? '' : line.text,
  ];
  return { tip: tip.filter(Boolean).join(' · '), ...(mark ? { mark } : {}) };
}

/**
 * The running plans to list under Your Mac, the latest first: all of them, or (with the categories
 * on, which list every plan of a project Beluga has) only those whose project is gone.
 */
export function plansWithoutRow(state: Pick<AppState, 'plans' | 'projects'>, categories: boolean): readonly Plan[] {
  const shelves = new Set(categories ? state.projects.map((p) => p.id) : []);
  return state.plans.plans
    .filter((x) => x.status === 'active' && !x.movedTo && !x.closedAt && !shelves.has(planShelf(x)))
    .sort((a, b) => (b.approvedAt ?? b.createdAt) - (a.approvedAt ?? a.createdAt));
}

/** "Morning brief", "Morning brief and Update deps", "Morning brief and 2 more". */
function names(list: ReadonlyArray<{ readonly sentinel: { readonly name: string } }>): string {
  const [first, second] = list;
  if (!first) return '';
  if (!second) return first.sentinel.name;
  return list.length === 2 ? `${first.sentinel.name} and ${second.sentinel.name}` : `${first.sentinel.name} and ${list.length - 1} more`;
}
