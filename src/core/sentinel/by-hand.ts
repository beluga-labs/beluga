import { createHash } from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';
import { readJson, writeJson } from '../../net/mesh/files.js';
import type { Sentinel } from './model.js';

/**
 * The messages you scheduled in one of your chats yourself (the message box's Schedule): sent later,
 * they are still your own word (core/agent-host.ts ownWord). Kept apart from the sentinels, by what
 * each said when you made it: a change by anyone (your agent, another computer, a factory) no longer
 * matches, and nothing that comes from elsewhere can say it was yours.
 */

const Saved = z.record(z.string(), z.string());

export class ByHand {
  private marks: Record<string, string>;
  private readonly file: string | undefined;

  constructor(dir: string | null) {
    this.file = dir ? path.join(dir, 'scheduled-by-hand.json') : undefined;
    const saved = this.file ? Saved.safeParse(readJson(this.file)) : undefined;
    this.marks = saved?.success ? saved.data : {};
  }

  /** You made or changed it on a screen, just now. A change keeps the mark only of one that had it. `known`: the sentinels there are. */
  made(s: Sentinel, known: readonly Sentinel[]): void {
    const ids = new Set(known.map((k) => k.id));
    this.marks = Object.fromEntries(Object.entries({ ...this.marks, [s.id]: printOf(s) }).filter(([id]) => ids.has(id)));
    if (this.file) writeJson(this.file, this.marks);
  }

  /** Whether this is one message you scheduled, as you wrote it: a time, and nothing else, sends it, and nothing is filled in. */
  holds(s: Sentinel): boolean {
    if (this.marks[s.id] !== printOf(s) || s.from || s.team || s.away) return false;
    const [step, ...more] = s.steps;
    return (s.trigger.kind === 'schedule' || s.trigger.kind === 'once') && !more.length && step?.kind === 'chat' && !step.text.includes('{{');
  }
}

const printOf = (s: Sentinel): string => createHash('sha256').update(JSON.stringify([s.trigger.kind, s.steps])).digest('hex');
