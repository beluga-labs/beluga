import os from 'node:os';
import { withProjects } from '../core/bring.js';
import { projectSentAs } from '../core/sent-projects.js';
import type { Session } from '../core/session.js';
import { bringHere } from '../machines/bring-here.js';
import { type LandDeps, type Sendable, landSent, sentBefore } from '../machines/bring-land.js';
import { landLocal } from '../machines/bring-local.js';
import { BringReceiver } from '../machines/bring-receive.js';
import { machinesOf } from '../machines/registry.js';
import { cloneEnvOf, readyingOf } from '../machines/ready.js';
import { type ByAddress, MINE, type ProjectLand, senderOf } from '../machines/send-project.js';
import type { BringProject } from '../shared/bring.js';
import { dropStart, moveUntouched, startOf } from '../workspaces/chat-start.js';
import { git } from '../workspaces/git.js';

const receivers = new WeakMap<Session, BringReceiver>();
/** The projects members' computers are sending here. */
export function bringReceiverOf(s: Session): BringReceiver {
  let r = receivers.get(s);
  if (!r) receivers.set(s, (r = new BringReceiver()));
  return r;
}

const FETCH_MS = 60_000;
const idIn = (channel: string): string => channel.replace(/^ws:/, '');

const said = new WeakMap<Session, Set<string>>();

/** Where a project that comes from `by`'s computer is put here. */
export function landHere(s: Session, by: string): ProjectLand {
  return {
    by,
    folder: () => readyingOf(s, () => machinesOf(s)?.hereName() ?? os.hostname()).folder(),
    projects: () => s.store.getState().projects,
    addProject: async (dir) => {
      const added = await s.workspaces?.addProject(dir);
      return added?.project ? { id: added.project.id } : { error: added?.error ?? 'Beluga isn’t ready to add projects here' };
    },
  };
}

/** How a project with this git address is found here; none: it has no address. */
export const byAddress = (s: Session, origin: string | undefined): ByAddress | undefined =>
  origin ? { origin, here: (o) => readyingOf(s, () => machinesOf(s)?.hereName() ?? os.hostname()).here(o) } : undefined;

/**
 * A send whose words tag projects the sender's computer has: each is here before its agent starts.
 * On a factory it runs as the member who sent it (their GitHub token, their rights: they may start Get Ready
 * themselves, and the call was already refused if they may not write in that chat). On your own
 * computer it is yours, from whichever of your devices.
 */
export function bringFirst<T>(s: Session, text: string, projects: readonly BringProject[] | undefined, work: () => T): T {
  const by = senderOf();
  if (!projects?.length || !by) return work();
  const member = by === MINE ? undefined : by;
  const name = (): string => machinesOf(s)?.hereName() ?? os.hostname();
  const lines = said.get(s) ?? new Set<string>();
  said.set(s, lines);
  const ready = readyingOf(s, name);
  const receiver = bringReceiverOf(s);
  receiver.register(by, projects);
  const land: LandDeps = {
    ...landHere(s, by),
    receiver,
    ...(member ? {} : { own: (p: Sendable) => projectSentAs(s.store.getState().projects, p.offer.project, p.name) }),
  };
  return withProjects(
    text,
    bringHere(projects, {
      ...(member ? {} : { yours: true }),
      computer: name,
      projects: () => s.store.getState().projects,
      ready: { here: (origin) => ready.here(origin), start: (origin) => ready.start(origin, undefined, undefined, member), startHere: (p) => ready.startHere(p, member), status: (id) => ready.status(id) },
      sent: { before: (p) => Boolean(sentBefore(p, land)), get: (p, say, signal) => landSent(p, land, say, signal), over: (id) => receiver.over(id) },
      local: {
        get: (p, project, channel, say, signal) =>
          landLocal(p, project.root, idIn(channel), {
            receiver,
            fetch: async (root) => void (await git(root, ['fetch', '--quiet', '--prune', 'origin'], FETCH_MS, member ? cloneEnvOf(s, member) : undefined).catch(() => undefined)),
            alive: (id) => Boolean(s.workspaces?.manager.find(id)),
          }, say, signal),
        move: async (project, channel) => {
          const id = idIn(channel);
          const start = await startOf(project.root, id);
          const manager = s.workspaces?.manager;
          const here = manager?.find(id);
          // Its own worktree, or the one its chat works in; on the project's base, not one its member picked.
          const wt = here?.kind === 'worktree' ? here : here && manager?.liveWorktreesOf(here).find((w) => w.projectId === project.id);
          const base = project.base;
          if (!start || !wt || !base || wt.projectId !== project.id || wt.base !== base || wt.landOnBase || wt.external || s.host.runningIn(channel)) return false;
          if (!(await moveUntouched(wt.path, base, start))) return false;
          await dropStart(project.root, id);
          return true;
        },
        drop: (project, channel) => dropStart(project.root, idIn(channel)),
      },
      commit: async (root, ref) => (await git(root, ['rev-parse', '--short', ref], 5_000).catch(() => '')).trim() || undefined,
      worksIn: (channel) => {
        const id = channel.replace(/^ws:/, '');
        return new Set(s.store.getState().projects.filter((p) => p.workspaces.some((w) => !w.archived && ((w.id === id && w.kind !== 'chat') || w.chat === id))).map((p) => p.id));
      },
      tell: (channel, line) => s.store.dispatch({ type: 'system', channel, text: line }),
      said: lines,
    }),
    work,
  );
}
