import type { ChromeView } from '../../shared/factory-chrome.js';
import type { Care, Finding } from '../../shared/factory-care.js';
import type { ToolRow } from '../../shared/factory-tools.js';
import { CHROME, serverKey, type ToolNeed } from '../../core/sentinel/needs.js';
import type { Run, Sentinel } from '../../core/sentinel/model.js';

/**
 * What keeps an owner's work from going on at a factory: read from facts Beluga looked up itself, never
 * from what a page or a run said. Each finding says who can put it right: Beluga by itself (only what
 * can be done again without harm), the owner, or an admin. Pure.
 */

export interface PlaceFacts {
  readonly name: string;
  /** Undefined: this owner has none there. */
  readonly chrome?: ChromeView;
  readonly tools: readonly ToolRow[];
  /** Their own agents there, and whether each is signed in (undefined: not known). */
  readonly agents: ReadonlyArray<{ readonly agent: string; readonly signedIn?: boolean }>;
  readonly disk?: { readonly freeBytes: number; readonly minFreeBytes: number };
}

const AGENT: Readonly<Record<string, string>> = { claude: 'Claude', codex: 'Codex' };

export function findingsOf(f: PlaceFacts): Finding[] {
  const out: Finding[] = [];
  const c = f.chrome;
  if (c?.state === 'missing') out.push({ id: 'chrome:missing', part: 'chrome', of: 'Chrome', why: `Chrome isn’t installed on ${f.name} yet`, who: 'admin', fix: { do: 'page' } });
  if (c?.state === 'new' || c?.state === 'sign-in') out.push({ id: 'chrome:sign-in', part: 'chrome', of: 'Chrome', why: c.why ?? `Your Chrome on ${f.name} isn’t signed in to Claude`, who: 'you', fix: { do: 'chrome' } });
  if (c?.state === 'failed') out.push({ id: 'chrome:failed', part: 'chrome', of: 'Chrome', why: `Your Chrome on ${f.name} didn’t start${c.why ? `: ${c.why}` : ''}`, who: 'beluga', fix: { do: 'chrome' } });
  for (const t of f.tools) {
    const at = { part: 'tool' as const, of: t.name };
    const fix = (how: 'sign-in' | 'values' | 'on' | 'look') => ({ do: 'tool' as const, tool: t.id, label: t.label, how });
    if (t.state === 'sign-in') out.push({ ...at, id: `tool:${t.id}:sign-in`, why: `${t.label} on ${f.name} needs you to sign in`, who: 'you', fix: fix('sign-in') });
    else if (t.state === 'values') out.push({ ...at, id: `tool:${t.id}:values`, why: t.why ? `${t.label} doesn’t take its key any more` : `${t.label} on ${f.name} needs ${(t.missing ?? []).join(', ') || 'a key'}`, who: 'you', fix: fix('values') });
    else if (t.state === 'off') out.push({ ...at, id: `tool:${t.id}:off`, why: `${t.label} is turned off on ${f.name}`, who: 'you', fix: fix('on') });
    else if (t.state === 'failed') out.push({ ...at, id: `tool:${t.id}:failed`, why: `${t.label} doesn’t answer${t.why ? `: ${t.why}` : ''}`, who: 'beluga', fix: fix('look') });
  }
  for (const a of f.agents) if (a.signedIn === false) out.push({ id: `agent:${a.agent}`, part: 'agent', of: a.agent, why: `Your ${AGENT[a.agent] ?? a.agent} on ${f.name} is signed out`, who: 'you', fix: { do: 'agent', agent: a.agent } });
  if (f.disk && f.disk.freeBytes < f.disk.minFreeBytes) out.push({ id: 'disk', part: 'disk', of: 'disk', why: `${f.name} is almost out of disk space`, who: 'admin', fix: { do: 'page' } });
  return out;
}

const NO_SPACE = /ENOSPC|no space left/i;
const SIGNED_OUT = /not signed in|signed out|sign in again|not logged in/i;

/** Of what is wrong there, what stops this whale: something it surely uses, or what its failed run ran into. */
export function stops(findings: readonly Finding[], needs: readonly ToolNeed[], s: Pick<Sentinel, 'steps'>, run?: Pick<Run, 'why' | 'steps'>): Finding[] {
  const failed = run?.steps.find((x) => x.state === 'failed');
  const said = [run?.why, failed?.why, ...(failed?.tried ?? []).map((t) => t.why)].filter(Boolean).join('\n');
  const uses = new Set([...needs.filter((n) => n.sure).map((n) => n.key), ...(failed?.used ?? []).map((u) => (serverKey(u) === 'claudeinchrome' ? CHROME : serverKey(u)))]);
  const agents = new Set(s.steps.flatMap((st) => (st.kind === 'claude' ? [st.runtime ?? 'claude'] : [])));
  return findings.filter((f) => {
    if (f.part === 'chrome') return uses.has(CHROME);
    if (f.part === 'tool') return uses.has(serverKey(f.of));
    // Signed out only counts once a run met it: another model may do its work.
    if (f.part === 'agent') return run !== undefined && agents.has(f.of) && SIGNED_OUT.test(said);
    if (f.part === 'disk') return NO_SPACE.test(said);
    return false;
  });
}

/** How often Beluga tries the same fix by itself, and how long it then leaves it. */
export const TRIES = 2;
export const TRIES_MS = 30 * 60_000;

export interface Tried {
  readonly at: number;
  readonly n: number;
}

/** Whether it tries again now; and what is remembered of it when it does. */
export function mayTry(was: Tried | undefined, now: number): Tried | undefined {
  if (!was || now - was.at >= TRIES_MS) return { at: now, n: 1 };
  return was.n < TRIES ? { at: was.at, n: was.n + 1 } : undefined;
}

/** What waits, with one more whale for the same thing: one card, however many wait. */
export function withWaiting(list: readonly Care[], finding: Finding, whale: string, now: number): Care[] {
  const had = list.find((c) => c.finding.id === finding.id);
  const next: Care = had ? { ...had, finding, whales: [...new Set([...had.whales, whale])].slice(0, 50) } : { finding, whales: [whale], at: now };
  return had ? list.map((c) => (c === had ? next : c)) : [...list, next];
}

/** What an agent there should know before it looks for a cause elsewhere. */
export const limitsOf = (name: string): readonly string[] => [
  `You run on ${name}, a Linux computer the user’s team shares. It has no monitor and nobody sits at it.`,
  'Your user’s tools there (MCP servers) and their Chrome there are their own, signed in by them. What is on their own computer (its files, its Chrome, its programs, localhost) is not there.',
  'You can’t sign in, type a key, install a program or change who may do what: a person does that. Say which one it is, and where: Settings › Devices › the factory › My Tools There.',
  'sentinel_place_check says what is wrong there now, from facts. sentinel_place_fix does what is safe: it starts their Chrome again and tries their tools again. Look there before you blame your own steps.',
];
