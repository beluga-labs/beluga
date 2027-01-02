import { type WebRoute, html } from './web.js';

/**
 * GET /warm: an empty page that fetches the files the real one loads with, so the phone has them before you first open
 * Full Beluga, and only the changed ones after an update (they're named by their contents and kept for a year). Its
 * script is the one file `public/warm.js`, which reads the list from the page.
 */
export function warmRoute(files: () => readonly string[]): WebRoute {
  return (req, res, url) => {
    if (url.pathname !== '/warm' || req.method !== 'GET') return false;
    const list = JSON.stringify(files()).replaceAll('<', '\\u003c');
    html(res, 200, `<!doctype html><meta charset="utf-8"><title>Beluga</title><script type="application/json" id="files">${list}</script><script src="/warm.js"></script>`, { 'content-security-policy': "default-src 'none'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" });
    return true;
  };
}
