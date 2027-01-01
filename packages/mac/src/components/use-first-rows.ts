import { type UIEvent, useState } from 'react';

/** Drawn at first, and more each time you come near the end. */
const FIRST = 30;
const MORE = 60;
const NEAR_PX = 600;

interface FirstRows<T> {
  readonly rows: readonly T[];
  readonly onScroll: (e: UIEvent<HTMLElement>) => void;
  /** This many have to be there (you go to a row further on). */
  readonly reach: (count: number) => void;
}

/** A long list, drawn only as far as you've gone in it: a search through hundreds of rows answers in the same frame. `of`: what it's a list of (the search); another one starts over. */
export function useFirstRows<T>(all: readonly T[], of: string): FirstRows<T> {
  const [drawn, setDrawn] = useState({ of, count: FIRST });
  const count = drawn.of === of ? drawn.count : FIRST;
  const reach = (to: number): void => {
    if (to > count) setDrawn({ of, count: to + MORE });
  };
  return {
    rows: all.length > count ? all.slice(0, count) : all,
    onScroll: ({ currentTarget: el }) => {
      if (count < all.length && el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_PX) reach(count + 1);
    },
    reach,
  };
}
