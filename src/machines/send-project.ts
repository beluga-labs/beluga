import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { currentAsker } from '../core/client-context.js';
import { MAX_BUNDLE } from '../core/plans/move-git.js';
import { originalOf, projectSentAs, receivedAt, receivedFrom, rootCommit, sentIdOf } from '../core/sent-projects.js';
import type { AskedBy } from '../shared/asked-by.js';
import { SentAbout, SentId } from '../shared/bring.js';
import { git, hasRemote } from '../workspaces/git.js';
import { type LandDeps, STAGE, placeRepo } from './bring-land.js';
import { packLocal } from './bring-pack.js';
import { removeDir } from './bring-receive.js';

/**
 * A project with no git remote, or one the computer or factory that work of it moves to or starts on
 * can't clone (BLG-1905), sent there. Its branches and tags go with their history, over the link a move uses.
 * What isn't committed in its main folder stays: that is no part of the work that goes (a worktree's
 * own changes go with the worktree). Both ends know it again by the id bring-land.ts keeps, so it is
 * never sent twice, and work on it finds its way back.
 */

/** Whose a project sent to your own computers is, there: yours, from whichever of your devices. */
export const MINE = 'me';

/** Whose a project that comes from this asker is here (none: nobody's, no device asked). */
export const senderOf = (by: AskedBy | undefined = currentAsker()): string | undefined => (by?.kind === 'member' ? by.id : by?.kind === 'device' ? MINE : undefined);

const Package = z.object({ project: z.literal(1), sent: SentId, about: SentAbout, bundle: z.string().min(1) }).strict();
export type ProjectPackage = z.infer<typeof Package>;

/** The id a project here goes by on other computers: the one it came with, else its own. None: it has no commit yet. */
export async function sentIdHere(root: string): Promise<SentId | undefined> {
  const came = receivedAt(root);
  if (came) return came.project;
  const first = await rootCommit(root).catch(() => undefined);
  return first && /^[0-9a-f]{40}$/.test(first) ? sentIdOf(root, first) : undefined;
}

/** The project at `root` as a package. `shared`: it is on a factory, whose other members' branches stay there. */
export async function packProject(root: string, name: string, shared: boolean): Promise<ProjectPackage> {
  const sent = await sentIdHere(root);
  if (!sent) throw new Error(`${name} has no commit yet, so there is nothing to send. Commit something in it first`);
  if ((await git(root, ['rev-parse', '--is-shallow-repository'], 5_000)).trim() === 'true') throw new Error(`${name} has only part of its history here (a shallow clone), so it can’t be sent. Run git fetch --unshallow in it first`);
  const out = await mkdtemp(path.join(os.tmpdir(), 'beluga-project-'));
  try {
    // As big as a branch of it may be: a bigger one could not follow.
    const packed = await packLocal(root, out, [], MAX_BUNDLE, shared ? 'branch' : undefined, true);
    return { project: 1, sent, about: packed.about, bundle: (await readFile(packed.file!)).toString('base64') };
  } finally {
    await removeDir(out);
  }
}

export type ProjectLand = Omit<LandDeps, 'receiver' | 'projects' | 'own'> & { readonly projects: () => ReadonlyArray<{ readonly id: string; readonly name: string; readonly root: string }> };

/** Its git address, when it has one, and how one here is found by it (ready.ts). */
export interface ByAddress {
  readonly origin: string;
  readonly here: (origin: string) => Promise<unknown>;
}

/**
 * The project here that `sent` is: a member's own only, yours also when it is the original. One that
 * has an address (`at`) and a clone of it here is that clone, not a copy sent before: none here, and
 * Get Ready finds it. One that only shares its name and first commit is it only with no address of its own.
 */
export async function projectHereAs(sent: SentId, name: string, deps: Pick<ProjectLand, 'by' | 'projects'>, at?: ByAddress): Promise<string | undefined> {
  if (at) {
    const original = deps.by === MINE ? originalOf(deps.projects(), sent) : undefined;
    if (original) return original.id;
    if (await at.here(at.origin)) return undefined;
  }
  const from = receivedFrom(deps.by, sent.id);
  const came = from && deps.projects().find((p) => p.root && receivedAt(p.root)?.path === from.path);
  if (came) return came.id;
  if (deps.by !== MINE) return undefined;
  const alike = await projectSentAs(deps.projects(), sent, name);
  return alike && !(at && (await hasRemote(alike.root))) ? alike.id : undefined;
}

/** It put in the projects folder here, whole or not at all → its id. One that is here already stays as it is. */
export async function landProject(raw: unknown, name: string, deps: ProjectLand, at?: ByAddress): Promise<string> {
  const parsed = Package.safeParse(raw);
  if (!parsed.success) throw new Error('What came over isn’t a project this Beluga can read (update Beluga on both computers)');
  const { sent, about, bundle } = parsed.data;
  const here = await projectHereAs(sent, name, deps, at);
  if (here) return here;
  const stage = await mkdtemp(path.join(deps.folder(), STAGE));
  try {
    const file = path.join(stage, 'project.bundle');
    await writeFile(file, Buffer.from(bundle, 'base64'), { mode: 0o600 });
    const offer = { id: randomUUID(), project: sent, tip: about.tip };
    return (await placeRepo({ name, offer }, { file, size: (await stat(file)).size, about }, stage, deps)).id;
  } finally {
    await removeDir(stage).catch(() => undefined);
  }
}
