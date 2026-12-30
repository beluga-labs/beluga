/** When a dictation counts as left, and what the pill says when it ends (dictation-away.ts). No window here, so it's tested on its own. */

/** What of the dictation's state this needs (dictation.ts DictationState). */
interface Ended {
  readonly kind: string;
  readonly error?: string | undefined;
  /** Claude didn't write it down: why, and who did. */
  readonly note?: string | undefined;
  readonly ended?: 'box' | 'sent' | 'field' | 'copied' | undefined;
}
export interface EndedSaid {
  readonly kind: 'pasted' | 'copied' | 'waits' | 'instead' | 'error';
  readonly text: string;
}

/** It's going on, and you can't see it in the message box. `boxless`: it has none, so all of it shows elsewhere (getting ready and what esc asks too). */
export const isAway = (kind: string, homeShown: boolean, focused: boolean, boxless = false): boolean =>
  boxless ? kind !== 'off' : (kind === 'listening' || kind === 'writing') && !(homeShown && focused);

/** What the pill says when it ended while you were away (nothing: you see it in the chat, or it was thrown away). */
export function endedWords(d: Ended): EndedSaid | undefined {
  // The recording is kept, and its box asks about it.
  if (d.kind === 'failed') return { kind: 'error', text: 'Not written down. It’s kept in Beluga' };
  if (d.kind !== 'off') return undefined;
  if (d.error) return { kind: 'error', text: d.error };
  if (d.note && d.ended && d.ended !== 'copied') return { kind: 'instead', text: d.note };
  if (d.ended === 'sent') return { kind: 'pasted', text: 'Sent' };
  if (d.ended === 'field') return { kind: 'pasted', text: 'Written in' };
  if (d.ended === 'copied') return { kind: 'copied', text: 'It’s on the clipboard' };
  return d.ended === 'box' ? { kind: 'waits', text: 'It’s in your message box' } : undefined;
}
