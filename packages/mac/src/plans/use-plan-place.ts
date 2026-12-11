import { PLAN_PLACE_KEY, type PlanPlace, type PlanPlaces, placeOf, readPlaces, withPlace } from './plan-place.js';

function load(): PlanPlaces {
  try {
    return readPlaces(JSON.parse(localStorage.getItem(PLAN_PLACE_KEY) ?? '[]'));
  } catch {
    return [];
  }
}

let places: PlanPlaces = load();

function save(next: PlanPlaces): void {
  places = next;
  try {
    localStorage.setItem(PLAN_PLACE_KEY, JSON.stringify(next));
  } catch {
    // Kept for this session.
  }
}

/** How you last chose to see a plan: its page, or its whole conversation. */
export const planPlace = (planId: string): PlanPlace => placeOf(places, planId);

/** You chose how to see a plan (Open the Whole Plan, Open the Whole Conversation): its row opens it that way again. */
export function rememberPlanPlace(planId: string, place: PlanPlace): void {
  if (placeOf(places, planId) !== place) save(withPlace(places, planId, place));
}
