import { type AskKind, BAR, type ComparedMethod, type ComparisonView, type MissedCall } from '@beluga/shared/capability-compare.js';

/** The words of the search comparison in Settings › Experimental. Pure. */

const METHOD: Readonly<Record<Exclude<ComparedMethod, 'decision'>, { readonly name: string; readonly how: string }>> = {
  bm25: { name: 'Words (BM25)', how: 'The words a tool shares with the request. Built in.' },
  semantic: { name: 'Meaning', how: 'A small model on this computer compares what they mean.' },
  hybrid: { name: 'Words and meaning', how: 'Both together.' },
  'semantic-adaptive': { name: 'Meaning, learning', how: 'It also learns from your earlier calls. Each call is ranked before it’s learned from.' },
  'hybrid-adaptive': { name: 'Words and meaning, learning', how: 'It also learns from your earlier calls. Each call is ranked before it’s learned from.' },
};

export function methodOf(method: ComparedMethod, view: Pick<ComparisonView, 'decision'>): { readonly name: string; readonly how: string } {
  if (method !== 'decision') return METHOD[method];
  const model = view.decision.picked?.replace(/^[^/]*\//, '') ?? 'Local model';
  return { name: `Local model: ${model}`, how: 'It puts the best 20 of “Words and meaning” in order. Where it refuses or is too slow, that order counts.' };
}

export const percent = (share: number): string => `${Math.round(share * 100)}%`;
export const time = (ms: number): string => (ms < 1 ? '< 1 ms' : `${Math.round(ms)} ms`);

export const KIND: Readonly<Record<AskKind, { readonly label: string; readonly uses: string }>> = {
  agent: { label: 'Agents’ searches', uses: 'These numbers use what your agents searched their tools with: the closest to a real search.' },
  owner: { label: 'Your messages', uses: `These numbers use your messages that led to a call, until there are ${BAR.calls} calls from your agents’ own searches. A message names the topic more than the action, so a real search should do better.` },
};

/** What has to be reached before Beluga proposes to search, and how far each is. Rounded down: never "there" too early. */
export function barParts({ bar }: Pick<ComparisonView, 'bar'>): ReadonlyArray<{ readonly label: string; readonly words: string; readonly share: number }> {
  const found = Math.floor(bar.top5 * 100);
  return [
    { label: 'Calls', words: `${bar.calls.toLocaleString()} of ${BAR.calls} calls`, share: Math.min(1, bar.calls / BAR.calls) },
    { label: 'Days', words: `${bar.days} of ${BAR.days} days`, share: Math.min(1, bar.days / BAR.days) },
    { label: 'Found', words: `${found}% found in the first 5, ${BAR.top5 * 100}% needed`, share: Math.min(1, bar.top5 / BAR.top5) },
  ];
}

/** Where the comparison is, or undefined when there's nothing to say. */
export function meaningWords({ meaning }: Pick<ComparisonView, 'meaning'>): string | undefined {
  const mb = (bytes: number): number => Math.round(bytes / 1e6);
  if (meaning.state === 'unsupported') return 'This computer can only search by words: the search by meaning has no build for it.';
  if (meaning.state === 'failed') return `The search by meaning couldn’t get ready: ${meaning.error ?? 'unknown error'}. Words are compared without it. Turn the experiment off and on to try again.`;
  if (meaning.state !== 'preparing') return undefined;
  const { progress } = meaning;
  return progress && progress.done < progress.total ? `Downloading the search files: ${mb(progress.done)} of ${mb(progress.total)} MB. Words are compared meanwhile.` : 'Getting the search by meaning ready. Words are compared meanwhile.';
}

/** `mcp:linear/list_issues` → list_issues, of linear. */
export function nameOf(capability: string): { readonly name: string; readonly of: string } {
  const [, kind, rest] = /^(\w+):(.*)$/.exec(capability) ?? [];
  if (kind === 'skill') return { name: rest!, of: 'skill' };
  const [server, ...tool] = (rest ?? capability).split('/');
  return tool.length ? { name: tool.join('/'), of: server! } : { name: capability, of: '' };
}

export const placeOf = ({ rank, candidates }: Pick<MissedCall, 'rank' | 'candidates'>): string => (rank ? `${rank.toLocaleString()} of ${candidates.toLocaleString()}` : 'Not found');

export function missingWords({ missing }: Pick<ComparisonView, 'missing'>): string | undefined {
  return missing?.length ? `New calls wait to be compared until these servers connect: ${missing.join(', ')}. Without their tools the numbers would look better than they are. Fix each one, or turn it off in the agent that has it.` : undefined;
}

export function leftWords({ left }: Pick<ComparisonView, 'left'>): string | undefined {
  if (!left.length) return undefined;
  const total = left.reduce((n, l) => n + l.calls, 0);
  const named = left.slice(0, 4).map((l) => `${l.server === 'skill' ? 'skills' : l.server} ${l.calls.toLocaleString()}`);
  const more = left.length > named.length ? `, and ${left.length - named.length} more` : '';
  return `${total.toLocaleString()} ${total === 1 ? 'call' : 'calls'} can’t be compared, as Beluga doesn’t reach the tool: ${named.join(', ')}${more}. Sign in to a server above to count its calls.`;
}
