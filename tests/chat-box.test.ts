import { describe, expect, it } from 'vitest';
import { boxedChats, chatBox, plainChats, toChatBox } from '../packages/mac/src/chat/chat-box.js';

const OWNER = 'pK3-x_Q9aZ01bC2dE3fG4hI5jK6lM7nO';
const LOGIN = `${OWNER}/ws:wt-abc123`;
const NOTES = `${OWNER}/mac:assistant`;
const refs = new Map([
  ['Fix\u00a0login', LOGIN],
  ['Notes', NOTES],
]);
const refOf = (label: string): string | undefined => refs.get(label);

/** The name with a word joiner between its characters: no line breaks inside it. */
const glued = (name: string): string => [...name].join('\u2060');

describe('a chat mention is written short in the message box', () => {
  it('a mention becomes its title in brackets, as wide as its chip, and the box learns its ref', () => {
    const learnt: Array<[string, string]> = [];
    const boxed = toChatBox(`see @Fix login (chat: ${LOGIN}) and`, (label, ref) => learnt.push([label, ref]));
    expect(boxed).toBe(`see [@\u2007${glued('Fix\u00a0login')}] and`);
    expect(learnt).toEqual([['Fix\u00a0login', LOGIN]]);
    expect(chatBox('Fix login')).toBe(`[@\u2007${glued('Fix\u00a0login')}]`);
  });

  it('goes out as the whole mention again, with its ref', () => {
    const boxed = toChatBox(`see @Fix login (chat: ${LOGIN}) and @Notes (chat: ${NOTES})`, () => undefined);
    expect(plainChats(boxed, refOf)).toBe(`see @Fix login (chat: ${LOGIN}) and @Notes (chat: ${NOTES})`);
  });

  it('finds where each short mention is, and which chat it is', () => {
    expect(boxedChats('see [@\u2007Notes] and', refOf)).toEqual([{ start: 4, end: 13, ref: NOTES, label: 'Notes' }]);
    // Not a worktree's ("[\u2007name]"), an image's ("[1\u2007name]"), or a title it doesn't know.
    expect(boxedChats('[\u2007Notes] [1\u2007Notes] [@\u2007Nothing]', refOf)).toEqual([]);
  });

  it('never lets the characters that hold a title together out, and still reads a draft from before them', () => {
    const title = 'Read https://x.dev/a-b: 4-5 "ideas" 👩‍💻';
    const ref = (label: string): string | undefined => (label === title.replace(/ /g, '\u00a0') ? NOTES : undefined);
    const whole = `see @${title} (chat: ${NOTES})`;
    expect(plainChats(`see ${chatBox(title)}`, ref)).toBe(whole);
    expect(plainChats(`see [@\u2007${title.replace(/ /g, '\u00a0')}]`, ref)).toBe(whole);
    // The longest title, and one whose chat is gone.
    const long = 'a-'.repeat(60);
    expect(boxedChats(chatBox(long), () => NOTES)).toHaveLength(1);
    expect(plainChats(chatBox('Gone-chat'), () => undefined)).toBe('[@\u2007Gone-chat]');
  });
});
