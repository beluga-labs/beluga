/**
 * How you last chose to see each plan: its page (Open the Whole Plan: the plan, its chat beside
 * it) or its whole conversation (Open the Whole Conversation: the chat, the plan in its Plan tab).
 * Its sidebar row opens it that way again. Only those two buttons choose: going Back, or reaching
 * the chat another way, doesn't. Plain data here; where it's kept is in use-plan-place.ts.
 */

export type PlanPlace = 'plan' | 'chat';

/** The plans left in their whole conversation (the page is the default, so only these are kept). */
export type PlanPlaces = readonly string[];

export const PLAN_PLACE_KEY = 'beluga.plan.place.v1';
/** How many are remembered (the oldest are forgotten). */
const REMEMBERED = 200;

export const placeOf = (places: PlanPlaces, planId: string): PlanPlace => (places.includes(planId) ? 'chat' : 'plan');

export function withPlace(places: PlanPlaces, planId: string, place: PlanPlace): PlanPlaces {
  const rest = places.filter((x) => x !== planId);
  return place === 'chat' ? [...rest, planId].slice(-REMEMBERED) : rest;
}

/** Saved places made whole (anything that isn't a plan id is forgotten). */
export function readPlaces(raw: unknown): PlanPlaces {
  return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string').slice(-REMEMBERED) : [];
}
