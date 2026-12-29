import type { CSSProperties, ComponentType } from 'react';
import Lanyard from './Lanyard.js';

/**
 * Why the card can't be drawn: the webview gives no WebGL (no GPU it may use), the GPU's driver
 * won't take a shader, the GPU took the context back, or something else went wrong on the way.
 */
export type LanyardFailure = 'no-webgl' | 'shader' | 'context-lost' | 'error';

/** Lanyard's props (Lanyard.tsx is React Bits' JavaScript, kept as published, so its types are here). */
export interface LanyardProps {
  /** Images (URLs) on the card's faces and along its strap. */
  readonly frontImage?: string;
  readonly backImage?: string;
  readonly strapImage?: string;
  readonly imageFit?: 'cover' | 'contain';
  readonly cardColor?: string;
  readonly orientation?: 'portrait' | 'landscape';
  readonly finish?: 'glossy' | 'matte' | 'holographic' | 'metallic';
  readonly cornerRadius?: number;
  readonly size?: number;
  /** Where the strap hangs from: a side, or how far across (0–1). */
  readonly anchor?: 'left' | 'center' | 'right' | number;
  readonly strapLength?: number;
  readonly strapColor?: string;
  readonly strapWidth?: number;
  readonly metal?: 'silver' | 'gold' | 'graphite';
  readonly gravity?: number;
  readonly damping?: number;
  readonly elasticity?: number;
  /** 0: it comes to rest (and stops drawing) once nobody moves it. */
  readonly breeze?: number;
  readonly interactive?: boolean;
  /** The canvas takes the pointer only over the card (it can then be bigger than its place). */
  readonly passThrough?: boolean;
  /** How far past its place (px) the canvas may grow while the card is out there, so it isn't cut off. */
  readonly spill?: { readonly top: number; readonly right: number; readonly bottom: number };
  /** A new number gives the card a small wiggle by itself (0: never). */
  readonly wiggle?: number;
  readonly intro?: boolean;
  /** The card can't be drawn here (called once; `detail`: the driver's or the error's own words). */
  readonly onFail?: (reason: LanyardFailure, detail?: string) => void;
  readonly className?: string;
  readonly style?: CSSProperties;
}

export default Lanyard as unknown as ComponentType<LanyardProps>;
