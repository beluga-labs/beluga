import { languageName } from '@beluga/shared/claude-voice.js';
import type { DictationState } from './dictation.js';

/**
 * What a dictation asks you, in words: the message box (chat/Dictation.tsx) and the pill
 * (voicepill/PillView.tsx) both draw it from here, so they ask the same and take the same answers.
 */

/** Copy the words, let it all go, see your past dictations (these words among them), write it down once more, or the language you speak. The pill's window passes them on as they are (voice_pill.rs). */
export type DictationAnswer = 'copy' | 'drop' | 'retry' | 'history' | `language:${string}`;

export interface Choice {
  readonly answer: DictationAnswer;
  readonly label: string;
  readonly keys?: string;
  /** The one it suggests. */
  readonly main?: boolean;
}
export interface Question {
  readonly title: string;
  readonly text: string;
  /** Work goes on under it. */
  readonly busy?: boolean;
  readonly choices: readonly Choice[];
}

const DISCARD: Choice = { answer: 'drop', label: 'Discard', keys: 'esc' };
/** More than this don't fit on the pill; Settings has the others. */
const MOST_LANGUAGES = 5;

const wordsSoFar = (d: Extract<DictationState, { kind: 'writing' }>): string => d.phrases.map((p) => p.text ?? '').join(' ').trim();

/** `history`: past dictations are kept (Settings › Voice › History), so they can be opened from here, with these keys ('' : none). */
export function questionOf(d: DictationState, history?: string): Question | undefined {
  if (d.kind === 'kept') return { title: 'Keep what you said?', text: d.note ? `${d.note}. ${d.words}` : d.words, choices: [DISCARD, ...(history === undefined ? [] : [{ answer: 'history', label: 'History', ...(history ? { keys: history } : {}) } as const]), { answer: 'copy', label: 'Copy', keys: '↩', main: true }] };
  if (d.kind === 'failed')
    return {
      title: d.words ? 'A part couldn’t be written down' : 'Couldn’t write that down',
      text: `${d.why ? `${d.why.replace(/[.\s]+$/, '')}. ` : ''}Your recording is kept.${d.words ? ` So far: ${d.words}` : ''}`,
      choices: [DISCARD, ...(d.words ? [{ answer: 'copy', label: 'Copy the Rest' } as const] : []), { answer: 'retry', label: 'Try Again', keys: '↩', main: true }],
    };
  // Esc doesn't discard here: pressed twice, it would delete what you said before you could see it.
  if (d.kind === 'writing' && d.asks) return { title: 'Writing down what you said…', text: wordsSoFar(d) || 'You can copy it in a moment.', busy: true, choices: [{ answer: 'drop', label: 'Discard' }] };
  if (d.kind === 'language')
    return {
      title: 'Which language do you speak?',
      text: 'Claude writes down one at a time. Settings › Voice changes it later.',
      choices: [{ answer: 'drop', label: 'Not Now', keys: 'esc' }, ...d.languages.slice(0, MOST_LANGUAGES).map((code) => ({ answer: `language:${code}` as const, label: languageName(code) }))],
    };
  return undefined;
}
