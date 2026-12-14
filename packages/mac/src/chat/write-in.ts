import { useLayoutEffect } from 'react';
import w from './write-in.module.css';
import { reducedMotion } from '../lib/reduced-motion.js';
import { flownIn } from './flight.js';
import { shouldWriteIn, stepMs, WORD_MS, writeInMs } from './write-in-model.js';

/**
 * A message a button sent for you (a suggestion, a quick action, "Ask Claude"), written in
 * instead of popping up: its bubble settles in and its words come one after another, from the
 * first to the last, as if written quickly. Nothing moves the layout: the row has its full size
 * from the first frame. A message you typed flies from the box instead (flight.ts); this is for
 * the ones no flight claimed.
 *
 * The words are drawn by a copy of the bubble laid over it (words in CSS ::before, so the page
 * has the text once) while the real words wait unseen underneath; the copy goes when it's done.
 * React's own nodes are never changed.
 */

const WRITING = w.writing ?? 'writing';
const COPY = w.copy ?? 'copy';
const WORD = w.word ?? 'word';

/** Messages written in already, so a row that mounts again (the list is virtual) doesn't replay it. */
const written = new Set<string>();

/** A copy of the bubble whose words are separate pieces, each drawn by CSS; returns it and its count of words. */
function copyOf(bubble: HTMLElement): { copy: HTMLElement; words: HTMLElement[] } {
  const copy = bubble.cloneNode(true) as HTMLElement;
  const walker = document.createTreeWalker(copy, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) texts.push(n as Text);
  const words: HTMLElement[] = [];
  for (const t of texts) {
    if (!t.data) continue;
    const frag = document.createDocumentFragment();
    // Each word keeps the spaces after it, so lines wrap where the real ones do.
    for (const part of t.data.match(/\s+|\S+\s*/g) ?? []) {
      const span = document.createElement('span');
      span.dataset.text = part;
      if (/\S/.test(part)) {
        span.className = WORD;
        words.push(span);
      } else span.className = w.space ?? 'space';
      frag.appendChild(span);
    }
    t.replaceWith(frag);
  }
  for (const el of [copy, ...copy.querySelectorAll<HTMLElement>('[id],[title]')]) {
    el.removeAttribute('id');
    el.removeAttribute('title');
  }
  copy.removeAttribute('data-bubble');
  copy.classList.add(COPY);
  copy.setAttribute('aria-hidden', 'true');
  return { copy, words };
}

function writeIn(row: HTMLElement): void {
  const bubble = row.querySelector<HTMLElement>('[data-bubble]');
  if (reducedMotion() || !bubble) {
    row.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: 140, easing: 'ease-out' });
    return;
  }
  const { copy, words } = copyOf(bubble);
  const step = stepMs(words.length);
  words.forEach((word, i) => word.style.setProperty('--delay', `${Math.round(i * step)}ms`));
  copy.style.setProperty('--word-ms', `${WORD_MS}ms`);
  row.classList.add(WRITING);
  bubble.appendChild(copy);
  // Done (a timer, not animationend: a hidden window draws no frames, and the words must never stay hidden).
  setTimeout(() => {
    copy.remove();
    row.classList.remove(WRITING);
  }, writeInMs(words.length) + 60);
}

/**
 * For your own message's row: write it in when it just came and no flight claimed it. Call it
 * after useFlightLanding, so a flight that landed has marked the row first.
 */
export function useWriteIn(ref: React.RefObject<HTMLElement | null>, id: string, ts: number, enabled: boolean): void {
  useLayoutEffect(() => {
    const row = ref.current;
    if (!enabled || !row) return;
    if (!shouldWriteIn({ id, ts, now: Date.now(), claimed: flownIn(row), seen: written })) return;
    written.add(id);
    writeIn(row);
    // Only when the row first appears.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}
