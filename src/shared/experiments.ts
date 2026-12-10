/**
 * Experimental features (Settings › Experimental): early work that's off until you turn it on,
 * except the ones in DEFAULT_ON, which are on until you turn them off. One list for the daemon (what Claude is told, what the API allows) and the screens (the pane
 * that explains each one). Browser-safe: data only.
 */

export const EXPERIMENTS = ['previews', 'capabilities', 'toolSearch'] as const;
export type Experiment = (typeof EXPERIMENTS)[number];

/** Experiments that are on by default: the switch stays, as an off switch. */
export const DEFAULT_ON: readonly Experiment[] = [];

/** How the list says "off" for an experiment that is on by default ("-<id>"). */
const offMark = (id: Experiment): string => `-${id}`;

export interface ExperimentInfo {
  readonly id: Experiment;
  readonly title: string;
  /** One sentence: what it is. */
  readonly summary: string;
  /** What changes in Beluga while it's on, a line each. */
  readonly changes: readonly string[];
  /** What it costs this computer, in plain words. */
  readonly cost: string;
  /** Other words people would search Settings with. */
  readonly keywords: string;
}

export const EXPERIMENT_INFO: Readonly<Record<Experiment, ExperimentInfo>> = {
  previews: {
    id: 'previews',
    title: 'Live previews',
    summary: 'See the React components and web pages your agent builds, drawn live in the chat, and play with them there.',
    changes: [
      'Your agent can show a component it made or changed as a live preview in its answer: React, Vue or Svelte, a web page, or your own dev server.',
      'Props are filled in from the component’s own types, and you can change each one beside it. What you change is kept.',
      'Tailwind, Next.js and your app’s providers work as in the app; your agent can add a small preview wrapper file for the providers.',
      'Each preview can pin hover and focus, switch to a dark canvas or a phone’s width, check accessibility and save a picture.',
      'Component files in Files get a Preview view. The preview follows the file: save it and the drawing updates in place.',
    ],
    keywords: 'preview component react render storybook page html props live',
    cost: 'Each preview is built on this computer when it scrolls into view, which takes a moment of CPU and some memory. Beluga lets it go when you look away, and while this is off nothing of it runs at all.',
  },
  capabilities: {
    id: 'capabilities',
    title: 'Your own connections',
    summary: 'Beluga connects to your MCP servers itself, keeps one list of them for all your agents, and measures how well a search of that list would do.',
    changes: [
      // agent-wording: claude (the two agents whose settings are read, by name)
      'Each server of your Claude and your Codex shows once below, with how it is and how many tools it has.',
      'You can sign in to a server from here, with more than one account. Each account is an entry of its own.',
      'Your agents work as before until you switch them to the search below: then they look for their tools and skills here. Their own servers and sign-ins stay set up, and Beluga never changes those.',
      'A server you turned off, or a tool you excluded, in one of your agents stays out here too.',
      'When an agent of yours used a tool or a skill, Beluga looks for it with each search method afterwards and shows below how often it was found. Your agents never see the results and never wait for them.',
      'Once a search is good enough, Beluga proposes that your agents use it. Only you can say yes.',
    ],
    keywords: 'compare ranking bm25 semantic decision model mcp server connection account sign in oauth tools skills capability search',
    cost: 'Turning it on downloads the same search files as “Semantic tool search” (about 139 MB, once, each checked against a fingerprint built into Beluga) into ~/.beluga/tool-search. Reading your tools the first time takes some minutes of CPU in the background. A server you set up with a command such as npx may download its own program when it starts. A server on this computer runs while it’s used and stops 5 minutes after. Your claude.ai connectors need a Claude Code session with no chat in it (about 250 MB of memory), which closes after a minute. Your sign-ins are kept in one file only you can read (~/.beluga/mcp-sign-ins.json). To measure the search, Beluga keeps your messages that led to a tool or a skill for 30 days in another one (~/.beluga/capability-asks.json), with secrets taken out. All of it stays on this computer. Turning this off closes every connection and deletes the messages, the results and the search files (unless “Semantic tool search” uses them too). It keeps the sign-ins until you remove them.',
  },
  toolSearch: {
    id: 'toolSearch',
    title: 'Semantic tool search',
    summary: 'Agents outside Beluga find its tools by what they mean, not only by the words they share: “get rid of that watcher” finds the tool that removes a sentinel.',
    changes: [
      'beluga_find, the search that agents outside Beluga use to reach most of its tools, ranks them with a small embedding model (bge-small) instead of only matching words. It helps most with agents that search in their own words, such as local models.',
      'Beluga’s own agents don’t change: they get their tools from their harness.',
      'Until it’s ready, and if anything fails, beluga_find keeps its built-in search and says why once.',
      'An agent can’t turn this on by itself: a change of settings asks you first.',
    ],
    keywords: 'tool search semantic embeddings beluga_find external agents mcp ratel local model ollama',
    cost: 'Turning it on downloads about 5 MB of packages (Ratel’s SDK, from npm) and a 134 MB model (from Hugging Face), each checked against a fingerprint built into Beluga, into ~/.beluga/tool-search. Getting ready then takes a minute or two of CPU once; later starts take about a second. Searches run on this computer, and nothing about them leaves it. Turning it off deletes the folder, unless “Your own connections” is on and uses it too.',
  },
};

/**
 * Whether an experiment is on in the saved list (unknown ids from a newer Beluga are kept, never on).
 * One that is on by default is on unless the list has its off mark.
 */
export function experimentOn(enabled: readonly string[] | undefined, id: Experiment): boolean {
  if (DEFAULT_ON.includes(id)) return !enabled?.includes(offMark(id));
  return Boolean(enabled?.includes(id));
}

/** Whether an experiment that ranks by meaning is on: they share one download, which goes when none is. */
export function ranksByMeaning(enabled: readonly string[] | undefined): boolean {
  return experimentOn(enabled, 'toolSearch') || experimentOn(enabled, 'capabilities');
}

/** A live check of one experiment, for the daemon to hand to the code it gates (reads the prefs at each call). */
export function experimentGate(enabled: () => readonly string[] | undefined, id: Experiment): () => boolean {
  return () => experimentOn(enabled(), id);
}

/** The list with `id` turned on or off (a new list; order kept). */
export function withExperiment(enabled: readonly string[], id: Experiment, on: boolean): string[] {
  const rest = enabled.filter((e) => e !== id && e !== offMark(id));
  if (DEFAULT_ON.includes(id)) return on ? rest : [...rest, offMark(id)];
  return on ? [...rest, id] : rest;
}
