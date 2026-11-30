import { useState } from 'react';
import { CARD_H, CARD_W } from './card-face.js';
import s from './flat-pass.module.css';

/** The pass's faces and strap, as drawn by card-face.ts (PNG data URLs). */
export interface PassFaces {
  readonly front: string;
  readonly back: string;
  readonly strap: string;
}

export interface FlatPassProps {
  readonly faces: PassFaces;
  /** Where the strap hangs from, across its place (a CSS length or share). */
  readonly x: number | string;
  /** How far down the card's top is, and how tall the card is (CSS lengths). */
  readonly top: number | string;
  readonly height: number | string;
}

const length = (v: number | string): string => (typeof v === 'number' ? `${v}px` : v);

/**
 * Your pass where the 3D one can't be drawn (a webview without WebGL: no GPU it may use, a remote
 * desktop, a driver that won't take the shaders): the same faces on the same strap, in the same
 * place, drawn by the page itself. It sways in once and flips when pressed; it can't be grabbed.
 */
export function FlatPass({ faces, x, top, height }: FlatPassProps) {
  const [flipped, setFlipped] = useState(false);
  const style = { left: length(x), '--top': length(top), '--h': length(height), '--ratio': CARD_W / CARD_H } as React.CSSProperties;
  return (
    <div className={s.flat} style={style} data-pass="flat">
      <div className={s.swing}>
        <span className={s.strap} style={{ backgroundImage: `url(${faces.strap})` }} aria-hidden />
        <span className={s.clamp} aria-hidden />
        <span className={s.ring} aria-hidden />
        <button type="button" className={s.card} aria-label="Your pass" aria-pressed={flipped} title="Press to flip it" onClick={() => setFlipped(!flipped)}>
          <img className={s.face} src={faces.front} alt="" draggable={false} />
          <img className={s.face} data-side="back" src={faces.back} alt="" draggable={false} />
        </button>
      </div>
    </div>
  );
}
