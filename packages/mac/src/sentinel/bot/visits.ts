import type { AppState } from '@beluga/core/store.js';
import { botChannel, botOf } from '@beluga/core/sentinel/bot.js';
import { type Sentinel, firstLine } from '@beluga/core/sentinel/model.js';

/**
 * Who comes by, and with what (docs/sentinel-bots.md, Alive): a question first, then the newest thing
 * one of them said since the window opened. Never while you are among them, never one twice. Pure.
 */
export interface Visit {
  /** The same visit is made once. */
  readonly key: string;
  readonly sentinelId: string;
  readonly text: string;
  readonly at: number;
  /** A question: its answers come along. */
  readonly askId?: string;
  /** The run it tells of, for the numbers it kept. */
  readonly runId?: string;
  /** The number it is about. */
  readonly metric?: string;
  /** The thought that brought it. */
  readonly thought?: string;
}

/** Where you see them anyway: who asks is in the list there, and what they said a click away. */
export const amongThem = (view: AppState['view']): boolean => view.kind.startsWith('sentinel') || view.kind === 'dashboard';

/** News older than this isn't news. */
const FRESH_MS = 30 * 60_000;
const WORDS = 180;

export function nextVisit(st: Pick<AppState, 'log' | 'sentinel' | 'view'>, been: ReadonlySet<string>, since: number, now: number): Visit | undefined {
  if (amongThem(st.view)) return undefined;
  const items = new Map(st.sentinel.items.map((s) => [s.id, s]));
  const comes = (s: Sentinel | undefined): s is Sentinel => Boolean(s && botOf(s).visits !== false && s.from?.mine !== false);
  const asks = (st.sentinel.chats?.chats ?? []).flatMap((c): Visit[] => {
    const s = c.sentinelId ? items.get(c.sentinelId) : undefined;
    return c.ask && comes(s) && !been.has(c.ask.id) ? [{ key: c.ask.id, sentinelId: s.id, text: c.ask.text, at: c.ask.at, askId: c.ask.id, ...(c.ask.runId ? { runId: c.ask.runId } : {}), ...(c.ask.metric ? { metric: c.ask.metric } : {}), ...(c.ask.thought ? { thought: c.ask.thought } : {}) }] : [];
  });
  if (asks.length) return asks.sort((a, b) => b.at - a.at)[0];
  const byChannel = new Map(st.sentinel.items.map((s) => [botChannel(s.id), s]));
  for (let i = st.log.length - 1; i >= 0; i--) {
    const l = st.log[i]!;
    if (l.type !== 'chat' || !l.bot) continue;
    if (l.ts <= since || now - l.ts > FRESH_MS) break;
    const s = byChannel.get(l.channel);
    if ((l.bot.kind !== 'run' && l.bot.kind !== 'note') || been.has(l.id) || !comes(s)) continue;
    return { key: l.id, sentinelId: s.id, text: firstLine(l.text, WORDS), at: l.ts, ...(l.bot.runId ? { runId: l.bot.runId } : {}), ...(l.bot.metric ? { metric: l.bot.metric } : {}), ...(l.bot.thought ? { thought: l.bot.thought } : {}) };
  }
  return undefined;
}
