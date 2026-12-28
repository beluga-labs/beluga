import type { PlaceCare } from '../../core/sentinel/place-care.js';
import type { FactoryChromeHere } from './service.js';

/** This factory's Chromes and what looks after its whales, for the parts that start before or beside them. */
const chromes = new WeakMap<object, FactoryChromeHere>();
const cares = new WeakMap<object, PlaceCare>();
export const attachChromeHere = (session: object, c: FactoryChromeHere): void => void chromes.set(session, c);
export const chromeHereOf = (session: object): FactoryChromeHere | undefined => chromes.get(session);
export const attachCare = (session: object, c: PlaceCare): void => void cares.set(session, c);
export const careOf = (session: object): PlaceCare | undefined => cares.get(session);
