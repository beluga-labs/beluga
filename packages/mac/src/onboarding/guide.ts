import { createContext, useContext, useEffect } from 'react';

/** What a step tells the voyage behind it (Voyage.tsx). */
export interface Cue {
  /** What the guide says, short. */
  readonly says?: string;
  /** How many tasks run: as many whales are in the water. */
  readonly tasks?: number;
  /** Another number: it leaps for joy. */
  readonly cheer?: number | string;
}

export const GuideContext = createContext<(cue: Cue) => void>(() => undefined);

/** Give the guide its cue, as long as this step shows it. */
export function useGuide({ says, tasks, cheer }: Cue): void {
  const tell = useContext(GuideContext);
  useEffect(() => tell({ ...(says ? { says } : {}), ...(tasks ? { tasks } : {}), ...(cheer !== undefined ? { cheer } : {}) }), [tell, says, tasks, cheer]);
}
