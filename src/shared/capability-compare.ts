/**
 * What the silent comparison shows (Settings › Experimental; src/capabilities/comparison.ts): how well
 * each ranking method would have found the tools and skills your agents then used. Browser-safe.
 */

/**
 * `agent`: the words an agent searched its tools with (Claude Code's ToolSearch). Closest to what a
 * search gets after the switch. `owner`: your message in the turn that led to the call. It names the
 * topic more than the action, so a search does worse with it than it would in real use.
 */
export const ASK_KINDS = ['agent', 'owner'] as const;
export type AskKind = (typeof ASK_KINDS)[number];

export const COMPARED_METHODS = ['bm25', 'semantic', 'hybrid', 'semantic-adaptive', 'hybrid-adaptive', 'decision'] as const;
export type ComparedMethod = (typeof COMPARED_METHODS)[number];

/** What has to be true before Beluga proposes the switch. */
export const BAR = { calls: 100, days: 7, top5: 0.9 } as const;

export interface MethodScore {
  readonly method: ComparedMethod;
  readonly calls: number;
  /** Shares from 0 to 1. */
  readonly top1: number;
  readonly top5: number;
  /** The middle time of one search. */
  readonly ms: number;
}

export interface MissedCall {
  readonly capability: string;
  readonly at: number;
  readonly project?: string;
  /** Its place, 0 when it wasn't found. */
  readonly rank: number;
  readonly candidates: number;
  readonly above: readonly string[];
}

export interface Comparison {
  /** The kind the numbers for the bar use: what agents searched with, once there is enough of it. */
  readonly kind: AskKind;
  readonly scores: Readonly<Record<AskKind, readonly MethodScore[]>>;
  /** The method the search would use. */
  readonly best?: ComparedMethod;
  readonly bar: { readonly calls: number; readonly days: number; readonly top5: number; readonly met: boolean };
  /** The best method's misses, the last first. */
  readonly missed: readonly MissedCall[];
  /** Calls that can't be compared, as their capability isn't in the catalog: by server (`skill` for skills), most first. Beluga isn't signed in there, it's off or it's gone. */
  readonly left: ReadonlyArray<{ readonly server: string; readonly calls: number }>;
  /** Servers that don't connect: calls in their projects wait until they do, or are turned off. */
  readonly missing?: readonly string[];
}

/** A model on this computer that can put the best matches of the search in order. */
export interface DecisionModelChoice {
  /** "<endpoint id>/<model>". */
  readonly value: string;
  readonly label: string;
}

export interface DecisionModelView {
  /** The models of your local servers on this computer that answer now. */
  readonly choices: readonly DecisionModelChoice[];
  readonly picked?: string;
  /** The picked one's server answers now. */
  readonly answers?: boolean;
}

export interface ComparisonView extends Comparison {
  readonly on: boolean;
  /** It reads past conversations or ranks now: ask again soon. */
  readonly busy: boolean;
  /** Ranking by meaning. `unsupported`: this computer has no build of it, so BM25 is the one method. */
  readonly meaning: { readonly state: 'idle' | 'preparing' | 'ready' | 'failed' | 'unsupported'; readonly progress?: { readonly done: number; readonly total: number }; readonly error?: string };
  readonly decision: DecisionModelView;
}
