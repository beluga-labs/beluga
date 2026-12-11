import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

/** How far each conversation's file was read: where to go on, and whether it changed since. */
const FileState = z.object({ next: z.number().min(0), size: z.number(), mtime: z.number(), cwd: z.string().optional(), turn: z.string().optional(), items: z.boolean().optional(), theirs: z.boolean().optional(), mixed: z.boolean().optional(), theirPrompts: z.array(z.string()).readonly().optional(), beluga: z.boolean().optional(), parent: z.string().optional() });
/** Raised when a line says more than it did, so every conversation is read again (nothing counts twice). 2: the skills Codex opens by itself. 3: whose turn it was. */
const VERSION = 3;
const Schema = z.object({ v: z.literal(VERSION), files: z.record(z.string(), FileState), cleaning: z.boolean().optional() });
const Older = z.object({ v: z.number().max(VERSION - 1) });
export type FileState = z.infer<typeof FileState>;

/** ~/.beluga/capability-import.json. Unreadable or gone: every file is read again, which changes no count. */
export class ImportState {
  private files = new Map<string, FileState>();
  /** A version before this one counted other people's turns: they're taken out as they're read again, until every file was. */
  cleaning = false;

  /** null: only in memory. */
  constructor(private readonly file: string | null) {
    if (file === null) return;
    try {
      const kept: unknown = JSON.parse(readFileSync(file, 'utf8'));
      this.cleaning = Older.safeParse(kept).success;
      if (this.cleaning) return;
      const { files, cleaning } = Schema.parse(kept);
      this.files = new Map(Object.entries(files));
      this.cleaning = cleaning ?? false;
    } catch {
      // None yet, or cut off: from the start.
    }
  }

  get(name: string): FileState | undefined {
    return this.files.get(name);
  }

  set(name: string, state: FileState): void {
    this.files.set(name, state);
  }

  /** The conversation with this id, by the end of its file's name. */
  ofThread(id: string): FileState | undefined {
    for (const [name, state] of this.files) if (name.endsWith(`-${id}.jsonl`)) return state;
    return undefined;
  }

  /** Forget the files that are gone. */
  keepOnly(names: ReadonlySet<string>): void {
    for (const name of this.files.keys()) if (!names.has(name)) this.files.delete(name);
  }

  clear(): void {
    this.files.clear();
  }

  save(): void {
    if (this.file === null) return;
    try {
      mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify({ v: VERSION, files: Object.fromEntries(this.files), ...(this.cleaning ? { cleaning: true } : {}) }), { mode: 0o600 });
      renameSync(tmp, this.file);
    } catch {
      // Read again next time: nothing counts twice.
    }
  }
}
