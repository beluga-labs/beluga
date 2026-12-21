import type { Bringing } from '../core/bring.js';
import type { BringProject } from '../shared/bring.js';
import type { ReadyRun } from './ready-model.js';

/**
 * The factory's side of an @mentioned project (shared/bring.ts): the project is found here by its
 * git address, whatever it's called here, or got ready with the same run Get Ready uses (ready.ts:
 * the asking member's GitHub token, the tools, the setup). The agent is then told which project it
 * is, so it never asks where it is.
 */

const POLL_MS = 300;

interface HereProject {
  readonly id: string;
  readonly name: string;
  readonly root: string;
  readonly base?: string;
}

export interface BringDeps {
  readonly computer: () => string;
  readonly projects: () => readonly HereProject[];
  readonly ready: {
    /** The project here with this git address. */
    here(origin: string): Promise<{ readonly id: string } | undefined>;
    start(origin: string): ReadyRun;
    status(id: string): ReadyRun | undefined;
  };
  /** The short commit `ref` is at in a project here. */
  readonly commit: (root: string, ref: string) => Promise<string | undefined>;
  /** The projects this conversation already works in (its own, and its worktrees'). */
  readonly worksIn: (channel: string) => ReadonlySet<string>;
  /** A line in the chat. */
  readonly tell: (channel: string, text: string) => void;
  /** Lines said already (one per chat and state of the project). */
  readonly said: Set<string>;
  readonly pollMs?: number;
}

const many = (n: number, one: string, more: string): string => `${n} ${n === 1 ? one : more}`;

/** "3 changed files and 1 commit" the sender's computer has and origin doesn't. */
function unsent(p: BringProject): string | undefined {
  const parts = [...(p.changed ? [many(p.changed, 'changed file', 'changed files')] : []), ...(p.unpushed ? [many(p.unpushed, 'commit', 'commits')] : [])];
  return parts.length ? parts.join(' and ') : undefined;
}

const doing = (run: ReadyRun, name: string): string => {
  const step = run.steps.find((s) => s.state === 'active')?.id;
  return step === 'clone' ? `Cloning ${name}` : step === 'tools' ? `Checking the tools ${name} needs` : step === 'setup' ? `Working out ${name}’s setup` : `Getting ${name} ready`;
};

/** Why it couldn't be got ready, with the one thing to do about it. */
function trouble(run: ReadyRun, name: string, computer: string): Error {
  const failed = run.steps.find((s) => s.state === 'failed');
  const why = (failed?.error ?? 'it stopped before it was done').replace(/[.\s]+$/, '');
  return new Error(`${name} couldn’t be brought to ${computer}: ${why}. Then send your message again.`);
}

async function bringOne(p: BringProject, deps: BringDeps, channel: string, say: (doing: string) => void): Promise<string> {
  const computer = deps.computer();
  const byId = (id: string | undefined): HereProject | undefined => deps.projects().find((x) => x.id === id);
  let run: ReadyRun | undefined;
  // By its address. With none to compare, the same name is the best there is.
  let at = p.origin ? byId((await deps.ready.here(p.origin))?.id) : deps.projects().find((x) => x.root && x.name.toLowerCase() === p.name.toLowerCase());
  if (!at) {
    if (!p.origin) throw new Error(`${p.name} has no git remote that ${computer} can clone. Push it to one (GitHub, for example) and set it as origin, then send your message again.`);
    run = deps.ready.start(p.origin);
    while (run.state === 'running') {
      say(doing(run, p.name));
      await new Promise((r) => setTimeout(r, deps.pollMs ?? POLL_MS));
      const next = deps.ready.status(run.id);
      if (!next) throw new Error(`${computer} stopped getting ${p.name} ready. Send your message again.`);
      run = next;
    }
    // Asking about tools: the project is here all the same, and its agent hears what's missing.
    if (run.state === 'failed') throw trouble(run, p.name, computer);
    at = byId(run.projectId);
    if (!at) throw new Error(`${computer} got ${p.name}, but it isn’t in its projects. Send your message again.`);
  }
  const base = at.base || 'HEAD';
  const commit = await deps.commit(at.root, base);
  const version = `${base}${commit ? ` (${commit})` : ''}`;
  const left = unsent(p);
  const line = `${run ? `Got ${at.name} onto ${computer}` : `${at.name} is on ${computer}`}, at ${version}.${left ? ` It doesn’t have ${left} that ${p.name} has where you sent this from: push them to work on them here.` : ''}`;
  const key = `${channel} ${at.id} ${left ?? ''}`;
  if ((run || left) && !deps.said.has(key)) {
    deps.said.add(key);
    deps.tell(channel, line);
  }
  const working = deps.worksIn(channel).has(at.id);
  return [
    `@${p.name} is the project "${at.name}" here, in ${at.root}, at ${version}.`,
    ...(left ? [`The user has ${left} of it elsewhere that aren’t pushed, so they aren’t here.`] : []),
    ...(run?.missing?.length ? [`Not installed here, and it asks for: ${run.missing.map((m) => m.words).join(', ')}.`] : []),
    ...(working ? ['This conversation works in it already.'] : [`To change its files, call mcp__beluga__work_in_project with project "${at.name}" and go on in this chat (without that tool: a thread in "${at.name}").`]),
  ].join(' ');
}

/** What a message's send waits for here. */
export function bringHere(projects: readonly BringProject[], deps: BringDeps): Bringing {
  return {
    names: projects.map((p) => p.name),
    get: async (say, channel) => {
      const got = await Promise.all(projects.map((p) => bringOne(p, deps, channel, say)));
      return `[Beluga: ${got.join(' ')} Don’t ask where it is, and don’t ask the user to share it.]`;
    },
  };
}
