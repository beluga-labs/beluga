import { z } from 'zod';

/**
 * What each computer of yours works on in a teamed project (BLG-1484): the tasks it has a worktree
 * on (`w`), and those its Claude runs in now (`r`). Your teammates see one field for you
 * (`working.<you>`, crdt.ts), true while any computer of yours is on the task: each computer says
 * its own here, the board store carries it to your others (board-sync.ts, keys `p:<address>`),
 * and the field is the OR of them, so your computers never take it from each other.
 */

interface Presence {
  /** Only goes up: the newer word of a computer wins. */
  readonly seq: number;
  readonly w: ReadonlySet<string>;
  readonly r: ReadonlySet<string>;
  /** Tasks it started on another place (a computer, a factory): that place's name. */
  readonly x: ReadonlyMap<string, string>;
  /** Its name (none: an older Beluga). */
  readonly n?: string;
}

/** Where one of your tasks runs, for the board of another computer of yours. */
export interface OwnPlace {
  readonly name: string;
  readonly running?: true;
}

const Item = z.object({ k: z.literal('p'), d: z.string().min(1).max(128), seq: z.number().int().min(0), w: z.array(z.string().max(40)).max(100_000), r: z.array(z.string().max(40)).max(100_000), x: z.record(z.string().max(40), z.string().max(200)).optional(), n: z.string().max(200).optional() });

export class OwnPresence {
  /** This computer's, per project. */
  private readonly here = new Map<string, Presence>();
  /** Your other computers', per project and computer (address). */
  private readonly theirs = new Map<string, Map<string, Presence>>();

  constructor(
    /** This computer's address (none: it's your only one). */
    private readonly self: () => string | undefined,
    /** A computer of your account's now (a forgotten one counts no more). */
    private readonly isOwn: (address: string) => boolean,
    /** This computer's name. */
    private readonly name: () => string | undefined = () => undefined,
  ) {}

  /** What this computer does on one task now (`x`: the place it started it on). → the store key when that changed. */
  note(projectId: string, id: string, w: boolean, r: boolean, x?: string): string | undefined {
    const me = this.self();
    if (!me) return undefined;
    const had = this.here.get(projectId) ?? { seq: 0, w: new Set<string>(), r: new Set<string>(), x: new Map<string, string>() };
    if (had.w.has(id) === w && had.r.has(id) === r && had.x.get(id) === x) return undefined;
    const flip = (set: ReadonlySet<string>, on: boolean): Set<string> => {
      const next = new Set(set);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    };
    const away = new Map([...had.x].filter(([task]) => task !== id));
    if (x) away.set(id, x);
    this.here.set(projectId, { ...this.named(), seq: Math.max(Date.now(), had.seq + 1), w: flip(had.w, w), r: flip(had.r, r), x: away });
    return `p:${me}`;
  }

  private named(): { readonly n?: string } {
    const n = this.name();
    return n ? { n: n.slice(0, 200) } : {};
  }

  /** The projects where this computer says it's on a task (to take it back when the task goes). */
  holding(id: string): string[] {
    return [...this.here].filter(([, p]) => p.w.has(id) || p.r.has(id) || p.x.has(id)).map(([projectId]) => projectId);
  }

  /** Whether another computer of yours works on a task (`w`) or its Claude runs there (`r`). */
  elsewhere(projectId: string, id: string, what: 'w' | 'r'): boolean {
    for (const [address, p] of this.theirs.get(projectId) ?? []) if (p[what].has(id) && this.isOwn(address)) return true;
    return false;
  }

  /** Your other computers working on a task now, by address. */
  workingOn(id: string): string[] {
    const out: string[] = [];
    for (const byDevice of this.theirs.values()) for (const [address, p] of byDevice) if (p.w.has(id) && this.isOwn(address)) out.push(address);
    return out.sort();
  }

  /** Task id → where your other computers have it running (`linked`: only then is it known to run now). */
  places(linked: (address: string) => boolean): Record<string, OwnPlace[]> {
    const out: Record<string, OwnPlace[]> = {};
    for (const byDevice of this.theirs.values()) {
      for (const [address, p] of byDevice) {
        if (!this.isOwn(address)) continue;
        for (const id of p.w) (out[id] ??= []).push({ name: p.n ?? '', ...(p.r.has(id) && linked(address) ? { running: true as const } : {}) });
        for (const [id, name] of p.x) if (!p.w.has(id)) (out[id] ??= []).push({ name });
      }
    }
    return out;
  }

  /** Each computer's version, for the store. */
  versions(projectId: string, out: Map<string, string>): void {
    const me = this.self();
    const mine = this.here.get(projectId);
    if (me && mine) out.set(`p:${me}`, String(mine.seq));
    for (const [address, p] of this.theirs.get(projectId) ?? []) out.set(`p:${address}`, String(p.seq));
  }

  /** One computer's word, as the store sends it. */
  item(projectId: string, address: string): unknown {
    const p = address === this.self() ? this.here.get(projectId) : this.theirs.get(projectId)?.get(address);
    return p ? { k: 'p', d: address, seq: p.seq, w: [...p.w], r: [...p.r], ...(p.x.size ? { x: Object.fromEntries(p.x) } : {}), ...(p.n ? { n: p.n } : {}) } : undefined;
  }

  /** Your other computers' words. → the keys that changed, and the tasks whose OR may have. */
  take(projectId: string, items: readonly unknown[]): { readonly changed: string[]; readonly flipped: ReadonlySet<string> } {
    const changed: string[] = [];
    const flipped = new Set<string>();
    for (const raw of items) {
      const p = Item.safeParse(raw);
      if (!p.success) continue;
      if (p.data.d === this.self()) {
        // What this computer said before it started again: what it says now is newer.
        const mine = this.here.get(projectId);
        if ((mine?.seq ?? 0) > p.data.seq || (mine && mine.seq === p.data.seq)) continue;
        this.here.set(projectId, { ...this.named(), w: mine?.w ?? new Set(), r: mine?.r ?? new Set(), x: mine?.x ?? new Map(), seq: p.data.seq + 1 });
        changed.push(`p:${p.data.d}`);
        continue;
      }
      const byDevice = this.theirs.get(projectId) ?? new Map<string, Presence>();
      this.theirs.set(projectId, byDevice);
      const had = byDevice.get(p.data.d);
      if (had && had.seq >= p.data.seq) continue;
      const next: Presence = { seq: p.data.seq, w: new Set(p.data.w), r: new Set(p.data.r), x: new Map(Object.entries(p.data.x ?? {})), ...(p.data.n ? { n: p.data.n } : {}) };
      for (const id of new Set([...(had?.w ?? []), ...next.w])) if (had?.w.has(id) !== next.w.has(id)) flipped.add(id);
      for (const id of new Set([...(had?.r ?? []), ...next.r])) if (had?.r.has(id) !== next.r.has(id)) flipped.add(id);
      byDevice.set(p.data.d, next);
      changed.push(`p:${p.data.d}`);
    }
    return { changed, flipped };
  }

  forget(projectId: string): void {
    this.here.delete(projectId);
    this.theirs.delete(projectId);
  }
}
