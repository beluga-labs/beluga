import { useEffect, useRef, useState } from 'react';
import { copyText } from '../lib/copy.js';

/**
 * "Copied" for a moment after a copy button is pressed (text, or a copy of its own, like a table's).
 * The button says it itself: the Mac draws no toasts. The third value is true when the copy failed.
 */
export function useCopied(): [boolean, (what: string | (() => Promise<unknown>)) => void, boolean] {
  const [result, setResult] = useState<'copied' | 'failed'>();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = (what: string | (() => Promise<unknown>)): void => {
    const show = (next: 'copied' | 'failed'): void => {
      setResult(next);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setResult(undefined), 1400);
    };
    (typeof what === 'string' ? copyText(what) : what()).then(
      () => show('copied'),
      (err: unknown) => {
        console.error('Copy failed', err);
        show('failed');
      },
    );
  };
  return [result === 'copied', copy, result === 'failed'];
}
