import type { FactoryView, RunsWith } from '@beluga/shared/factory.js';
import { chosenChoice, runsWithChoices } from './runs-with-model.js';

/**
 * Your Runs With pick per factory (BLG-1529, BLG-1572), kept on this Mac: the chip, New Plan and New
 * Sentinel show it, and every start on that factory sends it with the work, so it's saved there.
 * The last pick is your default there for the next work.
 */

const KEY = (factory: string): string => `beluga.factory.runsWith.${factory}`;
const listeners = new Set<() => void>();

export const subscribePick = (l: () => void): (() => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

export function readPick(factory: string): string | null {
  try {
    return localStorage.getItem(KEY(factory));
  } catch {
    return null;
  }
}

export function keepPick(factory: string, key: string): void {
  try {
    localStorage.setItem(KEY(factory), key);
  } catch {
    // A full or closed storage keeps the pick for this run only.
  }
  for (const l of [...listeners]) l();
}

/** What work started on `factory` now runs with: undefined when nothing can run there yet. */
export function runsWithFor(factory: Pick<FactoryView, 'id' | 'name' | 'you' | 'runners'>): RunsWith | undefined {
  return chosenChoice(runsWithChoices(factory), readPick(factory.id))?.runsWith;
}
