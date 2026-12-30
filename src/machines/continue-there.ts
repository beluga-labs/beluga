import type { SentId } from '../shared/bring.js';
import type { RunsWith } from '../shared/factory.js';
import { continueOn } from './move.js';
import { type MoveCaller, canBeSent, onlyHere, sendProject } from './move-plan.js';

/**
 * Continue On from the daemon itself (BLG-1536): the chat's agent asked to move its worktree to
 * another computer of yours or a factory (continue_on). The same move the app makes (move.ts), with
 * this daemon as one end and a link to the other computer as the other: its project got ready there
 * first (found by its origin, else cloned), then its branch, changes not committed, scratch folder
 * and conversation. It waits for the agent's turn to end, so the move happens after the reply.
 */

export interface ContinueThereInput {
  /** This daemon. */
  readonly local: MoveCaller;
  /** The other computer's daemon, over its link. */
  readonly remote: MoveCaller;
  readonly workspaceId: string;
  readonly fromName: string;
  readonly toName: string;
  /** To a factory: Open there if asked (else Private), and what it runs with there. */
  readonly arrive?: { readonly access?: 'open' | 'private'; readonly runsWith?: RunsWith };
  readonly onStep?: (words: string) => void;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly pollMs?: number;
  readonly waitMs?: number;
}

interface ReadyLike {
  readonly id: string;
  readonly state: string;
  readonly projectId?: string;
  readonly steps?: ReadonlyArray<{ readonly id?: string; readonly label?: string; readonly detail?: string; readonly error?: string; readonly state?: string }>;
}

const READY_POLL_MS = 1_000;
/** Getting a project ready there (a clone, its tools) takes at most this long. */
const READY_MS = 30 * 60_000;

/** → the new worktree's id there. */
export function continueThere(input: ContinueThereInput): Promise<string> {
  const sleep = input.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  return continueOn({
    from: input.local,
    to: input.remote,
    workspaceId: input.workspaceId,
    fromPlace: { name: input.fromName },
    toPlace: { name: input.toName },
    wait: true,
    projectThere: (project, id) => readyThere(input.remote, input.toName, project, sleep, input.pollMs ?? READY_POLL_MS, { caller: input.local, workspaceId: id }),
    ...(input.arrive ? { arrive: input.arrive } : {}),
    ...(input.onStep ? { onStep: input.onStep } : {}),
    ...(input.pollMs ? { pollMs: input.pollMs } : {}),
    ...(input.waitMs ? { waitMs: input.waitMs } : {}),
    sleep,
  });
}

/**
 * The other way (BLG-1616): this daemon pulls a chat or worktree from the other computer (a
 * factory you're in) to here, as Continue On ▸ This Mac does. Its project here is found by its
 * origin (else got ready here). It waits for the agent's turn to end there. → the new id here.
 */
export interface ContinueHereInput extends Omit<ContinueThereInput, 'arrive' | 'fromName' | 'toName'> {
  /** The other computer, where it is now. */
  readonly thereName: string;
  /** This computer, where it goes. */
  readonly hereName: string;
  /** It is here, and the one there not archived yet (move.ts). */
  readonly onLanded?: (made: string) => Promise<void> | void;
}

export function continueHere(input: ContinueHereInput): Promise<string> {
  const sleep = input.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  return continueOn({
    from: input.remote,
    to: input.local,
    workspaceId: input.workspaceId,
    fromPlace: { name: input.thereName },
    toPlace: { name: input.hereName },
    wait: true,
    projectThere: (project, id) => readyThere(input.local, input.hereName, project, sleep, input.pollMs ?? READY_POLL_MS, { caller: input.remote, workspaceId: id }),
    ...(input.onStep ? { onStep: input.onStep } : {}),
    ...(input.onLanded ? { onLanded: input.onLanded } : {}),
    ...(input.pollMs ? { pollMs: input.pollMs } : {}),
    ...(input.waitMs ? { waitMs: input.waitMs } : {}),
    sleep,
  });
}

/** Its project's id there: there already (by its origin), or got ready there now. `from`: where it is now, which sends one that has no origin, or that can't be cloned there. */
export async function readyThere(remote: MoveCaller, name: string, project: { readonly name: string; readonly origin?: string; readonly sent?: SentId }, sleep: (ms: number) => Promise<void>, pollMs = READY_POLL_MS, from?: { readonly caller: MoveCaller; readonly workspaceId: string }): Promise<string> {
  // Known by the id it goes by when it was sent there before, never by its name.
  const own = project.sent && ((await remote.call('machines.bring.mine', project.sent, project.name, ...(project.origin ? [project.origin] : [])).catch(() => null)) as string | null);
  if (own) return own;
  if (!project.origin && from) return sendProject(from.caller, remote, from.workspaceId, project.name, () => undefined, name, sleep);
  if (!project.origin) throw new Error(`${project.name} has no git origin here, so ${name} can’t get it`);
  const { origin } = project;
  const send = (why: string): Promise<string> => sendProject(from!.caller, remote, from!.workspaceId, project.name, () => undefined, name, sleep, { origin, why });
  if (from && onlyHere(origin)) return send('its git remote is a folder on one computer');
  let run = (await remote.call('machines.ready.start', project.origin, project.name)) as ReadyLike;
  const until = Date.now() + READY_MS;
  while (run.state !== 'done') {
    if (run.state === 'failed') {
      const failed = run.steps?.find((s) => s.state === 'failed');
      const why = failed?.error ?? failed?.detail;
      if (from && failed?.id === 'clone' && canBeSent(origin)) return send(why ?? 'the clone failed');
      throw new Error(`${name} couldn’t get ${project.name} ready${why ? `: ${why}` : ''}`);
    }
    if (run.state === 'asking') throw new Error(`${name} needs an answer to get ${project.name} ready: open it in Beluga, then ask again`);
    if (Date.now() > until) throw new Error(`${name} took too long to get ${project.name} ready`);
    await sleep(pollMs);
    const next = (await remote.call('machines.ready.status', run.id)) as ReadyLike | null | undefined;
    if (!next) throw new Error(`${name} stopped getting ${project.name} ready`);
    run = next;
  }
  if (!run.projectId) throw new Error(`${name} got ${project.name} ready, but it isn’t listed there`);
  return run.projectId;
}
