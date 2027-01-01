import { expect, it } from 'vitest';
import { firstMessages, needsTrust } from '../packages/mac/src/plugins/first-message.js';

/** A new chat that a plugin's page starts itself: who may, and what its answer counts for. */

it('needs all your trust to get what you wrote, or to add to it', () => {
  expect([needsTrust({}), needsTrust({ submits: false, note: null }), needsTrust({ submits: true }), needsTrust({ note: { title: 'a', text: 'b' } })]).toEqual([false, false, true, true]);
});

it('takes one answer for each message, and only a chat’s id as a yes', async () => {
  const sent: Array<{ key: string; n: number; text: string }> = [];
  const firsts = firstMessages((key, { n, text }) => sent.push({ key, n, text }));
  const [good, none, refused, left] = ['good', 'none', 'refused', 'left'].map((text) => firsts.ask('chat1', { text }).catch((err: Error) => err));
  expect(sent.map((m) => m.text)).toEqual(['good', 'none', 'refused', 'left']);
  firsts.answer(99, { chat: 'nobody-asked' });
  firsts.answer(sent[2]!.n, { error: 'You said no' });
  firsts.answer(sent[1]!.n, { chat: '' });
  firsts.answer(sent[0]!.n, { chat: 'wt-1' });
  firsts.answer(sent[0]!.n, { chat: 'wt-2' });
  firsts.drop();
  expect(await good).toBe('wt-1');
  expect(await refused).toMatchObject({ message: 'You said no' });
  expect(await none).toBeInstanceOf(Error);
  expect(await left).toBeInstanceOf(Error);
});
