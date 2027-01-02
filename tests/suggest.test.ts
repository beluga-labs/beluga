import { describe, expect, it } from 'vitest';
import { chatMentionsIn } from '../src/shared/chat-ref.js';
import { placesTagged } from '../src/shared/place-mentions.js';
import type { PeerInfo } from '../src/protocol.js';
import type { ClaudeSkill } from '../src/shared/skills.js';
import { suggest, suggestAt } from '../src/ui/suggest.js';

const peers: PeerInfo[] = [
  { peerId: 'me', name: 'kay', agent: true, shares: [{ name: 'app', writable: true }] },
  { peerId: 'b', name: 'bob', agent: true, shares: [{ name: 'api', writable: false }] },
  { peerId: 'c', name: 'cat', agent: false, shares: [] },
];
const dirCache = {
  'b:api/': [
    { name: 'src', dir: true, size: 0 },
    { name: 'README.md', dir: false, size: 10 },
    { name: 'NOTES.md', dir: false, size: 5 },
  ],
  'b:api/src': [{ name: 'app.ts', dir: false, size: 1 }],
};
const ctx = { peers, selfId: 'me', dirCache };

describe('chats whose names have spaces after "@" (BLG-1845)', () => {
  const chat = (title: string, id: string) => ({ title, ref: `peer-one-two/ws:${id}`, hint: 'a chat' });
  const chats = [chat('Fix the login', 'a'), chat('Fix the logo (mobile)', 'b'), chat('Mia onboarding notes', 'c'), chat('checkout-events', 'd')];
  const withChats = { ...ctx, chats, friends: [{ name: 'Mia', online: true }], tasks: [{ key: 'BLG-24', title: 'x', status: 'todo' }] };

  it('picking one fills in the whole name, and it means that chat', () => {
    const pick = suggest('see @fix the logi', withChats)[0]!;
    expect(pick.value).toBe('see @Fix the login (chat: peer-one-two/ws:a) ');
    expect(chatMentionsIn(pick.value).map((c) => c.ref)).toEqual([chats[0]!.ref]);
    expect(suggest(pick.value, withChats)).toEqual([]);
    const mid = suggestAt('see @fix the logi now', 'see @fix the logi'.length, (head) => suggest(head, withChats))[0]!;
    expect(mid.value).toBe('see @Fix the login (chat: peer-one-two/ws:a) now');
  });
});

describe('places after "@" (the factories you’re in and your computers)', () => {
  const place = (id: string, kind: 'factory' | 'computer', name: string, online = true) => ({ id, kind, name, platform: 'linux' as const, online, ...(kind === 'factory' ? { factoryId: `${id}-key` } : {}) });
  const all = [place('m1', 'computer', 'Mac mini'), place('f1', 'factory', 'lucebox'), place('f2', 'factory', 'api', false)];

  it('the words mean the same places when the message is sent', () => {
    const named = (text: string) => placesTagged(text, all, ['api']).map((t) => t.place.id);
    expect(named('@lucebox run the tests, then @macmini.')).toEqual(['m1', 'f1']);
    expect(named('fix @api with @factory:api')).toEqual(['f2']);
    expect(named('fix @api, a@lucebox, @lucebox/src, `@lucebox`')).toEqual([]);
  });
});

describe('a skill typed with words already in the box (BLG-1992)', () => {
  const skills: ClaudeSkill[] = [{ name: 'refine', description: 'Refine it', kind: 'skill', source: 'user' }];
  const at = (text: string) => {
    const caret = text.indexOf('|');
    const whole = text.replace('|', '');
    return suggestAt(whole, caret < whole.length ? caret : undefined, (head) => suggest(head, { peers: [], selfId: 'me', skills })).filter((s) => s.kind === 'skill');
  };
  const picked = (text: string): string | undefined => {
    const s = at(text)[0];
    return s && `${s.value.slice(0, s.caret ?? s.value.length)}|${s.value.slice(s.caret ?? s.value.length)}`;
  };

  it.each([
    ['/|fix the button', '/refine |fix the button'],
    ['/re| fix the button', '/refine |fix the button'],
    ['/re|fine the button', '/refine |the button'],
    ['fix /re| the button', '/refine fix |the button'],
    ['fix the button /re|', '/refine fix the button |'],
    ['/Users/me/a.ts is wrong /re|', '/refine /Users/me/a.ts is wrong |'],
  ])('%s: the skill leads, every other word stays', (typed, want) => expect(picked(typed)).toBe(want));

  it.each(['see /Users/re|', 'see https://a.dev/re|', 'and/re|', '3/re|', 'open /re|/index.ts', 'either / re|', '/refine the diff /re|'])('%s: no list', (typed) => expect(at(typed)).toEqual([]));

  it('a lone "/" among words waits for an arrow, so Return still sends', () => {
    expect(at('what is in /|')[0]?.idle).toBe(true);
    expect(at('what is in /re|')[0]?.idle).toBeUndefined();
  });
});
