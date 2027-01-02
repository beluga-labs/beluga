import type { ComputerPlatform } from '../computer-words';

/** The computer a browser's page came from (served.web.ts). In the phone app there is none: it pairs. */
export interface Served {
  readonly platform?: ComputerPlatform;
  readonly version?: string;
}
export const served = (): Served | undefined => undefined;
/** Signed out on the computer too, and back at its door. */
export const leaveServed = (): Promise<boolean> => Promise.resolve(false);
