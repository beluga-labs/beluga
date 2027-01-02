/**
 * The start page's rule for what comes from a computer (docs/security.md, "The start page"): it is data. Nothing it sends
 * runs, is loaded as a style or opens as a page on this address, where the keys of all your computers are. (A plugin's
 * style comes as text, in the computer's own state: it can only change how that computer's Beluga looks.)
 */

/** What these ask for can't run: '' is fetch(). Scripts, workers, styles and whatever browsers add later aren't here. */
const DATA = new Set(['', 'image', 'audio', 'video', 'track', 'font']);
/** These would open it as a page: it's a file to save then. */
const PAGES = new Set(['document', 'iframe', 'frame', 'embed', 'object']);
/** What may become of an answer that is asked for as this. Undefined: no computer is asked. */
export const mayBe = (destination: string): 'data' | 'page' | undefined => (DATA.has(destination) ? 'data' : PAGES.has(destination) ? 'page' : undefined);
const DROP = /^(?:set-cookie.*|clear-site-data|service-worker.*|content-security-policy.*|link|refresh|location|x-frame-options|report-to|reporting-endpoints|nel|sourcemap|x-sourcemap|access-control-.*|cross-origin-.*|content-encoding)$/i;
const RUNS = /script|css|wasm|module/i;

/** An answer of a computer's, made into what it may be here. */
export function asData(res: Response, kind: 'data' | 'page'): Response {
  const headers = new Headers([...res.headers].filter(([k]) => !DROP.test(k)));
  // Should a browser ask for code in a way that says nothing of it: without its type it won't run.
  if (RUNS.test(headers.get('content-type') ?? '')) headers.set('content-type', 'text/plain; charset=utf-8');
  headers.set('x-content-type-options', 'nosniff');
  headers.set('content-security-policy', "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:");
  if (kind === 'page') {
    if (!res.ok) return new Response('This file can’t be opened now. Go back to Beluga and try again.', { status: 502, headers: { 'content-type': 'text/plain; charset=utf-8', 'x-content-type-options': 'nosniff' } });
    const name = /^\s*(?:attachment|inline)\s*;(.*)$/is.exec(headers.get('content-disposition') ?? '')?.[1];
    headers.set('content-disposition', `attachment${name ? `;${name}` : ''}`);
  }
  return new Response(res.body, { status: res.status, headers });
}
