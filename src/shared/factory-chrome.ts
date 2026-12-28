import { z } from 'zod';

/**
 * A Chrome of one's own on a factory (docs/factory.md, Your Chrome there): each member's, and the
 * factory's own, each on a screen that only its owner opens. Browser-safe: zod only.
 */

/**
 * missing: programs an admin installs first. new: never opened. starting. sign-in: it runs, and isn't
 * signed in to the Claude account its owner's work uses there. ready: work can use it (it starts by
 * itself). failed: `why`.
 */
export const CHROME_STATES = ['missing', 'new', 'starting', 'sign-in', 'ready', 'failed'] as const;
export const ChromeView = z.object({
  state: z.enum(CHROME_STATES).catch('failed'),
  why: z.string().max(400).optional(),
  /** It runs now. */
  on: z.boolean().optional(),
});
export type ChromeView = z.infer<typeof ChromeView>;

export const FactoryChrome = z.object({
  v: z.literal(1),
  mine: ChromeView,
  factory: ChromeView,
  /** What an admin installs first, in words; none: all there. */
  missing: z.array(z.string().max(80)).max(10),
  /** This factory can't have one at all: why. */
  cant: z.string().max(400).optional(),
  /** You asked an admin to install it. */
  asked: z.boolean().optional(),
});
export type FactoryChrome = z.infer<typeof FactoryChrome>;

/** A screen that is open for its owner: the VNC port there, its password for this start, and (on the owner's computer) where the app's viewer connects. */
export const ChromeScreen = z.object({ port: z.number().int(), password: z.string().max(40), url: z.string().max(400).optional() });
export type ChromeScreen = z.infer<typeof ChromeScreen>;
