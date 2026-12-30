import { describe, expect, it } from 'vitest';
import { MAIN_SUBSCRIPTION, type SubscriptionSettings, addSubscription, chosenSubscription, removeSubscription, renameSubscription, setDefaultSubscription, stateKey, subscriptionsFor } from '../src/shared/subscriptions.js';
import { Settings } from '../src/shared/settings-schema.js';

const two = addSubscription(addSubscription({}, 'claude', 'sub-aaaaaaaa', 'Work'), 'claude', 'sub-bbbbbbbb', 'Client');

describe('subscriptions of one provider', () => {
  it('a chat uses its own pick, else the default, and says which; a pick that is gone is the default', () => {
    const s = setDefaultSubscription(two, 'claude', 'sub-aaaaaaaa');
    expect(chosenSubscription(s, 'claude')).toEqual({ id: 'sub-aaaaaaaa', from: 'default' });
    expect(chosenSubscription(s, 'claude', { picked: stateKey('claude', 'sub-bbbbbbbb') })).toEqual({ id: 'sub-bbbbbbbb', from: 'chat' });
    expect(chosenSubscription(s, 'claude', { picked: stateKey('claude', MAIN_SUBSCRIPTION) })).toEqual({ id: MAIN_SUBSCRIPTION, from: 'chat' });
    expect(chosenSubscription(removeSubscription(s, 'claude', 'sub-bbbbbbbb'), 'claude', { picked: stateKey('claude', 'sub-bbbbbbbb') })).toEqual({ id: 'sub-aaaaaaaa', from: 'default' });
  });

  it('is named after its account, unless you named it; with neither it still has a name', () => {
    const [work, main] = ['sub-aaaaaaaa', MAIN_SUBSCRIPTION];
    const known = { 'claude:main': { email: 'maya@example.com' }, [`claude:${work}`]: { email: 'maya@work.example' } };
    const names = (s: SubscriptionSettings, states = {}): string[] => subscriptionsFor(s, 'claude', states).map((x) => x.name);
    const unnamed = addSubscription({}, 'claude', work);
    expect(names(unnamed, known)).toEqual(['maya@example.com', 'maya@work.example']);
    expect(names(unnamed)).toEqual(['Main', 'Subscription 2']);
    const named = renameSubscription(renameSubscription(unnamed, 'claude', main, 'Home'), 'claude', work, 'Client');
    expect(names(named, known)).toEqual(['Home', 'Client']);
    expect(names(renameSubscription(renameSubscription(named, 'claude', main), 'claude', work), known)).toEqual(['maya@example.com', 'maya@work.example']);
    expect(Settings.parse({ subscriptions: unnamed }).subscriptions).toEqual(unnamed);
  });

  it('survives the settings file, and one written badly costs only itself', () => {
    const saved: SubscriptionSettings = setDefaultSubscription(two, 'claude', 'sub-aaaaaaaa');
    expect(Settings.parse(JSON.parse(JSON.stringify({ subscriptions: saved }))).subscriptions).toEqual(saved);
    // An id is a folder's name: nothing that could lead out of it.
    expect(Settings.parse({ subscriptions: { claude: { extra: [{ id: '../../x', name: 'no' }] } } }).subscriptions).toEqual({ claude: { extra: [] } });
    // The others stay, of this provider and of the next.
    const one = { id: 'sub-aaaaaaaa', name: 'Work' };
    expect(Settings.parse({ subscriptions: { claude: { mainName: 7, default: 'x', extra: [one, { id: 'sub-bbbbbbbb', name: '' }, 3] }, codex: { extra: [one] } } }).subscriptions).toEqual({ claude: { extra: [one] }, codex: { extra: [one] } });
    expect(Settings.parse({ subscriptions: { claude: 'no', codex: { extra: [one] }, other: {} } }).subscriptions).toEqual({ codex: { extra: [one] } });
    expect(Settings.parse({ subscriptionPicks: { 'mac:1': 'claude:sub-aaaaaaaa', 'mac:2': 4, 'mac:3': '../x' } }).subscriptionPicks).toEqual({ 'mac:1': 'claude:sub-aaaaaaaa' });
    expect(Settings.parse({}).subscriptions).toEqual({});
  });
});
