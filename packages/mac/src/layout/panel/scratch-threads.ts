/**
 * The Scratch tab's other folders: those of the chat's other worktrees (a chat can work in several, each
 * with its own scratch folder), of its sub-agents, inside those, and of the threads it started (and theirs, in turn), each with its own worktree and so its own scratch
 * folder. Pure: no React, so it's tested on its own.
 */

import { joinPath } from '../../../../../src/shared/os-path.js';
import { AGENT_SCRATCH_DIR, agentOfScratchPath } from '../../../../../src/shared/scratch-dir.js';
import { type ScratchEntry, type ScratchSort, type ScratchTotal, sortScratch } from './scratch-model.js';
import type { Workspace } from '../../../../../src/workspaces/types.js';

const WS = 'ws:';

/** One thread whose folder the tab can show. `depth`: 1 for the chat's own threads, 2 for theirs. */
export interface ScratchThread {
  readonly id: string;
  readonly title: string;
  readonly depth: number;
  /** A sub-agent's: its folder's name in the chat's own scratch folder (`agents/<name>/`). */
  readonly agent?: string;
  /** Another worktree the chat itself works in, not a thread's. */
  readonly worktree?: true;
  /** A sub-agent's: the other worktree its folder is in (undefined: the chat's first). */
  readonly ws?: string;
}

/**
 * The chat's worktrees as the tab names them, `first` (its working folder) and the `others`, from their
 * names among each other ("beluga · fix-typos"): all in one project, the branch says enough.
 */
export function scratchWorktrees(several: readonly { readonly ws: { readonly id: string }; readonly project: string; readonly name: string }[], firstId: string): { readonly first?: string; readonly others: readonly ScratchThread[] } {
  const oneProject = new Set(several.map((w) => w.project)).size === 1;
  const named = several.map((w) => ({ id: w.ws.id, title: oneProject ? w.name.replace(`${w.project} · `, '') : w.name }));
  const first = named.find((w) => w.id === firstId)?.title;
  if (first === undefined) return { others: [] };
  return { first, others: named.filter((w) => w.id !== firstId).map((w) => ({ ...w, depth: 1, worktree: true as const })) };
}

/** What a folder's listing says of its sub-agents: their files among the rest, and their titles by folder name. */
interface WithAgents {
  readonly files: readonly ScratchEntry[];
  readonly agents?: Readonly<Record<string, string>>;
}

/**
 * The sub-agents that saved something in this folder, the one that saved first on the left (by its
 * oldest file, so a new file moves no chip). `titleOf`: for a folder made before they kept their title.
 * `ws`: the chat's other worktree this folder is.
 */
export function scratchAgents(list: WithAgents | null | undefined, titleOf: (name: string) => string | undefined = () => undefined, ws?: string): ScratchThread[] {
  const first = new Map<string, number>();
  for (const f of list?.files ?? []) {
    const name = agentOfScratchPath(f.path);
    if (name) first.set(name, Math.min(first.get(name) ?? Infinity, f.mtime));
  }
  return [...first].sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0])).map(([name]) => ({ id: ws ? `agent:${ws}:${name}` : `agent:${name}`, title: list?.agents?.[name] ?? titleOf(name) ?? `Sub-agent ${name.slice(-4)}`, depth: 1, agent: name, ...(ws ? { ws } : {}) }));
}

/** A folder's listing with only what the chat itself saved (`agent` undefined), or only one sub-agent's. */
export function onlyOf<T extends { readonly root: string; readonly dir: string; readonly files: readonly ScratchEntry[]; readonly total?: ScratchTotal }>(list: T, agent: string | undefined): T {
  const files = list.files.filter((f) => agentOfScratchPath(f.path) === agent);
  if (agent === undefined) return files.length === list.files.length ? list : { ...list, files };
  return { ...list, dir: joinPath(list.dir, `agents/${agent}`), files, total: { files: files.length, bytes: files.reduce((n, f) => n + f.size, 0) } };
}

/** The folder under a file's name, for its row: a sub-agent's by its title, not its folder's name. */
export function dirLabel(path: string, dir: string, agents: Readonly<Record<string, string>> | undefined): string {
  const name = agentOfScratchPath(path);
  const title = name && agents?.[name];
  return title ? `${title}${dir.slice(`agents/${name}`.length)}` : dir;
}

/** A sub-agent's folder, from the workspace's root. */
export const agentDir = (name: string): string => `${AGENT_SCRATCH_DIR}/${name}`;

/** How deep the list goes: a thread's thread's thread is rare, and the row stays readable. */
const MAX_DEPTH = 3;

/**
 * The threads under `channel` (a worktree's `ws:<id>`, or a Your Mac chat's), each followed by its
 * own, in start order. Archived ones have no folder to look at and are left out.
 */
export function scratchThreads(workspaces: readonly Workspace[], channel: string, depth = 1): ScratchThread[] {
  if (depth > MAX_DEPTH) return [];
  return workspaces
    .filter((w) => !w.archived && !w.thread?.own && w.thread?.parent === channel)
    .sort((a, b) => a.thread!.startedAt - b.thread!.startedAt)
    .flatMap((w) => [{ id: w.id, title: w.name, depth }, ...scratchThreads(workspaces, `${WS}${w.id}`, depth + 1)]);
}

/** The pick that shows every folder at once: the chat's own and each thread's, in one list. */
export const ALL = '*';

/** The folder shown: All, or the thread picked while it is still there, else the chat's own (undefined). */
export const pickedThread = (threads: readonly ScratchThread[], picked: string | undefined): string | undefined =>
  picked === ALL || (picked && threads.some((t) => t.id === picked)) ? picked : undefined;

/** The pick next to `current` (All first, then the chat's own: undefined, then each thread), going `dir`; it stops at either end. */
export function stepThread(threads: readonly ScratchThread[], current: string | undefined, dir: 1 | -1): string | undefined {
  const ids: (string | undefined)[] = [ALL, undefined, ...threads.map((t) => t.id)];
  const at = Math.max(0, ids.indexOf(current));
  return ids[Math.max(0, Math.min(ids.length - 1, at + dir))];
}

/** One file in All: which folder it is in (`from`: its index in the folders given) and a key no other file has. */
export interface MergedEntry<T> {
  readonly key: string;
  readonly from: number;
  readonly file: T;
}

/**
 * Every folder's files in one list, newest first: what the agents saved (`keep`), not the copies of
 * what you sent. A folder not looked at yet (or gone) adds nothing.
 */
export function mergeScratch<T extends { readonly path: string; readonly mtime: number }>(folders: readonly ({ readonly files: readonly T[] } | null | undefined)[], keep: (path: string) => boolean): MergedEntry<T>[] {
  return folders
    .flatMap((f, from) => (f?.files ?? []).filter((file) => keep(file.path)).map((file) => ({ key: `${from}:${file.path}`, from, file })))
    .sort((a, b) => b.file.mtime - a.file.mtime);
}

/** All's rows in the order picked, as one folder's are: the same two orders, across the folders. */
export function sortMerged<T extends Pick<ScratchEntry, 'path' | 'mtime'>>(rows: readonly MergedEntry<T>[], sort: ScratchSort): MergedEntry<T>[] {
  return sortScratch(rows.map((row) => ({ path: row.file.path, mtime: row.file.mtime, row })), sort).map((r) => r.row);
}
