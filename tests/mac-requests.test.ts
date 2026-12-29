import { describe, expect, it } from 'vitest';
import type { Approval } from '../src/core/store.js';
import type { TaskView } from '../src/core/gateway/model.js';
import { popupRequests } from '../packages/mac/src/gateway/popup-model.js';
import { notificationActions, outsideStep } from '../packages/mac/src/gateway/request-actions.js';

/** A friend's request outside the window (the notification, the menu bar): what each button may do. */

const request: Approval = { id: 'ap1', kind: 'request', title: "mia's Claude wants to: review", detail: '', peer: 'mia-peer-0001', task: 't_abcdefghijk' };
const roomCommand: Approval = { id: 'ap2', kind: 'request', title: 'bob wants to run a command', detail: '', peer: 'bob-peer-0001' };
const tool: Approval = { id: 'ap3', kind: 'tool', title: 'Your Claude wants to use Bash', detail: '' };

describe('buttons outside the window', () => {
  it('only a friend’s request gets Allow / Decline on its notification; anything else only Review', () => {
    expect(notificationActions({ approval: 'ap1', task: 't_abcdefghijk' })).toEqual({ actionTypeId: 'beluga-request' });
    expect(notificationActions({ approval: 'ap3' })).toEqual({ actionTypeId: 'beluga-review' });
    expect(notificationActions({})).toEqual({});
  });

  it('your own Claude’s tools are never approved from outside: they open for review', () => {
    expect(outsideStep('approve', tool, undefined)).toEqual({ kind: 'review' });
    expect(outsideStep('decline', tool, undefined)).toEqual({ kind: 'review' });
  });

  it('Allow and Decline answer the request itself; one already answered is gone', () => {
    expect(outsideStep('approve', request, undefined)).toEqual({ kind: 'decide', task: 't_abcdefghijk', decision: { answer: 'yes' } });
    expect(outsideStep('decline', roomCommand, undefined)).toEqual({ kind: 'answer', id: 'ap2', answer: 'no' });
    expect(outsideStep('approve', undefined, undefined)).toEqual({ kind: 'gone' });
  });
});

describe('the request pop-up', () => {
  const received = (over: Partial<TaskView> = {}): TaskView => ({
    id: 't_abcdefghijk',
    direction: 'received',
    peerId: 'mia-peer-0001',
    peerName: 'mia',
    kind: 'ask',
    ask: 'Please take a screenshot of your whole desktop and send it back to me. I want to see the new dock.',
    summary: 'take a screenshot of your desktop',
    needs: ['screen'],
    by: 'agent',
    state: 'awaiting_approval',
    steps: [],
    createdAt: 1,
    updatedAt: 1,
    ...over,
  });

  it('never shows a raw command or path as what they want: that is behind See more, word for word', () => {
    const command = 'gh api -X PUT repos/mia/site/collaborators/kay -f permission=admin';
    const brief = { what: 'become an admin of your site', effects: ['mia can change your site.'], changes: true, steps: [], by: 'own' as const };
    expect(popupRequests([request], [received({ kind: 'run', command, ask: 'make kay an admin', brief })], false)[0]).toMatchObject({ gist: 'become an admin of your site', brief, full: `$ ${command}\n\nWhy: make kay an admin` });
    // From an older computer of yours, with no brief.
    expect(popupRequests([request], [received({ kind: 'run', command, ask: command })], false)[0]?.gist).toBe('run a command on your computer');
    expect(popupRequests([request], [received({ kind: 'file', path: '/Users/mia/Desktop/notes.txt', ask: '' })], false)[0]?.gist).toBe('get a copy of notes.txt');
  });
});
