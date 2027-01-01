import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { ProjectsConfig, ScratchEntry, WorkspaceRecord } from './types.js';

export { belugaHome } from '../core/home.js';
import { belugaHome } from '../core/home.js';
import { placeFile, readNewest, saveNow, saveSoon, savedFile } from '../core/place-file.js';

export const DEFAULT_ROOTS = ['Projects', 'projects', 'code', 'Code', 'dev', 'src', 'Developer', 'GitHub', 'repos', 'workspace'].map((d) => path.join(os.homedir(), d));

function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(readNewest(file)) as T;
  } catch {
    return fallback;
  }
}

/** Whole or not at all; while another program holds the file, the save waits beside it (place-file.ts). */
export function writeJson(file: string, value: unknown): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${++writes}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  try {
    placeFile(tmp, file);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

/** Small JSON-file persistence for projects, workspaces and per-workspace chat history. */
/** Whose files a mark names. A build before 3.16 kept only that there was somebody (`true`). */
export const nameOfMark = (mark: unknown): string => (typeof mark === 'string' ? mark : 'someone else');

export class WorkspaceStore {
  /** Each history being put in place now: its temp file. */
  private readonly writing = new Map<string, string>();

  constructor(readonly home: string = belugaHome()) {}

  get workspacesDir(): string {
    return path.join(this.home, 'workspaces');
  }

  /** Smart archives of worktrees: what's kept of each (see archive.ts). */
  get archivesDir(): string {
    return path.join(this.home, 'archives');
  }

  loadConfig(): ProjectsConfig {
    const raw = readJson<Partial<ProjectsConfig>>(path.join(this.home, 'projects.json'), {});
    return { roots: raw.roots ?? DEFAULT_ROOTS, projects: raw.projects ?? [], hidden: raw.hidden ?? [], ...(Array.isArray(raw.removed) && raw.removed.length ? { removed: raw.removed.filter((r): r is string => typeof r === 'string') } : {}), groups: raw.groups ?? [], scripts: Object.fromEntries(Object.entries(raw.scripts ?? {}).map(([root, s]) => [root, s.setupAsks === undefined ? s : { ...s, setupAsks: nameOfMark(s.setupAsks) }])), approvedScripts: raw.approvedScripts ?? {}, refusedScripts: raw.refusedScripts ?? {}, ...(Array.isArray(raw.order) ? { order: raw.order.filter((k): k is string => typeof k === 'string') } : {}), ...(raw.gitDirs && typeof raw.gitDirs === 'object' ? { gitDirs: raw.gitDirs } : {}), ...(raw.movedTo && typeof raw.movedTo === 'object' ? { movedTo: raw.movedTo } : {}), ...(Array.isArray(raw.scratch) ? { scratch: scratchEntries(raw.scratch) } : {}), ...(movingOf(raw.moving) ?? {}) };
  }

  private get configFile(): string {
    return path.join(this.home, 'projects.json');
  }

  private get recordsFile(): string {
    return path.join(this.home, 'workspaces.json');
  }

  /** Off the thread (saveSoon); `now`: on the disk before going on, for a mark the next step needs. */
  saveConfig(config: ProjectsConfig, now = false): void {
    saveSoon(this.configFile, () => `${JSON.stringify(config, null, 2)}\n`);
    if (now) saveNow(this.configFile);
  }

  /** Once the records and the projects are on the disk: before a step that deletes, or that a restart undoes by them. */
  async saved(): Promise<void> {
    await Promise.all([savedFile(this.recordsFile), savedFile(this.configFile)]);
  }

  loadRecords(): WorkspaceRecord[] {
    const kept = readJson<{ workspaces?: WorkspaceRecord[] }>(path.join(this.home, 'workspaces.json'), {}).workspaces ?? [];
    return kept.map((r) => (r.othersFiles === undefined ? r : { ...r, othersFiles: nameOfMark(r.othersFiles) }));
  }

  saveRecords(records: readonly WorkspaceRecord[]): void {
    saveSoon(this.recordsFile, () => `${JSON.stringify({ workspaces: records }, null, 2)}\n`);
  }

  historyFile(id: string): string {
    return path.join(this.home, 'history', `${id.replace(/[^\w.-]/g, '_')}.json`);
  }

  loadHistory<T>(id: string): T[] {
    return readJson<T[]>(this.historyFile(id), []);
  }

  saveHistory(id: string, items: readonly unknown[]): void {
    this.letGoOfWrite(id);
    writeJson(this.historyFile(id), items);
  }

  /** A write still on its way is older than what comes now: without its temp file, it can't land over it. */
  private letGoOfWrite(id: string): void {
    const tmp = this.writing.get(id);
    if (!tmp) return;
    this.writing.delete(id);
    rmSync(tmp, { force: true });
  }

  /** The history of a worktree or chat that is gone. */
  dropHistory(id: string): void {
    this.letGoOfWrite(id);
    rmSync(this.historyFile(id), { force: true });
  }

  /**
   * saveHistory off the main thread's way: the file is written aside, then put in place only if
   * `current()` still says so (a newer save may have come meanwhile).
   */
  async saveHistoryAsync(id: string, items: readonly unknown[], current: () => boolean = () => true): Promise<void> {
    const file = this.historyFile(id);
    await mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${++writes}.tmp`;
    await writeFile(tmp, `${JSON.stringify(items, null, 2)}\n`, { mode: 0o600 });
    if (!current()) return void (await rm(tmp, { force: true }));
    // Windows can refuse while another program has it open: that is place-file's to wait for.
    if (process.platform === 'win32') return placeFile(tmp, file);
    this.writing.set(id, tmp);
    try {
      // Not on the thread: a busy disk holds even a rename for seconds.
      await rename(tmp, file);
    } catch (err) {
      if (this.writing.get(id) !== tmp && (err as NodeJS.ErrnoException).code === 'ENOENT') return;
      await rm(tmp, { force: true });
      throw err;
    } finally {
      if (this.writing.get(id) === tmp) this.writing.delete(id);
    }
  }
}

/** Names the temp files apart. */
let writes = 0;

/** The scratch projects as projects.json has them (checked: an older Beluga, or a hand edit, may have written it). */
function scratchEntries(raw: readonly unknown[]): ScratchEntry[] {
  return raw.flatMap((r): ScratchEntry[] => {
    if (typeof r === 'string') return [{ root: r, at: 0 }];
    if (!r || typeof r !== 'object' || typeof (r as ScratchEntry).root !== 'string') return [];
    const e = r as ScratchEntry;
    return [{ root: e.root, at: typeof e.at === 'number' ? e.at : 0, ...(typeof e.purpose === 'string' ? { purpose: e.purpose.slice(0, 500) } : {}), ...(typeof e.chat === 'string' ? { chat: e.chat } : {}), ...(typeof e.archivedAt === 'number' ? { archivedAt: e.archivedAt } : {}), ...(e.told && typeof e.told.at === 'number' && typeof e.told.work === 'string' ? { told: { at: e.told.at, work: e.told.work.slice(0, 200) } } : {}) }];
  });
}

/** A cross-disk move a quit may have cut short (folder-move.ts): only when every path is there. */
function movingOf(raw: unknown): { moving: NonNullable<ProjectsConfig['moving']> } | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const m = raw as Record<string, unknown>;
  return typeof m.from === 'string' && typeof m.to === 'string' && typeof m.tmp === 'string' ? { moving: { from: m.from, to: m.to, tmp: m.tmp } } : undefined;
}
