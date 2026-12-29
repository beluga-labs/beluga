import { z } from 'zod';
import { onlyLooks } from '../agent/only-looks.js';

/**
 * What a friend's request comes down to, in plain words: the one thing you read before you say yes
 * or no. Who writes it depends on how much you trust them (core/request-briefer.ts):
 *
 *  - Ask me each time: your own agent, from the request itself. What the sender says about it is
 *    not used, so nobody can say one thing and ask for another.
 *  - Trusted: their agent, sent along with the request.
 *  - A file, or a talk between agents: Beluga, which knows exactly what those do.
 *
 * Browser-safe: every screen draws it.
 */

const LINE = 200;
export const MAX_EFFECTS = 4;
export const MAX_BRIEF_STEPS = 8;

/** A brief as an agent writes it, and as it travels with a request. */
export const RequestBrief = z.object({
  /** What they want, to follow "wants to": "see which ports are open". */
  what: z.string().min(1).max(LINE),
  /** What it does to the receiver's computer, and what goes back, one line each. */
  effects: z.array(z.string().min(1).max(LINE)).min(1).max(MAX_EFFECTS),
  /** It changes something (files, settings, accounts, anything sent or run that isn't only a look). */
  changes: z.boolean(),
  /** What the agent would do, in order. */
  steps: z.array(z.string().min(1).max(LINE)).max(MAX_BRIEF_STEPS).default([]),
});
export type RequestBrief = z.infer<typeof RequestBrief>;

/** Who wrote it: your agent, the sender's agent, Beluga itself, or nobody (it could not be summed up). */
export const BRIEF_AUTHORS = ['own', 'sender', 'beluga', 'none'] as const;
export type BriefAuthor = (typeof BRIEF_AUTHORS)[number];

/** The brief as it's shown, with who wrote it. */
export const BriefView = RequestBrief.extend({ by: z.enum(BRIEF_AUTHORS) });
export type BriefView = z.infer<typeof BriefView>;

/** Control characters and marks that turn text around: nothing a sender writes may disguise what is shown. */
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]+/g;
const line = (text: string): string => {
  const flat = text.replace(HIDDEN, ' ').replace(/\s+/g, ' ').trim();
  return flat.length > LINE ? `${flat.slice(0, LINE - 1)}…` : flat;
};

/** A brief from an agent or the network → one that's safe to show; undefined when there's nothing usable in it. */
export function cleanBrief(raw: unknown): RequestBrief | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const lines = (v: unknown, max: number): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').map(line).filter(Boolean).slice(0, max) : []);
  const parsed = RequestBrief.safeParse({
    what: typeof r.what === 'string' ? line(r.what).replace(/[.!]+$/, '') : '',
    effects: lines(r.effects, MAX_EFFECTS),
    // Only a plain "false" is a promise that nothing changes.
    changes: r.changes !== false,
    steps: lines(r.steps, MAX_BRIEF_STEPS),
  });
  return parsed.success ? parsed.data : undefined;
}

/** A brief that says a command only reads, when that isn't certain. */
export const overstates = (brief: RequestBrief, command: string | undefined): boolean => command !== undefined && !brief.changes && !onlyLooks(command);

/** A command that isn't certain to only look is never shown as one, whoever says so. */
export const checkedAgainst = (brief: RequestBrief, command: string | undefined): RequestBrief =>
  overstates(brief, command) ? { ...brief, changes: true, effects: ['Beluga can’t be sure that this command only reads.', ...brief.effects].slice(0, MAX_EFFECTS) } : brief;

/** Nobody could sum it up: said plainly, and never taken for harmless. */
export const unreadBrief = (): BriefView => ({
  what: 'do something your agent could not sum up',
  effects: ['Beluga can’t say what this does. Read the request under See more before you decide.'],
  changes: true,
  steps: [],
  by: 'none',
});

/** A file: Beluga sends it itself, so it knows all there is to know. */
export const fileBrief = (name: string, to: string): BriefView => {
  const file = line(name) || 'a file';
  return {
    what: `get a copy of ${file}`,
    effects: ['Nothing on your computer changes.', `${line(to)} gets this one file.`],
    changes: false,
    steps: [`Beluga reads ${file}`, `Beluga sends it to ${line(to)}`],
    by: 'beluga',
  };
};

/** Turns of a talk that one yes covers at most. */
export const MAX_TALK_TURNS = 20;

/** Two agents that only talk (a talk or cross-reference dialogue): one yes covers its turns. */
export const talkBrief = (topic: string, turns: number, to: string): BriefView => ({
  what: `have your agents talk about ${line(topic)}`.slice(0, LINE),
  effects: ['Your agent only answers in words. It changes nothing.', `${line(to)} reads what your agent says, for at most ${turns} turns.`],
  changes: false,
  steps: [],
  by: 'beluga',
});

/** "Read only" / "Makes changes": the first thing the card says. */
export const accessWords = (brief: Pick<BriefView, 'changes' | 'by'>): string => (brief.by === 'none' ? 'Not clear' : brief.changes ? 'Makes changes' : 'Read only');

/** Who wrote it, in words (under See more). */
export const authorWords = (brief: Pick<BriefView, 'by'>, peer: string): string =>
  brief.by === 'own' ? 'Your agent read the request and wrote this.' : brief.by === 'sender' ? `${peer}’s agent wrote this.` : brief.by === 'beluga' ? 'Beluga wrote this.' : 'Your agent could not read the request in time.';

/** The brief as one line, for a notification. */
export const briefLine = (brief: BriefView): string => `${accessWords(brief)}. ${brief.effects.join(' ')}`;
