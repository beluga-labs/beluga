import { describe, expect, it } from 'vitest';
import { whaleMessage } from '../src/shared/whale-message.js';

const FLAT =
  'Automatic wake-up from a whale, not a message from the owner. A PR merged in web. Check if https://github.com/acme/web/pull/211 is merged. If it is not merged, do nothing. If it is merged: 1. Wait for the deploy of version 2.1 to finish. 2. Move the domain shop.acme.dev to web (team acme). 3. Delete the project only if the owner answered that it is OK. If there is no answer, ask again and do not delete.';

describe('whaleMessage', () => {
  it('opens up one flat paragraph: a lead, its steps as a list, every condition kept', () => {
    const got = whaleMessage(FLAT);
    expect(got.steps).toBe(3);
    expect(`${got.lead}\n\n${got.rest}`).toBe(got.text);
    expect(got).toMatchObject({
      lead: 'A PR merged in web.',
      text: [
        'A PR merged in web.',
        '',
        'Check if [web #211](https://github.com/acme/web/pull/211) is merged. If it is not merged, do nothing. If it is merged:',
        '',
        '1. Wait for the deploy of version 2.1 to finish.',
        '2. Move the domain shop.acme.dev to web (team acme).',
        '3. Delete the project only if the owner answered that it is OK. If there is no answer, ask again and do not delete.',
      ].join('\n'),
    });
  });

  it('leaves what is no list, what has code and what is written in Markdown as it is', () => {
    for (const text of ['Send XYZ', 'Update to version 2. Then tell me.', 'Run `x: 1. a. 2. b` now', '**Deploy is out.**\n\n1. Check it\n2. Say so']) expect(whaleMessage(text)).toEqual({ text });
  });

  it('keeps a first sentence that says more than who sent it', () => {
    const text = 'Automatic wake-up from a whale: the deploy failed. Look at it.';
    expect(whaleMessage(text).text).toBe(text);
  });

  it('folds long Markdown to its first paragraph', () => {
    const text = `**The deploy is out.**\n1. ${'Check the page. '.repeat(20).trim()}`;
    expect(whaleMessage(text)).toMatchObject({ text, lead: '**The deploy is out.**' });
  });

  it('never cuts a long first paragraph inside bold', () => {
    const text = `**The deploy is out. ${'It took a while this time. '.repeat(20)}Look at it.**`;
    expect(whaleMessage(text)).toEqual({ text });
  });
});
