/** Characters that draw nothing, look like a plain space or turn the text around, in every plane (tags, variation selectors): only a space, a tab and a line break stay. */
const UNSEEN = /(?! )[\p{Cc}\p{Cf}\p{Z}\p{Default_Ignorable_Code_Point}\u2800]/gu;

/**
 * A command as a person must read it before a yes covers it (Approval.whole): every line break shows
 * (↵), and characters that draw nothing, look like a space or turn the text around show as their code, so no part of it
 * is out of sight. For showing only, never for running. The store keeps a card's text this way, so
 * every screen has it. Browser-safe.
 */
export const exactText = (text: string): string =>
  text.replace(UNSEEN, (c) => (c === '\n' ? '↵\n' : c === '\t' ? c : `\\u{${c.codePointAt(0)!.toString(16)}}`));
