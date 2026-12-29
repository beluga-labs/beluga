import type { BriefAsk } from '../agent/request-brief.js';
import { type BriefView, type RequestBrief, checkedAgainst, cleanBrief, overstates, unreadBrief } from '../shared/request-brief.js';
import type { TrustLevel } from './trust.js';

/** Your own agent reads a request and says what it comes down to (Session.briefRequest). */
export type Summarize = (ask: BriefAsk) => Promise<RequestBrief | undefined>;

/**
 * Whether your own agent has to read this request: always for someone you're asked about each time
 * (what they say about their own request counts for nothing), and for anyone who sent no summary
 * with it (an older Beluga, or a person who typed it).
 */
export const needsOwnBrief = (trust: TrustLevel, sent: unknown): boolean => trust === 'ask' || !cleanBrief(sent);

/** Requests of one person your agent reads at once: more are asked about without a summary, so nobody can spend your plan. */
const MAX_READING = 3;
const reading = new Map<string, number>();

async function readOne(ask: BriefAsk, summarize: Summarize): Promise<RequestBrief | undefined> {
  reading.set(ask.from, (reading.get(ask.from) ?? 0) + 1);
  try {
    return await summarize(ask).catch(() => undefined);
  } finally {
    const left = reading.get(ask.from)! - 1;
    if (left > 0) reading.set(ask.from, left);
    else reading.delete(ask.from);
  }
}

/** What you read before you decide on a request, and who wrote it. It never decides anything itself. */
export async function briefFor(input: { readonly trust: TrustLevel; readonly sent?: unknown; readonly ask: BriefAsk; readonly summarize?: Summarize | undefined }): Promise<BriefView> {
  const { ask } = input;
  const command = ask.kind === 'run' ? ask.text : undefined;
  const theirs = needsOwnBrief(input.trust, input.sent) ? undefined : cleanBrief(input.sent);
  // One that calls a command harmless when that isn't certain is not taken at its word: your agent reads it.
  if (theirs && !overstates(theirs, command)) return { ...theirs, by: 'sender' };
  // It couldn't be read, or took too long: you're asked all the same, and the card says so.
  const own = input.summarize && (reading.get(ask.from) ?? 0) < MAX_READING ? await readOne(ask, input.summarize) : undefined;
  return own ? { ...checkedAgainst(own, command), by: 'own' } : unreadBrief();
}
