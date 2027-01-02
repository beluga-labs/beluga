import { useSyncExternalStore } from 'react';
import { served } from './link/served.web';

/**
 * Full Beluga from a browser (BLG-2004): the same computer's whole Beluga, at `/`, one tap from Companion at
 * `/companion/`. A phone's browser starts there; who would rather start here says so, and this browser keeps it
 * (packages/mac/public/web-start.js reads it). The phone app's own way is full.ts.
 */
const START = 'beluga.start';
/** This tab was sent to Full Beluga on purpose: it stays there, wherever the browser starts. */
const HERE = 'beluga.start.full';

const listeners = new Set<() => void>();
export const useFull = (): { readonly shown: boolean } => {
  useSyncExternalStore((l) => (listeners.add(l), () => void listeners.delete(l)), startsFull);
  return { shown: false };
};
export const useFullAllowed = (): 'on' | undefined => fullAllowed();
export const fullAllowed = (): 'on' | undefined => (served() ? 'on' : undefined);

export const startsFull = (): boolean => localStorage.getItem(START) !== 'companion';
export function setStartsFull(on: boolean): void {
  if (on) localStorage.removeItem(START);
  else localStorage.setItem(START, 'companion');
  for (const l of [...listeners]) l();
}

/** What it opens on (packages/mac/src/lib/use-phone-app.ts). */
const GO = 'beluga.go';

export function openFull(at?: { topic?: string; need?: string }): Promise<boolean> {
  sessionStorage.setItem(HERE, '1');
  if (at) sessionStorage.setItem(GO, JSON.stringify(at));
  location.assign('/');
  return Promise.resolve(true);
}
export const askToAllow = (): Promise<void> => Promise.resolve();
export const startFull = (): void => undefined;
