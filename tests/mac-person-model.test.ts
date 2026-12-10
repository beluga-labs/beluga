import { describe, expect, it } from 'vitest';
import type { ProjectTeam } from '../src/core/team/model.js';
import type { FriendView, GroupView } from '../src/net/mesh/views.js';
import { knownPerson, knownTag, requestWith } from '../packages/mac/src/network/person-model.js';
import { foundLine, offerWords } from '../packages/mac/src/network/net-model.js';

/** A clicked name's card: how you know them and what's left to do (packages/mac/src/network/person-model.ts, BLG-1041). */

const id = (c: string): string => c.repeat(32);
const person = (c: string, name: string) => ({ peerId: id(c), name, online: true, presence: { state: 'online' as const } });
const friend = (c: string, name: string): FriendView => ({ ...person(c, name), addedAt: 1, unread: 0 });
const group = (members: Array<{ c: string; name: string; self?: boolean }>): GroupView => ({ id: 'g'.repeat(32), name: 'ann’s channel', members: members.map((m) => ({ ...person(m.c, m.name), admin: false, self: Boolean(m.self) })), admin: false, active: true, unread: 0, requests: [], createdAt: 1 });
const team = (mates: Array<[string, string]>): ProjectTeam => ({ projectId: 'p1', repo: 'acme/api', mates: mates.map(([c, name]) => ({ peerId: id(c), name, since: 1 })) });

describe('who someone is to you', () => {
  const state = { friends: [friend('a', 'ann')], groups: [group([{ c: 'm', name: 'me', self: true }, { c: 'a', name: 'ann' }, { c: 'b', name: 'bob' }])], teams: { p1: team([['b', 'bob'], ['c', 'cat']]) } };

  it('a friend first, then someone in your channel, then a teammate; you and strangers are nobody', () => {
    expect(knownPerson(state, id('a'), id('m'))).toMatchObject({ kind: 'friend' });
    expect(knownPerson(state, id('b'), id('m'))).toMatchObject({ kind: 'channel', person: { name: 'bob' } });
    expect(knownPerson(state, id('c'), id('m'))).toEqual({ kind: 'team', peerId: id('c'), name: 'cat', projectId: 'p1', repo: 'acme/api' });
    expect(knownPerson(state, id('m'), id('m'))).toBeUndefined();
    expect(knownPerson(state, id('z'), id('m'))).toBeUndefined();
    expect(knownTag(knownPerson(state, id('a'), id('m'))!)).toBe('Friend');
    expect(knownTag(knownPerson(state, id('b'), id('m'))!)).toBe('In your channel');
    expect(knownTag(knownPerson(state, id('c'), id('m'))!)).toBe('On the acme/api team');
  });

  it('a request with them: theirs to you wins, an expired one is none', () => {
    const now = 1_000;
    const offer = (dir: 'in' | 'out', expiresAt = now + 1) => ({ peerId: id('b'), name: 'bob', dir, at: 1, expiresAt });
    expect(requestWith(undefined, id('b'), now)).toBeUndefined();
    expect(requestWith([offer('out')], id('b'), now)).toBe('asked');
    expect(requestWith([offer('out'), offer('in')], id('b'), now)).toBe('theyAsked');
    expect(requestWith([offer('out', now)], id('b'), now)).toBeUndefined();
  });
});

describe('friend request words', () => {
  it('say how they know you', () => {
    expect(offerWords({ name: 'bob', via: 'acme/api' }, false).label).toBe('bob from the acme/api team wants to add you as a friend');
    expect(offerWords({ name: 'bob', through: 'a friend of ann' }, false)).toEqual({ label: 'bob, a friend of ann, wants to add you as a friend', detail: 'bob is a friend of ann and asks to be friends on the Beluga network' });
    expect(offerWords({ name: 'bob' }, true).detail).toBe('bob is in your room and asks to be friends on the Beluga network');
    expect(offerWords({ name: 'bob' }, false).detail).toBe('bob asks to be friends on the Beluga network');
  });

  it('name the friends someone found is known through', () => {
    expect(foundLine([{ name: 'ann' }])).toBe('Friend of ann');
    expect(foundLine([{ name: 'ann' }, { name: 'bob' }])).toBe('Friend of ann and bob');
    expect(foundLine([{ name: 'ann' }, { name: 'bob' }, { name: 'cat' }])).toBe('Friend of ann, bob and 1 other');
    expect(foundLine([{ name: 'ann' }, { name: 'bob' }, { name: 'cat' }, { name: 'dan' }])).toBe('Friend of ann, bob and 2 others');
  });
});
