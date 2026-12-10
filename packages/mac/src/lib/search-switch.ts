import { useCallback, useEffect, useState } from 'react';
import type { SearchSwitchView } from '@beluga/shared/capability-switch.js';
import { useApi, useApp } from './beluga.js';
import { useClock } from './window-active.js';

/** Servers connect and counts grow while it's open. */
const REFRESH_MS = 10_000;

export interface GotSwitch {
  readonly view: SearchSwitchView | undefined;
  readonly load: () => Promise<void>;
}

/** Whether your agents search for their tools, kept up to date while it's open: an answer on another screen shows at once. */
export function useSearchSwitch(): GotSwitch {
  const api = useApi();
  const state = useApp((st) => st.searchSwitch);
  const beat = useClock(true, REFRESH_MS);
  const [view, setView] = useState<SearchSwitchView>();
  const load = useCallback(() => api.capabilities.searchSwitch().then((v) => setView(v as SearchSwitchView), () => undefined), [api]);
  useEffect(() => {
    void load();
  }, [load, state, beat]);
  return { view, load };
}
