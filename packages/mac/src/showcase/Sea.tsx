import { type ReactNode, useState } from 'react';
import { type Cue, GuideContext } from '../onboarding/guide.js';
import type { Step } from '../onboarding/onboarding-model.js';
import { Voyage } from '../onboarding/Voyage.js';
import v from '../onboarding/voyage.module.css';

/** The onboarding's sea, for the README's header and Make it yours. What the beluga says is left out of a small window; here it always has its room. */
export function Sea({ step, children }: { readonly step: Step; readonly children: ReactNode }) {
  const [cue, setCue] = useState<Cue>({});
  return (
    <GuideContext.Provider value={setCue}>
      <style>{`.${v.says} { display: block !important; }`}</style>
      <Voyage step={step} cue={cue} falling={false} still={false} />
      {children}
    </GuideContext.Provider>
  );
}
