/** Whether this browser is online at all (online.ts asks two addresses; the page's own policy lets it reach only its computer). */
export const checkOnline = (): Promise<boolean> => Promise.resolve(navigator.onLine !== false);
