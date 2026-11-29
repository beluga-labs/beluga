import { type RefObject, useEffect, useRef, useState } from 'react';
import type { CaretAt } from '@beluga/ui/suggest.js';

type Field = HTMLTextAreaElement | HTMLInputElement;

/**
 * Where the caret is in the box showing `text`, for its "@" suggestions (suggestAt): the end
 * (undefined), where you're typing in the middle of the words, or false once it was moved there
 * by a click or an arrow (so a menu never opens under you and takes your Return).
 * `box`: that box; without it, whichever text field has the focus and shows `text`.
 */
export function useCaret(text: string, box?: RefObject<Field | null>): CaretAt {
  const [caret, setCaret] = useState<CaretAt>(undefined);
  const last = useRef<{ text: string; at: number | undefined }>({ text, at: undefined });
  useEffect(() => {
    const read = (): void => {
      const el = box ? box.current : document.activeElement;
      if (!(el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) || el !== document.activeElement || el.value !== text) return;
      const at = el.selectionEnd ?? undefined;
      const typed = last.current.text !== text;
      if (!typed && last.current.at === at) return;
      last.current = { text, at };
      setCaret(at === undefined || at >= text.length ? undefined : typed ? at : false);
    };
    read();
    document.addEventListener('selectionchange', read);
    document.addEventListener('keyup', read);
    document.addEventListener('mouseup', read);
    return () => {
      document.removeEventListener('selectionchange', read);
      document.removeEventListener('keyup', read);
      document.removeEventListener('mouseup', read);
    };
  }, [text, box]);
  return caret;
}

/** The caret put at `at` in `box` once the words it was given are drawn. */
export function caretOnDraw(box: Field | null | undefined, at: number): void {
  requestAnimationFrame(() => {
    box?.focus();
    box?.setSelectionRange(at, at);
  });
}
