import { z } from 'zod';

/**
 * Where your whales run, in order (docs/machines.md, Your whales follow you): your computers and the
 * factories you are in, by id. The first one that is on runs them. An empty list is what Beluga picks
 * by itself: one of your computers that is on, then the factory that covers (`coverFactory`).
 * Pure and browser-safe.
 */

/** A computer's device id, or a factory's. */
export const PlaceId = z.string().regex(/^(?:[0-9a-f]{16}|[0-9a-f]{64})$/);
export const PLACES_MAX = 40;
export const isFactoryPlace = (id: string): boolean => id.length === 64;

/** A whale's own places: `only` the first of them, or an order of its own. */
export interface OwnPlaces {
  readonly ids: readonly string[];
  readonly only?: true;
}

/** The order for one whale: its own, else your list. */
export const orderFor = (own: OwnPlaces | undefined, list: readonly string[]): readonly string[] => own?.ids ?? list;

/** How early a place comes; one that isn't named comes after all that are. */
export const rankIn = (order: readonly string[], id: string | undefined): number => {
  const at = id === undefined ? -1 : order.indexOf(id);
  return at < 0 ? order.length : at;
};

/** It may run on this place at all: false only when it runs on another one alone. */
export const mayRunOn = (own: OwnPlaces | undefined, id: string): boolean => !own?.only || own.ids[0] === id;

/** The factory comes before this computer, so it runs the whale also while the computer is on. */
export const factoryFirst = (own: OwnPlaces | undefined, list: readonly string[], factory: string, here: string): boolean =>
  own?.only ? own.ids[0] === factory : rankIn(orderFor(own, list), factory) < rankIn(orderFor(own, list), here);

/**
 * The list as it stands, from what is set and what there is. An older Beluga of yours changes only
 * `coverFactory`: turned off there, the factories go from the list; another one picked there, it takes the first one's place.
 */
export function placesNow(prefs: { readonly whalePlaces?: readonly string[]; readonly coverFactory?: string }, here: string, computers: readonly string[]): readonly string[] {
  const cover = prefs.coverFactory ?? '';
  const known = new Set([here, ...computers]);
  const list = (prefs.whalePlaces ?? []).filter((id) => isFactoryPlace(id) || known.has(id));
  const rest = [here, ...computers].filter((id) => !list.includes(id));
  if (!list.length) return [...rest, ...(cover ? [cover] : [])];
  if (!cover) return [...list.filter((id) => !isFactoryPlace(id)), ...rest];
  const first = list.find(isFactoryPlace);
  // A computer that isn't in the list yet goes before a factory at its end.
  const placed = first === cover ? list : first === undefined ? [...list, cover] : list.filter((id) => id !== cover).map((id) => (id === first ? cover : id));
  const end = placed.length - [...placed].reverse().findIndex((id) => !isFactoryPlace(id));
  const at = placed.some((id) => !isFactoryPlace(id)) ? end : placed.length;
  return [...placed.slice(0, at), ...rest, ...placed.slice(at)];
}
