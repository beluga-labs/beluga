/**
 * Beluga's start page (docs/web.md): a fixed address whose site holds nothing but Beluga's own published code. A phone
 * opens Beluga there; who its computer is, it knows itself. Browser-safe.
 */
export const START_PAGE = 'https://beluga-labs.github.io';

/** What a phone scans. After the #, so the code stays on the phone: no site is ever told it. */
export const codeLink = (code: string, site = START_PAGE): string => `${site}/?c#${code}`;
