import { type ReactNode, useEffect, useState } from 'react';
import { type Cue, GuideContext } from '../onboarding/guide.js';
import type { Step } from '../onboarding/onboarding-model.js';
import { Voyage } from '../onboarding/Voyage.js';
import v from '../onboarding/voyage.module.css';
import type { Aboard } from './voyages.js';

/** A README scene over the onboarding's sea, with the beluga beside it (./voyages, or the step's own cues). */

/** What the beluga says is left out of a small window; here it always has its room. */
const SAYS = `.${v.says} { display: block !important; }`;

function useCues(aboard: Aboard | undefined, tell: (cue: Cue) => void): void {
  useEffect(() => {
    if (!aboard) return;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const play = (): void => {
      for (const [at, cue] of aboard.cues) timers.push(setTimeout(() => tell(cue), at));
      timers.push(setTimeout(play, aboard.period));
    };
    play();
    return () => timers.forEach(clearTimeout);
  }, [aboard]);
}

export function Sea({ step, aboard, falling = false, children }: { readonly step: Step; readonly aboard?: Aboard | undefined; readonly falling?: boolean; readonly children: ReactNode }) {
  const [cue, setCue] = useState<Cue>({});
  useCues(aboard, setCue);
  return (
    <GuideContext.Provider value={setCue}>
      <style>{SAYS}</style>
      <Voyage step={step} cue={cue} falling={falling} still={false} />
      {children}
    </GuideContext.Provider>
  );
}
