import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ToolBack } from '../../shared/factory-tools.js';
import type { z } from 'zod';

/**
 * Where a tool's sign-in page sends the browser back to: a door on the member's own computer, open for
 * one answer and a few minutes. The factory has no browser, and nothing outside may reach it; the
 * member's Beluga brings it the code over its own link.
 */

const OPEN_MS = 5 * 60_000;
export const BACK_PATH = '/beluga/tool';

export interface BackDoor {
  readonly redirect: string;
  /** The page now opens: only its answer (`state`) counts, and `bring` takes it to the factory. */
  expect(state: string, bring: (back: z.infer<typeof ToolBack>) => Promise<unknown>): void;
  close(): void;
}

export async function openBackDoor(openMs = OPEN_MS): Promise<BackDoor> {
  let waits: { readonly state: string; readonly bring: (back: z.infer<typeof ToolBack>) => Promise<unknown> } | undefined;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const port = (server.address() as AddressInfo | null)?.port;
    if (req.method !== 'GET' || url.pathname !== BACK_PATH || req.headers.host !== `127.0.0.1:${port}`) return page(res, 404, 'Nothing here.');
    const now = waits;
    // Another page's answer ends nothing: the real one may still come.
    if (!now || url.searchParams.get('state') !== now.state) return page(res, 400, 'This isn’t the sign-in Beluga is waiting for.');
    waits = undefined;
    const code = url.searchParams.get('code');
    const done = (ok: boolean): void => {
      page(res, ok ? 200 : 400, ok ? 'You’re signed in. You can close this page and go back to Beluga.' : 'The sign-in didn’t finish. Start it again in Beluga.');
      close();
    };
    if (!code || code.length > 4_000) return done(false);
    // Two names are no name: both stay, so neither matches.
    const iss = url.searchParams.has('iss') ? url.searchParams.getAll('iss').join(' ').slice(0, 2_000) : null;
    now.bring({ code, state: now.state, iss }).then(() => done(true), () => done(false));
  });
  const close = (): void => {
    clearTimeout(timer);
    server.close();
  };
  const timer = setTimeout(() => close(), openMs);
  timer.unref();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  server.unref();
  return { redirect: `http://127.0.0.1:${(server.address() as AddressInfo).port}${BACK_PATH}`, expect: (state, bring) => void (waits = { state, bring }), close };
}

/** Words of Beluga's only: nothing from the address is shown. */
function page(res: http.ServerResponse, status: number, words: string): void {
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'", connection: 'close' });
  res.end(`<!doctype html><meta name="color-scheme" content="light dark"><title>Beluga</title><p style="font:16px system-ui;margin:20vh auto;max-width:28em;text-align:center">${words}</p>`);
}
