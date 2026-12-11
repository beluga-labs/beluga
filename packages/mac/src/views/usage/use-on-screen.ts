import { useEffect, useRef, useState } from 'react';

/** It has to stay on screen this long: while a page still loads, what's below passes by. */
const STAYS_MS = 400;

/** Whether an element is on the screen, in plain sight and not only near it. */
export function useOnScreen<T extends Element>(): [React.RefObject<T | null>, boolean] {
  const ref = useRef<T>(null);
  const [on, setOn] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let wait: ReturnType<typeof setTimeout> | undefined;
    const io = new IntersectionObserver((entries) => {
      clearTimeout(wait);
      if (entries.at(-1)?.isIntersecting) wait = setTimeout(() => setOn(true), STAYS_MS);
      else setOn(false);
    });
    io.observe(el);
    return () => {
      clearTimeout(wait);
      io.disconnect();
    };
  }, []);
  return [ref, on];
}
