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

describe('a chat mention is written short in the message box', () => {
  it('goes out as the whole mention again, with its ref', () => {
    const boxed = toChatBox(`see @Fix login (chat: ${LOGIN}) and @Notes (chat: ${NOTES})`, () => undefined);
    expect(plainChats(boxed, refOf)).toBe(`see @Fix login (chat: ${LOGIN}) and @Notes (chat: ${NOTES})`);
  });

  it('holds a title together in the box only: never sent, and a draft from before still reads', () => {
    const title = 'Read https://x.dev/a-b: 4-5 "ideas" 👩‍💻';
    const label = title.replace(/ /g, '\u00a0');
    const ref = (l: string): string | undefined => (l === label ? NOTES : undefined);
    const whole = `see @${title} (chat: ${NOTES})`;
    expect(plainChats(`see ${chatBox(title)}`, ref)).toBe(whole);
    expect(plainChats(`see [@\u2007${label}]`, ref)).toBe(whole);
    // The longest title is still found; one whose chat is gone, or half deleted, goes out clean.
    expect(boxedChats(chatBox('a-'.repeat(60)), () => NOTES)).toHaveLength(1);
    expect(plainChats(chatBox('Gone-chat'), () => undefined)).toBe('[@\u2007Gone-chat]');
    expect(plainChats(chatBox('Half-gone').slice(0, -4), ref)).toBe('[@\u2007Half-go');
  });
});
