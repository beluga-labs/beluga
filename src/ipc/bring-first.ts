import os from 'node:os';
import { withProjects } from '../core/bring.js';
import { currentAsker } from '../core/client-context.js';
import type { Session } from '../core/session.js';
import { bringHere } from '../machines/bring-here.js';
import { machinesOf } from '../machines/registry.js';
import { readyingOf } from '../machines/ready.js';
import type { BringProject } from '../shared/bring.js';
import { git } from '../workspaces/git.js';

const said = new WeakMap<Session, Set<string>>();

/**
 * A send whose words tag projects the sender's computer has: each is here before its agent starts.
 * It runs as the member who sent it (their GitHub token, their rights: they may start Get Ready
 * themselves, and the call was already refused if they may not write in that chat).
 */
export function bringFirst<T>(s: Session, text: string, projects: readonly BringProject[] | undefined, work: () => T): T {
  const by = currentAsker();
  if (!projects?.length || by?.kind !== 'member') return work();
  const name = (): string => machinesOf(s)?.hereName() ?? os.hostname();
  const lines = said.get(s) ?? new Set<string>();
  said.set(s, lines);
  const ready = readyingOf(s, name);
  return withProjects(
    text,
    bringHere(projects, {
      computer: name,
      projects: () => s.store.getState().projects,
      ready: { here: (origin) => ready.here(origin), start: (origin) => ready.start(origin, undefined, undefined, by.id), status: (id) => ready.status(id) },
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
