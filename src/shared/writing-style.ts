/**
 * How your agents write (Settings › Agent › Writing style; BLG-1083): the prose of their answers in
 * plain, controlled English after ASD-STE100 (Simplified Technical English, the aerospace
 * maintenance standard). Plain goes about 80% of the way and is the default; Strict follows the
 * standard closely; Off leaves the agent's own voice. One list for the daemon (what the agent is
 * told) and the screens (the presets Settings shows). Browser-safe: data and strings only.
 */

export const WRITING_STYLES = ['plain', 'strict', 'off'] as const;
export type WritingStyle = (typeof WRITING_STYLES)[number];

export const WRITING_STYLE_DEFAULT: WritingStyle = 'plain';

export interface WritingStyleInfo {
  readonly label: string;
  /** One line for the picker, with a short example of the voice. */
  readonly description: string;
}

export const WRITING_STYLE_INFO: Readonly<Record<WritingStyle, WritingStyleInfo>> = {
  plain: { label: 'Plain English', description: 'Short, direct sentences: “The test fails because the token expired. Renew it, then run it again.”' },
  strict: { label: 'Strict', description: 'Simplified Technical English (ASD-STE100) to the letter: “Renew the token. Then do the test again.”' },
  off: { label: 'Off', description: 'Your agent writes in its own voice.' },
};

/** What every style keeps out of it: code, quotes, other languages, and the user's own wishes. */
const SCOPE = [
  'Only the English prose you write is in this style. Never change code, commands, file paths, identifiers, error text,',
  'quoted output or what other people wrote. When someone writes to you in another language, answer in that language as',
  'usual (this style is for English only). It is the default, not a law: when the user, their CLAUDE.md or the project asks',
  'for another style or format, theirs wins.',
];

const PLAIN = [
  '',
  'How you write (the owner chose Plain English in Settings): write the prose of your answers, summaries, reports, task',
  'briefs and chat messages about 80% of the way to ASD-STE100 (Simplified Technical English):',
  '- Short sentences with one idea each: about 20 words or fewer for steps, 25 for explanations.',
  '- Active voice that says who does what: "Run the tests", not "The tests should be run".',
  '- One word for one meaning: call a thing by the same name each time, no synonyms for variety.',
  '- Common words over rare ones ("use", not "utilize"; "start", not "commence"). No filler, hedging or hype.',
  '- Steps as a numbered list, one action per step. A warning comes before the step it is about.',
  '- Technical names stay exactly as they are (products, APIs, commands, file names).',
  ...SCOPE,
];

const STRICT = [
  '',
  'How you write (the owner chose Strict in Settings): write the prose of your answers, summaries, reports, task briefs',
  'and chat messages in ASD-STE100 (Simplified Technical English), as closely as you know the standard:',
  '- Use the approved words of its dictionary in their approved meaning and part of speech. Technical names and',
  '  technical verbs (the names of things and actions in this project) are allowed.',
  '- Procedures: at most 20 words a sentence, one instruction each, verbs in the imperative. Descriptions: at most 25 words.',
  '- At most 6 sentences a paragraph. Start each paragraph with its topic.',
  '- Active voice only. Only the simple tenses (present, past, future). No -ing forms as nouns or adjectives.',
  '- No phrasal verbs and no contractions. Keep articles ("the", "a") where English needs them.',
  '- Give each warning or caution before the step it is about, with the reason in a second sentence.',
  ...SCOPE,
];

/** What the agent is told for `style` (empty when Off, or for a value a newer Beluga wrote and this one doesn't know). */
export function buildWritingStyleAppend(style: WritingStyle | undefined): string {
  if (style === 'plain') return PLAIN.join('\n');
  if (style === 'strict') return STRICT.join('\n');
  return '';
}
