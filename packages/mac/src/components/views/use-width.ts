import { type RefObject, useLayoutEffect, useRef, useState } from 'react';

/** An element's own width, kept as it changes (a card in a chat, then in the full window). */
export function useWidth<E extends HTMLElement>(first: number): [RefObject<E | null>, number] {
  const ref = useRef<E>(null);
  const [width, setWidth] = useState(first);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = (): void => setWidth((was) => el.clientWidth || was);
    read();
    const watch = new ResizeObserver(read);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  return [ref, width];
}
