import { motion } from 'motion/react';
import { useEffect, useRef, useState } from 'react';

/** A pointer that uses the real controls, the way you would: it moves to each one, then clicks it or types into it. */

/** Where the pointer goes, and what it does there, in ms from the start. */
export type Act = { readonly at: number; readonly find: (root: HTMLElement) => HTMLElement | null | undefined; readonly then: 'click' | { readonly type: string } };

export const byText = (root: HTMLElement, selector: string, text: string): HTMLElement | undefined => [...root.querySelectorAll<HTMLElement>(selector)].find((el) => el.textContent?.trim() === text);

const MOVE_MS = 750;
const KEY_MS = 170;

/** An element's centre in `root`'s own layout (not as drawn: the window is tilted). */
function centreIn(el: HTMLElement, root: HTMLElement): { x: number; y: number } {
  let x = el.offsetWidth / 2;
  let y = el.offsetHeight / 2;
  for (let n: HTMLElement | null = el; n && n !== root; n = n.offsetParent as HTMLElement | null) {
    x += n.offsetLeft;
    y += n.offsetTop;
  }
  return { x, y };
}

/** Types into a React input the way a keyboard would. */
function typeInto(input: HTMLInputElement, value: string): void {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

/** Goes inside the element it works in (positioned), over everything there. */
export function Pointer({ acts, from }: { readonly acts: readonly Act[]; /** Where it comes in. */ readonly from: { readonly x: number; readonly y: number } }) {
  const layer = useRef<HTMLDivElement>(null);
  const [spot, setSpot] = useState<{ x: number; y: number; shown: boolean; press: number }>({ ...from, shown: false, press: 0 });
  useEffect(() => {
    const timers: ReturnType<typeof setTimeout>[] = [];
    const later = (ms: number, fn: () => void) => timers.push(setTimeout(fn, ms));
    for (const act of acts) {
      later(act.at - MOVE_MS, () => {
        const root = layer.current?.parentElement;
        const el = root ? act.find(root) : undefined;
        if (!root || !el) return;
        setSpot((p) => ({ ...p, ...centreIn(el, root), shown: true }));
        later(MOVE_MS, () => {
          setSpot((p) => ({ ...p, press: p.press + 1 }));
          if (act.then === 'click') return el.click();
          const text = act.then.type;
          el.focus({ preventScroll: true });
          for (let i = 1; i <= text.length; i++) later(150 + i * KEY_MS, () => typeInto(el as HTMLInputElement, text.slice(0, i)));
        });
      });
    }
    return () => timers.forEach(clearTimeout);
  }, []);
  return (
    <div ref={layer} style={{ position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 5 }}>
      <motion.div style={{ position: 'absolute', left: 0, top: 0 }} initial={false} animate={{ x: spot.x - 3, y: spot.y - 2, opacity: spot.shown ? 1 : 0 }} transition={{ x: { duration: MOVE_MS / 1000, ease: [0.45, 0, 0.2, 1] }, y: { duration: MOVE_MS / 1000, ease: [0.45, 0, 0.2, 1] }, opacity: { duration: 0.3 } }}>
        {spot.press ? <motion.span key={spot.press} style={{ position: 'absolute', left: -9, top: -9, width: 24, height: 24, borderRadius: '50%', border: '2px solid var(--accent-solid, #4a8cff)' }} initial={{ scale: 0.4, opacity: 0.9 }} animate={{ scale: 1.6, opacity: 0 }} transition={{ duration: 0.6 }} /> : null}
        <motion.svg key={`p${spot.press}`} width="20" height="24" viewBox="0 0 20 24" initial={{ scale: spot.press ? 0.82 : 1 }} animate={{ scale: 1 }} transition={{ duration: 0.25 }} style={{ display: 'block', transformOrigin: '3px 2px', filter: 'drop-shadow(0 2px 3px rgba(0,0,0,0.35))' }}>
          <path d="M3 2v17.5l4.6-4.3 2.9 6.6 2.7-1.2-2.9-6.5h6.4z" fill="#fff" stroke="#111" strokeWidth="1.3" strokeLinejoin="round" />
        </motion.svg>
      </motion.div>
    </div>
  );
}
