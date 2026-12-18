import { describe, expect, it } from 'vitest';
import { DEMO_FACTORY_PEOPLE, demoFactory } from '../src/machines/demo.js';
import { defaultChoice, runsWithChoices } from '../packages/mac/src/factory/item/runs-with-model.js';
import { accessShown, itemsFor, mayManage, presetOf, queueGroups, runsWithWords } from '../packages/mac/src/factory/page/page-model.js';

const { you, bran } = DEMO_FACTORY_PEOPLE;

describe('the factory page (BLG-1528)', () => {
  const view = demoFactory(1_000_000_000);

  it('lists a tab’s items for Everyone, Mine or one person, running first', () => {
    expect(itemsFor(view, 'chats', 'everyone', you).map((i) => i.title)).toEqual(['add-auth', 'webhook-retries', 'How do deploys work?', 'new-hero', 'pricing-experiment']);
    expect(itemsFor(view, 'chats', 'mine', you).map((i) => i.title)).toEqual(['How do deploys work?']);
    expect(itemsFor(view, 'chats', { person: bran }, you)).toHaveLength(2);
    expect(itemsFor(view, 'sentinels', 'everyone', you)).toHaveLength(1);
  });

  it('shows Private only on your own items', () => {
    expect(accessShown('private', false)).toBeUndefined();
    expect(accessShown('private', true)).toBe('Private');
    expect(accessShown('claimed', false)).toBe('Claimed');
  });

  it('groups the queue, and lets its owner or an admin manage an item', () => {
    const g = queueGroups([...view.queue, { ...view.queue[0]!, id: 'old', state: 'done', at: 0 }], view.queue[0]!.at + 60_000);
    expect([g.running.length, g.waiting.map((q) => q.position), g.finished.length]).toEqual([1, [1, 2, 3], 0]);
    const member = { ...view, you: { ...view.you, role: 'member' as const } };
    expect(mayManage(member, view.queue[1]!, you)).toBe(false);
    expect(mayManage(member, view.queue[2]!, you)).toBe(true);
    expect(mayManage(view, view.queue[1]!, you)).toBe(true);
  });

  it('says what work runs with, and which limits preset is on', () => {
    expect(runsWithWords(view.queue[0]!.runsWith, view.runners, 'Bran’s', 'build-box')).toBe('build-box’s Claude Max');
    expect(runsWithWords(view.queue[3]!.runsWith, view.runners, 'Mia’s', 'build-box')).toBe('Mia’s own Codex');
    expect(presetOf(view.limits)).toBe('balanced');
    expect(presetOf({ running: 5, perMember: 2 })).toBeUndefined();
  });

  it('offers Runs With: your sign-ins (greyed when not signed in there), its own, its local models (BLG-1529)', () => {
    const choices = runsWithChoices(view);
    expect(choices.map((c) => [c.label, c.why ?? ''])).toEqual([
      ['My Claude', ''],
      ['My Codex', 'Not signed in there'],
      ['My OpenCode', 'Not signed in there'],
      ['build-box’s Claude Max', ''],
      ['Qwen3 Coder on build-box', ''],
    ]);
    expect(defaultChoice(choices)?.label).toBe('My Claude');
    expect(defaultChoice(runsWithChoices({ ...view, you: { ...view.you, signIns: [] } }))?.label).toBe('build-box’s Claude Max');
  });
});
