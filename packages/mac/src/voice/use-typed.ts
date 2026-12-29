import { useLayoutEffect, useRef, useState } from 'react';
import { type Glyph, regraph, stillFrom, typed } from '@beluga/shared/voice-glyphs.js';

let ids = 0;
const nextId = (): number => ++ids;

/** No frame for this long: nobody saw this (the window was hidden or behind others), so what was said meanwhile isn't played back. */
const UNSEEN_MS = 300;

/** The text's letters that show now: they come one by one, at your voice's pace (voice-glyphs.ts). `atOnce`: all of them, as they are. `quick`: you're done speaking, the rest runs in. What's there when it first shows, or was said while nobody could see it, is there at once. */
export function useTyped(text: string, atOnce = false, quick = false): readonly Glyph[] {
  const [first] = useState<readonly Glyph[]>(() => (atOnce ? [] : stillFrom(regraph([], text, nextId), 0)));
  const all = useRef(first);
  const count = useRef(first.length);
  const [shown, setShown] = useState(first);
  /** Since when a frame is waited for, over changes of the text too. */
  const waits = useRef<number | undefined>(undefined);
  // Before it's painted: what's cut from the text's start must never show twice for a frame.
  useLayoutEffect(() => {
    // What shows stays, wherever new letters came between.
    const last = all.current[Math.floor(count.current) - 1];
    all.current = regraph(all.current, text, nextId);
    const at = last ? all.current.findIndex((g) => g.id === last.id) : -1;
    const hidden = (now: number): boolean => waits.current !== undefined && now - waits.current > UNSEEN_MS;
    if (hidden(performance.now())) all.current = stillFrom(all.current, 0);
    count.current = atOnce || hidden(performance.now()) ? all.current.length : Math.max(at + 1, Math.min(count.current, all.current.length));
    setShown(all.current.slice(0, Math.floor(count.current)));
    let raf = 0;
    let before = performance.now();
    const next = (): void => {
      waits.current ??= performance.now();
      raf = requestAnimationFrame(step);
    };
    const step = (now: number): void => {
      const was = Math.floor(count.current);
      const unseen = hidden(now);
      waits.current = undefined;
      if (unseen) {
        all.current = stillFrom(all.current, was);
        count.current = all.current.length;
      } else count.current = typed(count.current, all.current.length, Math.min(80, now - before), quick);
      before = now;
      if (Math.floor(count.current) !== was) setShown(all.current.slice(0, Math.floor(count.current)));
      if (count.current < all.current.length) next();
    };
    // Still waiting for a frame: it says when you can see this again.
    if (count.current < all.current.length || waits.current !== undefined) next();
    return () => cancelAnimationFrame(raf);
  }, [text, atOnce, quick]);
  return shown;
}
