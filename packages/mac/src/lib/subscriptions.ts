import { useEffect } from 'react';
import type { AppState } from '@beluga/core/store.js';
import { type Subscription, type SubscriptionState, stateKey, subscriptionsFor } from '@beluga/shared/subscriptions.js';
import { useApi } from './beluga.js';

/** One of your subscriptions as the screens show it: its name, and what's known of it now. */
export interface SubscriptionView extends Subscription {
  readonly state: SubscriptionState;
}

type Seen = Pick<AppState, 'prefs' | 'subscriptionState'>;

export const subscriptionViews = (st: Seen, runtime: string): SubscriptionView[] => subscriptionsFor(st.prefs.subscriptions, runtime, st.subscriptionState).map((s) => ({ ...s, state: st.subscriptionState[stateKey(runtime, s.id)] ?? {} }));

/** Can't take a run now, as far as known: signed out, or at its limit. */
export const cantRun = (s: SubscriptionView, now: number): boolean => s.state.signedIn === false || (s.state.limitedUntil ?? 0) > now;

/**
 * Asks the providers again which account each one is on, as a screen that names them opens and when you
 * come back to the window: you may have signed in or out elsewhere (`claude auth login` in a terminal).
 */
export function useSubscriptionCheck(): void {
  const api = useApi();
  useEffect(() => {
    const check = (): void => void api.subscriptions.check().catch(() => undefined);
    check();
    window.addEventListener('focus', check);
    return () => window.removeEventListener('focus', check);
  }, [api]);
}
