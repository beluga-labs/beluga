import type { Access, FactoryItem, FactoryView } from '@beluga/shared/factory.js';

/**
 * Every factory action shows at once (BLG-1676): the one helper for start, Delete, Archive, access,
 * claim, release, knock, move and stop. It applies the change to the factories you see at once,
 * marks it pending, and waits. The factory's answer and then its pushed view (the factory link,
 * BLG-1640) confirm it. A refusal, a dropped link or no answer in time takes it back and says why.
 * No React here: the screens read it through factories.ts (useFactories, usePendingFactory).
 */

/** What an action changes in the factory's view, by the item's id (chats and worktrees have unique ids). */
export type FactoryChange =
  /** Delete, Archive, Move to another computer: the item goes. */
  | { readonly kind: 'drop'; readonly id: string }
  /** Open, Claimed or Private (Claim and Release of a chat too). */
  | { readonly kind: 'access'; readonly id: string; readonly access: Access }
  /** Claim (`by` you) or Release (no one) of a board task. */
  | { readonly kind: 'task'; readonly key: string; readonly by: string | undefined }
  /** Stop: it isn't running. */
  | { readonly kind: 'stop'; readonly id: string }
  /** Start, Knock, a queue move: nothing to show before the factory answers but that it's pending. */
  | { readonly kind: 'none'; readonly id?: string };

export interface PendingFactoryAction {
  readonly seq: number;
  readonly factory: string;
  readonly change: FactoryChange;
  /** sent: waiting on the call; answered: the factory said yes, waiting for its view to agree. */
  readonly state: 'sent' | 'answered';
  readonly until: number;
}

export interface OptimisticOptions {
  readonly now?: () => number;
  /** How long the factory has to answer before the change is taken back. */
  readonly answerMs?: number;
  /** How long an answered change is held while the factory's view catches up. */
  readonly holdMs?: number;
  /** Where a refusal or a timeout is said (a toast). */
  readonly onError: (text: string) => void;
  readonly setTimer?: (fn: () => void, ms: number) => unknown;
}

const ANSWER_MS = 15_000;
const HOLD_MS = 5_000;

/** The view after a change, as you should see it now. */
function applied(view: FactoryView, change: FactoryChange): FactoryView {
  const mapItems = (fn: (i: FactoryItem) => FactoryItem | undefined): FactoryView => ({ ...view, items: view.items.flatMap((i) => fn(i) ?? []) });
  switch (change.kind) {
    case 'drop':
      return mapItems((i) => (i.item.id === change.id ? undefined : i));
    case 'access':
      return mapItems((i) => (i.item.id === change.id ? { ...i, owned: { ...i.owned, access: change.access } } : i));
    case 'stop':
      return mapItems((i) => (i.item.id === change.id ? { ...i, running: false } : i));
    case 'task':
      return mapItems((i) => (i.tasks?.some((t) => t.key === change.key) ? { ...i, tasks: i.tasks.map((t) => (t.key !== change.key ? t : change.by ? { ...t, claimedBy: change.by } : (({ claimedBy: _c, ...rest }) => rest)(t))) } : i));
    case 'none':
      return view;
  }
}

/** Whether the factory's own view shows the change already. */
function shows(view: FactoryView, change: FactoryChange): boolean {
  const item = 'id' in change && change.id ? view.items.find((i) => i.item.id === change.id) : undefined;
  switch (change.kind) {
    case 'drop':
      return item === undefined;
    case 'access':
      return item === undefined || item.owned.access === change.access;
    case 'stop':
      return item === undefined || !item.running;
    case 'task':
      return view.items.flatMap((i) => i.tasks ?? []).find((t) => t.key === change.key)?.claimedBy === change.by;
    case 'none':
      return true;
  }
}

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export class OptimisticActions {
  private list: readonly PendingFactoryAction[] = [];
  private seq = 0;
  private views: readonly FactoryView[] = [];
  private readonly listeners = new Set<() => void>();

  constructor(private readonly opts: OptimisticOptions) {}

  /**
   * Run an action on a factory: its change shows now; the call's answer is returned (undefined: it
   * was refused, and taken back). `quiet`: the caller says a refusal itself (a screen's own toast).
   */
  async run(factory: string, change: FactoryChange, act: () => Promise<unknown>, opts: { readonly quiet?: boolean } = {}): Promise<unknown> {
    const seq = ++this.seq;
    this.set([...this.list, { seq, factory, change, state: 'sent', until: this.now() + (this.opts.answerMs ?? ANSWER_MS) }]);
    let late = false;
    const timer = new Promise<never>((_, reject) =>
      this.timer(() => {
        late = true;
        reject(new Error('The factory didn’t answer in time, so it’s back as it was.'));
      }, this.opts.answerMs ?? ANSWER_MS),
    );
    try {
      const value = await Promise.race([act(), timer]);
      this.answered(seq);
      return value;
    } catch (err) {
      this.drop(seq);
      if (!opts.quiet || late) this.opts.onError(errorText(err) || 'The factory refused it.');
      return undefined;
    }
  }

  /** The factories as you should see them: the factory's views with every pending change on them. */
  overlay(views: readonly FactoryView[]): readonly FactoryView[] {
    if (!this.list.length) return views;
    return views.map((v) => this.list.filter((p) => p.factory === v.id).reduce((acc, p) => applied(acc, p.change), v));
  }

  /** The factories' views as the daemon pushed them: answered changes they show are done. */
  heard(views: readonly FactoryView[]): void {
    this.views = views;
    this.settle();
  }

  /** Whether an item (or the whole factory, without `id`) has an action pending. */
  pending(factory: string, id?: string): boolean {
    return this.list.some((p) => p.factory === factory && (id === undefined || ('id' in p.change && p.change.id === id) || (p.change.kind === 'task' && p.change.key === id)));
  }

  all(): readonly PendingFactoryAction[] {
    return this.list;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  private answered(seq: number): void {
    const until = this.now() + (this.opts.holdMs ?? HOLD_MS);
    this.set(this.list.map((p) => (p.seq === seq ? { ...p, state: 'answered', until } : p)));
    this.settle();
    // Held no longer than this: the factory said yes, and its view (whatever it shows by then) wins.
    this.timer(() => this.drop(seq), this.opts.holdMs ?? HOLD_MS);
  }

  private settle(): void {
    const done = this.list.filter((p) => {
      if (p.state !== 'answered') return false;
      const view = this.views.find((v) => v.id === p.factory);
      return view !== undefined && shows(view, p.change);
    });
    if (done.length) this.set(this.list.filter((p) => !done.includes(p)));
  }

  private drop(seq: number): void {
    if (this.list.some((p) => p.seq === seq)) this.set(this.list.filter((p) => p.seq !== seq));
  }

  private set(next: readonly PendingFactoryAction[]): void {
    this.list = next;
    for (const l of [...this.listeners]) l();
  }

  private now(): number {
    return this.opts.now?.() ?? Date.now();
  }

  private timer(fn: () => void, ms: number): void {
    if (this.opts.setTimer) {
      this.opts.setTimer(fn, ms);
      return;
    }
    const t = setTimeout(fn, ms);
    (t as { unref?: () => void }).unref?.();
  }
}

/**
 * What a factory call changes, from its method and arguments: the same for the factory page's
 * calls and for the factory's own screen (pane-clients). `you`: your peer id there (meOn).
 */
export function changeOf(method: string, args: readonly unknown[], you: string | undefined): FactoryChange {
  const ref = args[1] as { readonly kind?: string; readonly id?: string } | undefined;
  const id = typeof ref?.id === 'string' ? ref.id : undefined;
  switch (method) {
    case 'factory.access.set': {
      const access = args[2];
      return id && (access === 'open' || access === 'claimed' || access === 'private') ? { kind: 'access', id, access } : { kind: 'none' };
    }
    case 'factory.claim':
      if (ref?.kind === 'task' && id) return { kind: 'task', key: id, by: you };
      return id ? { kind: 'access', id, access: 'claimed' } : { kind: 'none' };
    case 'factory.release':
      if (ref?.kind === 'task' && id) return { kind: 'task', key: id, by: undefined };
      return id ? { kind: 'access', id, access: 'open' } : { kind: 'none' };
    // On the factory's own screen: the workspace id comes first.
    case 'workspaces.archive':
    case 'workspaces.remove':
    case 'workspaces.movePack':
      return typeof args[0] === 'string' ? { kind: 'drop', id: args[0] } : { kind: 'none' };
    default:
      return id ? { kind: 'none', id } : { kind: 'none' };
  }
}

/** The factory screen's methods the helper takes (the rest go straight through). */
export const SCREEN_ACTIONS: ReadonlySet<string> = new Set(['workspaces.archive', 'workspaces.remove', 'workspaces.movePack', 'session.stopAgent', 'workspaces.startWorktree', 'board.start']);
