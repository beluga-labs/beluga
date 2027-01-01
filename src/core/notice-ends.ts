import { allNeeds, needMatches } from '../companion/needs-you.js';
import { type DomainState, isRunning } from './store.js';
import type { Notice } from './work-store.js';
import { isOpen } from './board/model.js';
import { type Plan, planById } from './plans/model.js';
import { triageKey } from './triage/model.js';
import { workspaceOf } from './workspace-gone.js';

/**
 * When a notice has nothing left to say: its chat is archived, deleted or settled, its pull request
 * merged or closed, its task done, its question answered, its run followed by another. It leaves the
 * bell (and the phone's list, the same one) by itself, so what is listed still matters. Pure.
 */

const HOUR = 3_600_000;
/** News you never opened (a run finished, someone joined you) is old after this long. */
export const NEWS_MS = 48 * HOUR;
/** What you read goes sooner. */
export const READ_MS = 24 * HOUR;
/** A failure nothing settled. */
export const PROBLEM_MS = 7 * 24 * HOUR;

/** The state these rules read: nothing else changing can end a notice (but time). */
export const ENDS_ON = ['inbox', 'projects', 'shared', 'prs', 'setup', 'conflicts', 'triage', 'approvals', 'questions', 'gateway', 'plans', 'board', 'knocks', 'network', 'team', 'chatKnocks', 'whales', 'sentinel', 'dialogues', 'dismissedNeeds'] as const satisfies ReadonlyArray<keyof DomainState>;

const wsId = (channel: string | undefined): string | undefined => (channel?.startsWith('ws:') ? channel.slice(3) : undefined);

function expired(n: Notice, now: number): boolean {
  const age = now - n.ts;
  if (n.read) return age > READ_MS;
  // What a friend ran here is never dropped unseen, nor a message, nor what needs you.
  if (n.tag === 'ran' || n.kind === 'mentions' || n.kind === 'needsYou') return false;
  return age > (n.kind === 'problems' ? PROBLEM_MS : NEWS_MS);
}

/** Its plan is over or put away, or the milestone it's about got past it. */
function planEnded(n: Notice, was: Plan | undefined, plan: Plan | undefined): boolean {
  if (!plan) return was !== undefined;
  if (plan.closedAt || plan.archivedAt || plan.shipped) return true;
  const [, , unit = '', what] = n.key?.startsWith(`plan:${plan.id}:`) ? n.key.split(':') : [];
  if (plan.status === 'done') return unit !== 'done';
  if (what === 'conflict') return !plan.merging?.[unit]?.conflict?.stuck;
  return (what === 'failed' || what === 'yours') && Boolean(plan.runs[unit]?.passedAt);
}

/** Worktrees and tasks whose work just got done: no open task is left on them. */
function doneNow(prev: DomainState, next: DomainState): ReadonlySet<string> {
  if (prev.board.issues === next.board.issues) return new Set();
  const openIn = (s: DomainState): Set<string> => new Set(s.board.issues.filter((i) => isOpen(i.status)).flatMap((i) => [`task:${i.id}`, ...i.worktrees.map((w) => `ws:${w}`)]));
  const still = openIn(next);
  return new Set([...openIn(prev)].filter((c) => !still.has(c)));
}

/** You put the chat behind you, or its pull request did: just now, so what is said there later is listed again. */
function closedNow(prev: DomainState, next: DomainState, channel: string, id: string): boolean {
  if (prev.prs[id]?.state === 'OPEN' && next.prs[id] !== undefined && next.prs[id].state !== 'OPEN') return true;
  if (prev.triage === next.triage) return false;
  const key = triageKey(next, channel);
  return key !== undefined && Boolean(next.triage[key]?.settled) && !prev.triage[key]?.settled;
}

/** A whale's failure, once it ran well again. */
function whaleRecovered(n: Notice, state: DomainState): boolean {
  if (n.tag !== 'sentinel' || n.kind !== 'problems' || !n.key) return false;
  const id = n.key.replace(/:(failed|paused)$/, '');
  const run = state.sentinel.runs.find((r) => r.id === id);
  return run !== undefined && state.sentinel.runs.some((r) => r.sentinelId === run.sentinelId && r.state === 'done' && r.startedAt > run.startedAt);
}

/** The notices that ended between two states, by id. */
export function endedNotices(prev: DomainState, next: DomainState, now: number): readonly number[] {
  if (!next.inbox.length) return [];
  const askedIn = (s: DomainState): Set<string> => new Set([...s.approvals.map((a) => a.id), ...s.questions.map((q) => q.qid)]);
  const asked = { was: askedIn(prev), now: askedIn(next) };
  const needs = next.inbox.some((n) => n.need !== undefined) ? { was: allNeeds(prev).map((x) => x.id), now: allNeeds(next).map((x) => x.id) } : { was: [], now: [] };
  const working = next.inbox.some((n) => n.about === 'run') ? new Set(next.log.flatMap((l) => (l.type === 'agent' && isRunning(l.status) ? [l.channel] : []))) : new Set<string>();
  const done = doneNow(prev, next);

  const answered = (n: Notice): boolean => {
    if (n.ref !== undefined && asked.was.has(n.ref) && !asked.now.has(n.ref)) return true;
    const need = n.need;
    return need !== undefined && needs.was.some((id) => needMatches(id, need)) && !needs.now.some((id) => needMatches(id, need));
  };
  const placeEnded = (n: Notice): boolean => {
    const { channel } = n;
    if (channel === undefined) return false;
    if (done.has(channel) && (n.kind !== 'mentions' || channel.startsWith('task:'))) return true;
    if (channel.startsWith('task:')) return prev.board.issues.some((i) => `task:${i.id}` === channel) && !next.board.issues.some((i) => `task:${i.id}` === channel);
    const id = wsId(channel);
    if (id === undefined) return n.about === 'run' && working.has(channel);
    const place = workspaceOf(next, id);
    if (place === 'archived' || (place === 'gone' && workspaceOf(prev, id) !== 'gone')) return true;
    if (n.about === 'run' && working.has(channel)) return true;
    if (n.about === 'checks' && next.prs[id] !== undefined && next.prs[id].checks !== 'failing') return true;
    if (n.about === 'setup' && next.setup[id]?.status === 'done') return true;
    // A conflict in the worktree itself (a plan's own names its milestone).
    if (n.tag === 'conflict' && n.key === undefined && !next.conflicts[id]?.length) return true;
    // Someone's words to you there still wait to be read.
    return n.kind !== 'mentions' && closedNow(prev, next, channel, id);
  };
  const ended = (n: Notice): boolean =>
    answered(n) || placeEnded(n) || (n.plan !== undefined && planEnded(n, planById(prev.plans, n.plan), planById(next.plans, n.plan))) || whaleRecovered(n, next) || expired(n, now);
  return next.inbox.filter(ended).map((n) => n.id);
}
