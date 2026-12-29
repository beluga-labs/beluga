import type { JournalRead, JournalShape } from '../journal-file.js';
import type { SharedTask } from './crdt.js';

/**
 * How a copy of the boards is kept on disk (core/journal-file.ts, BLG-942): a change writes only the
 * tasks it touched, not the whole copy (megabytes for a busy team, once a second while it's busy).
 * `team-board.json` is what goes to teammates, `own-board.json` what only your own computers get
 * (board-sync.ts). Each file is every project's tasks, and the clocks.
 */

/** Tasks by project, then by id. */
export type Copy = Record<string, Record<string, SharedTask>>;

/** A copy's file, read from and written as `now()` has it. */
export function copyShape(now: () => { readonly tasks: Copy; readonly clocks: Record<string, number> }): JournalShape<SharedTask> {
  return {
    records: () => Object.entries(now().tasks).flatMap(([p, byId]) => Object.values(byId).map((t) => [`${p}/${t.id}`, t] as const)),
    // The clocks, and every project kept (one with no tasks yet too).
    meta: () => ({ clocks: now().clocks, projects: Object.keys(now().tasks) }),
    pack: (t, key) => ({ p: key.slice(0, key.indexOf('/')), t }),
    keyOf: (w) => {
      const r = w as { p?: unknown; t?: { id?: unknown } } | undefined;
      return r && typeof r.p === 'string' && typeof r.t?.id === 'string' ? `${r.p}/${r.t.id}` : undefined;
    },
    toSnapshot: (meta, records, seq) => {
      const m = meta as { clocks: Record<string, number>; projects: readonly string[] };
      const tasks: Record<string, SharedTask[]> = Object.fromEntries(m.projects.map((p) => [p, []]));
      for (const r of records as Array<{ p: string; t: SharedTask }>) (tasks[r.p] ??= []).push(r.t);
      return { seq, clocks: m.clocks, tasks };
    },
    fromSnapshot: (raw) => {
      const tasks = raw.tasks && typeof raw.tasks === 'object' ? (raw.tasks as Record<string, unknown>) : {};
      const records = Object.entries(tasks).flatMap(([p, list]) => (Array.isArray(list) ? list.map((t: unknown) => ({ p, t })) : []));
      return { meta: { clocks: raw.clocks, projects: Object.keys(tasks) }, records, seq: typeof raw.seq === 'number' ? raw.seq : 0 };
    },
  };
}

/** What was read, as the copy it was (anything that doesn't read is left out). */
export function readCopy(saved: JournalRead | undefined): { readonly tasks: Copy; readonly clocks: Record<string, number> } | undefined {
  if (!saved?.raw) return undefined;
  const meta = (saved.meta && typeof saved.meta === 'object' ? saved.meta : {}) as { clocks?: unknown; projects?: unknown };
  const tasks: Copy = {};
  if (Array.isArray(meta.projects)) for (const p of meta.projects) if (typeof p === 'string') tasks[p] ??= {};
  for (const r of saved.records as Array<{ p?: unknown; t?: SharedTask }>) {
    const t = r?.t;
    if (typeof r?.p !== 'string' || !t || typeof t.id !== 'string' || !t.fields || !Array.isArray(t.acts)) continue;
    (tasks[r.p] ??= {})[t.id] = t;
  }
  return { tasks, clocks: meta.clocks && typeof meta.clocks === 'object' ? { ...(meta.clocks as Record<string, number>) } : {} };
}
