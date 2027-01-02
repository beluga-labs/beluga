import { useMemo, useSyncExternalStore } from 'react';
import type { SocketClient } from '@beluga/ipc/socket-client.js';
import type { WaitingCall } from '@beluga/ipc/coming-back.js';
import { webServed } from './boot.js';

/**
 * What you wrote in a browser while its computer couldn't be reached (docs/web.md, Coming back). The message box is
 * empty the moment you send, so until the words have arrived they're kept here, and in this browser's storage in case
 * the page goes before the link is back. On this page they go by themselves, once. What a page before this one left,
 * or what went out just as Beluga restarted, waits for you: it may have arrived.
 */

const KEY = 'beluga.outbox.v1';
const MAX = 50;

export interface Unsent {
  readonly key: string;
  readonly method: WaitingCall['method'];
  readonly args: readonly unknown[];
  readonly at: number;
  /** It goes by itself once the link is back; else you decide. */
  readonly goes: boolean;
}

/** The words of a send, whichever way it went. */
export function wordsOf({ method, args }: Pick<Unsent, 'method' | 'args'>): string {
  const at = method === 'session.submit' ? args[0] : args[1];
  if (typeof at === 'string') return at;
  const text = (at as { text?: unknown } | undefined)?.text;
  return typeof text === 'string' ? text : 'A message';
}

const isUnsent = (v: unknown): v is Unsent => typeof v === 'object' && v !== null && typeof (v as Unsent).key === 'string' && typeof (v as Unsent).method === 'string' && Array.isArray((v as Unsent).args) && typeof (v as Unsent).at === 'number';

function stored(): readonly Unsent[] {
  try {
    const kept = JSON.parse(localStorage.getItem(KEY) ?? '[]') as unknown;
    return Array.isArray(kept) ? kept.filter(isUnsent) : [];
  } catch {
    return [];
  }
}

export class Outbox {
  /** Yours to decide on. */
  private left: readonly Unsent[] = stored().map((u) => ({ ...u, goes: false }));
  /** Every one this page has had: what it writes back leaves another tab's alone. */
  private readonly had = new Set(this.left.map((u) => u.key));
  private all: readonly Unsent[] = this.left;
  private readonly listeners = new Set<() => void>();
  private readonly page = Math.random().toString(36).slice(2, 10);

  constructor(private readonly client: SocketClient) {
    client.onLink(() => this.changed());
    client.onUnsure((call) => {
      this.left = [...this.left, this.unsent(call, false)].slice(-MAX);
      this.changed();
    });
  }

  get list(): readonly Unsent[] {
    return this.all;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  /** Send one that waited for you (again). */
  send(u: Unsent): void {
    this.drop(u);
    void (this.client.call as (method: string, ...args: unknown[]) => Promise<unknown>)(u.method, ...u.args).catch(() => undefined);
  }

  drop(u: Unsent): void {
    this.left = this.left.filter((x) => x.key !== u.key);
    this.changed();
  }

  private unsent(call: WaitingCall, goes: boolean): Unsent {
    return { key: `${this.page}-${call.id}`, method: call.method, args: call.args, at: call.at, goes };
  }

  private changed(): void {
    const next = [...this.left, ...this.client.waiting.map((c) => this.unsent(c, true))];
    if (next.length === this.all.length && next.every((u, i) => u.key === this.all[i]!.key && u.goes === this.all[i]!.goes)) return;
    this.all = next;
    for (const u of next) this.had.add(u.key);
    try {
      const kept = [...stored().filter((u) => !this.had.has(u.key)), ...next];
      if (kept.length) localStorage.setItem(KEY, JSON.stringify(kept));
      else localStorage.removeItem(KEY);
    } catch {
      // Storage full or off: they're still here while the page is.
    }
    for (const l of [...this.listeners]) l();
  }
}

const boxes = new WeakMap<SocketClient, Outbox>();
const NONE: readonly Unsent[] = [];

/** The page's outbox, or none in the app (it has its computer with it). */
export function useOutbox(client: SocketClient): { readonly box: Outbox | undefined; readonly list: readonly Unsent[] } {
  const box = useMemo(() => {
    if (!webServed()) return undefined;
    const had = boxes.get(client) ?? new Outbox(client);
    boxes.set(client, had);
    return had;
  }, [client]);
  const list = useSyncExternalStore(
    (l) => box?.subscribe(l) ?? (() => undefined),
    () => box?.list ?? NONE,
  );
  return { box, list };
}
