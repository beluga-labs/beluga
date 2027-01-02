/**
 * Whales were called sentinels once. What an agent reads and calls says whale now, so that it
 * never says the old word to a person; older chats, saved prompts and outside agents still know
 * the old names. They keep working through here: a call is put in today's words before it is
 * checked or run, so an old name has no rules of its own. Nothing lists the old names to an agent.
 * Inside (files, the store, the API) it is still `sentinel`. Browser-safe.
 */

/** Only Beluga's own: another maker's server may have a `sentinel_list` too. */
const OLD_TOOL = /^(mcp__beluga(?:_[a-z]+)?__)?sentinel_(?=[a-z])/;

/** A tool by the name it has today: "mcp__beluga_sentinel__sentinel_list" → "mcp__beluga_pod__whale_list". */
export const todaysTool = (name: string): string => name.replace(OLD_TOOL, '$1whale_').replace(/^mcp__beluga_sentinel__/, 'mcp__beluga_pod__');

/** The name a tool of today had before (undefined: it never had another). */
export const oldTool = (name: string): string | undefined => {
  const old = name.replace(/^mcp__beluga_pod__/, 'mcp__beluga_sentinel__').replace(/^(mcp__beluga(?:_[a-z]+)?__)?whale_(?=[a-z])/, '$1sentinel_');
  return old === name ? undefined : old;
};

const TODAY: Readonly<Record<string, string>> = { sentinel: 'whale', sentinelId: 'whaleId' };
const INSIDE: Readonly<Record<string, string>> = { whale: 'sentinel', whaleId: 'sentinelId' };
/** Someone else's JSON (a source to read, a service's headers, a row): its keys are not ours to rename. */
const THEIRS: ReadonlySet<string> = new Set(['source', 'headers', 'row', 'cell']);

function renamed(value: unknown, names: Readonly<Record<string, string>>): unknown {
  if (Array.isArray(value)) return value.map((v) => renamed(v, names));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, v]) => {
      const to = names[key];
      return [to !== undefined && !(to in value) ? to : key, THEIRS.has(key) ? v : renamed(v, names)];
    }),
  );
}

/** Arguments or a definition as an agent reads and writes them: `whale`, `whaleId`. */
export const inTodaysWords = <T>(value: T): T => renamed(value, TODAY) as T;
/** The same as Beluga keeps them: `sentinel`, `sentinelId`. */
export const inKeptWords = <T>(value: unknown): T => renamed(value, INSIDE) as T;

/** A whale's link in an agent's words (`whale:<id>`), as phones of any version draw it. */
export const withOldLinks = (text: string): string => text.replace(/`whale:\s*([\w-]{3,80})`/g, '`sentinel:$1`');
