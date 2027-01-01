/**
 * A whale's message as a person reads it. The agent in the chat gets the prompt as it was written;
 * the card (the app and the phone) shows this: without the line that only says a whale sent it, its
 * steps as a list, and a short lead for a long one. Nothing else of it is changed or left out. Pure
 * and browser-safe.
 */
export interface WhaleMessage {
  /** The whole message, as Markdown. */
  readonly text: string;
  /** What to show of a long one until it is opened (absent: it is short, show it all). */
  readonly lead?: string;
  /** What comes after the lead (with `lead` only). */
  readonly rest?: string;
  /** How many numbered steps `rest` has, from two. */
  readonly steps?: number;
}

/** "Automatic wake-up from a whale, not a message from the owner.": the card's header says it. Only that exact kind of sentence. */
const NOTICE = /^(?:this is an? )?automatic (?:wake-?up|message|prompt) from (?:a|the|your) whale(?:,? (?:and )?not (?:a message )?from (?:the|your) (?:owner|user))?\.\s+/i;

/** More than this after the lead is folded. */
const FOLD_OVER = 200;
const LEAD_MAX = 240;

export const withoutWhaleNotice = (text: string): string => text.trim().replace(NOTICE, '');

export function whaleMessage(raw: string): WhaleMessage {
  const said = withoutWhaleNotice(raw);
  const text = said.includes('\n') ? said : unflattened(said);
  const lead = leadOf(text);
  if (lead === undefined || text.length - lead.length <= FOLD_OVER) return { text };
  const rest = text.slice(lead.length).trim();
  const steps = rest.match(/^\d{1,2}[.)]\s/gm)?.length ?? 0;
  return { text, lead, rest, ...(steps > 1 ? { steps } : {}) };
}

/** One long line: its first sentence on its own, its "1. … 2. …" as a list, its GitHub links by name. */
function unflattened(line: string): string {
  // With code in it a number or a link may be part of a command: left as written.
  if (line.includes('`')) return line;
  const at = stepStarts(line);
  const intro = at.length ? line.slice(0, at[0]).trim() : line;
  const first = line.length > FOLD_OVER ? sentenceOf(intro) : undefined;
  const rest = first === undefined ? '' : intro.slice(first.length).trim();
  const steps = at.map((from, i) => line.slice(from, at[i + 1]).trim());
  return [...(rest ? [first!, rest] : [intro]), steps.join('\n')].filter(Boolean).map(namedLinks).join('\n\n');
}

/** Where "1.", "2.", … start: in order from 1, each at the start or after the end of a sentence or clause. Fewer than two: none. */
function stepStarts(line: string): number[] {
  const starts: number[] = [];
  for (const m of line.matchAll(/(?:^|(?<=[.:;,!?)]\s+))(\d{1,2})\.\s+(?=\S)/g)) if (Number(m[1]) === starts.length + 1) starts.push(m.index);
  return starts.length > 1 ? starts : [];
}

/** The first sentence, when another follows it. None when the cut is inside bold, code or a link: neither half would read right. */
function sentenceOf(text: string): string | undefined {
  const said = /^.{8,}?(?<!\b(?:e\.g|i\.e|vs|etc|approx|No))[.!?](?=\s+[^\sa-z])/u.exec(text)?.[0];
  if (said === undefined) return undefined;
  const count = (mark: string): number => said.split(mark).length - 1;
  return ['**', '__', '`'].every((m) => count(m) % 2 === 0) && count('[') === count(']') ? said : undefined;
}

const namedLinks = (text: string): string =>
  text.replace(/(?<![(\[<"=\w])https:\/\/github\.com\/[\w.-]+\/([\w.-]+)\/(?:pull|issues)\/(\d+)(?![\w/#?-])/g, (url, repo: string, n: string) => `[${repo} #${n}](${url})`);

/** The first paragraph, or its first sentence when that is long. None when it starts with a list, code, a table or a quote. */
function leadOf(text: string): string | undefined {
  const first = text.split(/\n\s*\n|\n(?=\s*(?:[-*+]|\d+[.)])\s)/, 1)[0]!.trim();
  if (/^(?:[-*+]\s|\d+[.)]\s|```|~~~|\||>)/.test(first)) return undefined;
  if (first.length <= LEAD_MAX) return first;
  const sentence = sentenceOf(first);
  return sentence !== undefined && sentence.length <= LEAD_MAX ? sentence : undefined;
}
