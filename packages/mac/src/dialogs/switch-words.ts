import type { SearchSwitchView } from '@beluga/shared/capability-switch.js';

/** The words of the search switch in Settings › Experimental. Pure. */

const count = (n: number, one: string, many: string): string => `${n.toLocaleString()} ${n === 1 ? one : many}`;

/** How it goes, with what shows harm: searches that led to nothing, tools asked for by a name that isn't there, calls that failed. */
export function seenWords({ finds, unused, calls, failed, unknown }: SearchSwitchView['seen']): string {
  if (!finds && !calls && !unknown) return 'Nothing yet. The next message you send counts.';
  return [
    `${count(finds, 'search', 'searches')}${unused ? `, ${unused.toLocaleString()} with no call after` : ''}`,
    `${count(calls, 'call', 'calls')}${failed ? `, ${failed.toLocaleString()} failed` : ''}`,
    ...(unknown ? [`${count(unknown, 'tool', 'tools')} asked for by a name the agent didn’t have`] : []),
  ].join(' · ');
}

/** What each agent keeps: the servers Beluga doesn't reach, and what an agent can't leave out. */
export function staysWords({ stays, saves }: Pick<SearchSwitchView, 'stays' | 'saves'>): string {
  const named = (why: SearchSwitchView['stays'][number]['why']): string => stays.filter((x) => x.why === why).map((x) => x.name).join(', ');
  return [
    // agent-wording: claude (what it saves is measured on Claude alone)
    ...(saves >= 1_000 ? [`The search takes about ${Math.round(saves / 1_000).toLocaleString()}k tokens off the start of a new Claude chat.`] : []),
    ...(named('sign-in') ? [`Your agents keep these servers until you sign in to them above: ${named('sign-in')}.`] : []),
    ...(named('failed') ? [`Beluga can’t connect to these, so your agents keep them: ${named('failed')}.`] : []),
    ...(named('starting') ? [`Still connecting: ${named('starting')}.`] : []),
    // agent-wording: claude (what each agent leaves out, by name)
    'Claude, Codex and OpenCode leave out their own copies. Codex keeps its ChatGPT apps and its plugins, and Copilot its skills. Antigravity and other agents get the search and keep all their own tools.',
  ].join(' ');
}
