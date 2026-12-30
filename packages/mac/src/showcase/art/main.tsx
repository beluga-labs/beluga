import type { ComponentType } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { Header } from './Header.js';
import '../../styles/tokens.css';
import '../../styles/base.css';

/**
 * The README's header: `/pictures.html?name=header`. It is drawn for a moment `t` of its round
 * (0 to 1), so it has no start and no end. It plays by itself; scripts/readme-pictures.mjs sets the moment
 * itself (`&hold`) and takes each frame. Only in development.
 */
interface Picture {
  readonly Draw: ComponentType<{ readonly t: number }>;
  readonly high: number;
  /** One round (s). */
  readonly takes: number;
  /** The moment that tells it best on its own. */
  readonly still: number;
}

const PICTURES: Readonly<Record<string, Picture>> = {
  header: { Draw: Header, high: 250, takes: 8, still: 0.1 },
};

declare global {
  interface Window {
    /** For the recorder: what there is, and the picture at one moment. */
    pictures?: { readonly all: Readonly<Record<string, Omit<Picture, 'Draw'>>>; readonly show: (t: number) => void };
  }
}

const params = new URLSearchParams(location.search);
const { Draw, high, takes } = PICTURES[params.get('name') ?? ''] ?? PICTURES.header!;
document.documentElement.dataset.theme = 'light';
// Nothing behind the drawing: its corners are the README's own page.
for (const el of [document.documentElement, document.body, document.getElementById('root')!]) el.style.setProperty('background', 'transparent', 'important');
document.body.style.margin = '0';
const root = createRoot(document.getElementById('root')!);
const show = (t: number): void =>
  flushSync(() =>
    root.render(
      <svg width={880} height={high} viewBox={`0 0 880 ${high}`} style={{ display: 'block', borderRadius: 18 }}>
        <Draw t={t} />
      </svg>,
    ),
  );
window.pictures = { all: PICTURES, show };
show(0);
if (!params.has('hold')) {
  const play = (now: number): void => {
    show(((now / 1000) % takes) / takes);
    requestAnimationFrame(play);
  };
  requestAnimationFrame(play);
}
