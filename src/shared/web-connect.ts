import type { AwayWhy } from './web-connect-words.js';

/**
 * Connecting a phone's browser (docs/web.md, "Connect a phone"; daemon/web-connect.ts runs it), as every screen of
 * yours shows it. Nothing in it lets anyone in: the link and the password are only ever asked for. Browser-safe.
 */

/** What opening a way in does: getting Cloudflare's tool (the first time), opening the tunnel, waiting for its new address to answer; `serve`: Tailscale opens it. */
export type WayStep = 'tool' | 'tunnel' | 'name' | 'serve';
export interface StepView {
  readonly step: WayStep;
  readonly startedAt: number;
  readonly endedAt?: number;
  /** How long it usually takes here. */
  readonly usualMs: number;
}

/** A way in that is being opened now, or for the phone that is connecting. */
export interface WayView {
  readonly way: 'public' | 'funnel' | 'tailscale';
  readonly steps: readonly StepView[];
  /** Of the tool, so far. */
  readonly bytes?: number;
  /** Which try this is, when it isn't the first. */
  readonly tries?: number;
  /** It didn't work, and is tried again at `nextAt`, by itself. `tries`: how many didn't. */
  readonly trouble?: { readonly why: AwayWhy; readonly tries: number; readonly nextAt: number };
}

/** Where the phone is: no way in yet, the code shows, it was scanned and is asked for the password, let in, and done (on its Home Screen). */
export type PhoneAt = 'way' | 'ready' | 'password' | 'in' | 'done';
export interface PhoneView {
  readonly id: string;
  readonly at: PhoneAt;
  readonly startedAt: number;
  /** What its code opens: the start page, or a link made for it. */
  readonly via?: 'page' | 'public' | 'funnel';
  /** When it came to `at`. */
  readonly since: number;
  /** Counts up with each new link (one works for 10 minutes): ask for it again (`web.connect.link`). */
  readonly link: number;
  /** What was scanned it: "iPhone", "Android". */
  readonly os?: string;
  /** Wrong passwords typed so far. */
  readonly wrong?: number;
  /** It talks straight to this computer. */
  readonly direct?: true;
  /** It opened Beluga from its Home Screen. */
  readonly home?: true;
}

export interface WebConnectState {
  readonly way?: WayView;
  readonly phone?: PhoneView;
}

/** A phone with a Home Screen: the last step is for it. */
export const hasHome = (os: string | undefined): boolean => os === 'iPhone' || os === 'iPad' || os === 'Android';
