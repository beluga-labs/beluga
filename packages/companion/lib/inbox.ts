import { useSyncExternalStore } from 'react';
import { calls } from './link/calls';
import type { InboxNotice } from './link/protocol';
import { store } from './store';

/**
 * What you do in the inbox shows at once: a cleared line goes, a read one dims, until the computer's
 * own view says the same (or it says no, and the line is back).
 */
type Line = Pick<InboxNotice, 'id'> & { readonly on?: string };
type Change = 'read' | 'unread' | 'cleared';
const keyOf = (n: Line): string => `${n.on ?? ''}|${n.id}`;

/** A read mark stands in for the computer's own this long: after that its view says (you may have marked it there). */
const STANDS_MS = 8_000;
interface Made {
  readonly to: Change;
  readonly at: number;
}

let changes: ReadonlyMap<string, Made> = new Map();
const listeners = new Set<() => void>();
const set = (next: ReadonlyMap<string, Made>): void => {
  changes = next;
  for (const l of listeners) l();
};

export const useNoticeChanges = (): ReadonlyMap<string, Made> =>
  useSyncExternalStore(
    (l) => (listeners.add(l), () => void listeners.delete(l)),
    () => changes,
  );

export function withChanges<N extends InboxNotice & { readonly on?: string }>(notices: readonly N[], made: ReadonlyMap<string, Made>, now = Date.now()): readonly N[] {
  return notices.flatMap((n) => {
    const c = made.get(keyOf(n));
    if (c?.to === 'cleared') return [];
    return [c && now - c.at < STANDS_MS ? { ...n, read: c.to === 'read' } : n];
  });
}

/** Not queued: what's cleared later could be something you haven't seen. */
function make(lines: readonly Line[], change: Change, id?: number): void {
  set(new Map([...changes, ...lines.map((n) => [keyOf(n), { to: change, at: Date.now() }] as const)]));
  const computers = [...new Set(lines.map((n) => n.on))];
  for (const on of computers) {
    const call = change === 'cleared' ? calls.noticeClear(id) : change === 'read' ? calls.noticeRead(id) : calls.noticeUnread(id!);
    store.call(call, { queue: false, ...(on ? { on } : {}) }).catch((e: Error) => {
      const back = new Map(changes);
      for (const n of lines) if (n.on === on) back.delete(keyOf(n));
      set(back);
      store.toast({ text: e.message, tone: 'error' });
    });
  }
}

export const inbox = {
  read: (n: Line): void => make([n], 'read', n.id),
  unread: (n: Line): void => make([n], 'unread', n.id),
  clear: (n: Line): void => make([n], 'cleared', n.id),
  readAll: (all: readonly Line[]): void => make(all, 'read'),
  clearAll: (all: readonly Line[]): void => make(all, 'cleared'),
};
