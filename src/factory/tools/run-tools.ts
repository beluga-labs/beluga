import type { HomeOwner } from '../member-home.js';
import type { SavedTool } from './book.js';

/**
 * Whose tools a run on a factory uses. Pure.
 *
 *  - A member's own turn (a chat of theirs, their whale, what the factory covers for them): their tools,
 *    and those of the factory's own that an admin opened to everyone. One of the same name as theirs gets
 *    a name that says whose it is, so the agent can tell the two accounts apart (accountsBrief).
 *  - The factory's own work (no member's account): the factory's tools.
 *  - A member's turn that acts for nobody (someone else wrote into it, or anyone may have written what it
 *    reads): only what is open to everyone.
 */
export type ToolsFor = { readonly kind: 'factory' } | { readonly kind: 'member'; readonly peer: string } | { readonly kind: 'nobody' };

/** `turn`: whose turn it is ('' the factory's own; undefined: not one of its items). `acts`: the member the run acts for now. */
export function toolsFor(turn: string | undefined, acts: string | undefined): ToolsFor {
  if (turn === '') return { kind: 'factory' };
  if (turn === undefined) return acts === undefined ? { kind: 'factory' } : { kind: 'member', peer: acts };
  return acts === turn ? { kind: 'member', peer: turn } : { kind: 'nobody' };
}

export interface RunTool {
  readonly owner: HomeOwner;
  readonly tool: SavedTool;
  /** The name the run calls it by. */
  readonly as: string;
}

const NAME_MAX = 60;
/** The factory's own beside a member's of the same name. */
const factorys = (name: string, taken: ReadonlySet<string>): string => {
  const base = `factory-${name}`.slice(0, NAME_MAX);
  let free = base;
  for (let n = 2; taken.has(free.toLowerCase()); n++) free = `${base.slice(0, NAME_MAX - 3)}-${n}`;
  return free;
};

export function runTools(who: ToolsFor, list: (owner: HomeOwner) => readonly SavedTool[]): RunTool[] {
  const own = list('').filter((t) => t.on);
  if (who.kind === 'factory') return own.map((tool) => ({ owner: '', tool, as: tool.name }));
  const theirs = who.kind === 'member' ? list(who.peer) : [];
  // One of theirs that is off or not signed in keeps its name too: the other account never passes for it.
  const taken = new Set(theirs.map((t) => t.name.toLowerCase()));
  const all = new Set([...taken, ...own.map((t) => t.name.toLowerCase())]);
  const mine = who.kind === 'member' ? theirs.filter((t) => t.on).map((tool) => ({ owner: who.peer, tool, as: tool.name })) : [];
  return [...mine, ...own.filter((t) => t.forAll).map((tool) => ({ owner: '', tool, as: taken.has(tool.name.toLowerCase()) ? factorys(tool.name, all) : tool.name }))];
}

/** A tool of a run with whose account it is, and whether it can be used now. */
export interface RunAccount extends RunTool {
  readonly usable: boolean;
}

const hostOf = ({ tool }: RunTool): string | undefined => (tool.config.kind === 'web' ? new URL(tool.config.url).hostname.toLowerCase() : undefined);

/**
 * What a member's agent is told where a service is there twice: as the member, and as the factory.
 * Undefined: nothing is there twice, so there is nothing to choose.
 */
export function accountsBrief(tools: readonly RunAccount[], factory: string): string | undefined {
  const shared = tools.filter((t) => t.owner === '');
  const pairs = tools.filter((t) => t.owner !== '').flatMap((mine) => shared.filter((s) => s.tool.name.toLowerCase() === mine.tool.name.toLowerCase() || (hostOf(s) !== undefined && hostOf(s) === hostOf(mine))).map((theirs) => ({ mine, theirs })));
  if (!pairs.length) return undefined;
  const both = pairs.filter(({ mine, theirs }) => mine.usable && theirs.usable);
  const one = pairs.filter(({ mine, theirs }) => mine.usable !== theirs.usable);
  const line = ({ mine, theirs }: (typeof pairs)[number]): string => `- ${mine.tool.label}: \`${mine.as}\` acts as the user. \`${theirs.as}\` acts as ${factory}, an account that everyone here shares.`;
  return [
    '',
    '',
    `Two accounts for one service (tools on ${factory}):`,
    ...both.map(line),
    ...(both.length
      ? [
          'Decide which one is meant, and do not ask when it is clear. "My", "me", "from me", a private message, or their own drafts and files: the user\'s.',
          `"The team\'s", "the bot", "as ${factory}", or a report from the factory itself: the shared one. What this chat, the project or an earlier answer already says counts too.`,
          'To only read or search, use the user\'s, and the other one when it finds nothing. When it is not clear and the step sends or changes something, ask the user',
          'which account, once, and keep to the answer in this chat. If nobody can answer, use the user\'s own and say so.',
        ]
      : []),
    ...one.map((p) => `- ${p.mine.tool.label}: only \`${(p.mine.usable ? p.mine : p.theirs).as}\` works now (${p.mine.usable ? 'it acts as the user' : `it acts as ${factory}; the user\'s own, \`${p.mine.as}\`, needs them to sign in`}). Use it without asking${p.mine.usable ? '' : ', and say that it was not their own account'}.`),
    'Never change to the other account because one failed: say what failed.',
  ].join('\n');
}
