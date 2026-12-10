import type { AppState } from '@beluga/core/store.js';
import { type ChosenSubscription, type Subscription, type SubscriptionState, chosenSubscription, stateKey, subscriptionsFor } from '@beluga/shared/subscriptions.js';

/** One of your subscriptions as the screens show it: its name, and what's known of it now. */
export interface SubscriptionView extends Subscription {
  readonly state: SubscriptionState;
}

type Seen = Pick<AppState, 'prefs' | 'subscriptionState'>;

export const subscriptionViews = (st: Seen, runtime: string): SubscriptionView[] => subscriptionsFor(st.prefs.subscriptions, runtime).map((s) => ({ ...s, state: st.subscriptionState[stateKey(runtime, s.id)] ?? {} }));

/** The one a conversation runs on (core/subscriptions.ts chosen). */
export function subscriptionIn(st: Pick<AppState, 'prefs' | 'projects'>, channel: string, runtime: string): ChosenSubscription {
  const ws = channel.startsWith('ws:') ? st.projects.flatMap((p) => p.workspaces).find((w) => w.id === channel.slice(3)) : undefined;
  return chosenSubscription(st.prefs.subscriptions, runtime, channel.startsWith('ws:') ? ws?.subscription : st.prefs.subscriptionPicks[channel]);
}

/** Can't take a run now, as far as known: signed out, or at its limit. */
export const cantRun = (s: SubscriptionView, now: number): boolean => s.state.signedIn === false || (s.state.limitedUntil ?? 0) > now;
