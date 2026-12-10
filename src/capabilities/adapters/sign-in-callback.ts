import { timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

/** The page a sign-in comes back to: one small server on this computer alone (127.0.0.1), for one sign-in. */

export interface Callback {
  /** The address the browser is sent back to. */
  readonly redirectUrl: string;
  /** The code the server gave, or why it gave none. Never settles for an answer with a wrong state. */
  readonly code: Promise<string>;
  readonly close: () => void;
}

export interface CallbackOptions {
  readonly state: string;
  /** A port the client id was registered with; else any free one. */
  readonly port?: number;
  /** `localhost` when the client id was registered with it: the port still listens on 127.0.0.1 only. */
  readonly host: '127.0.0.1' | 'localhost';
}

const PATH = '/callback';

export async function listenForCallback(opts: CallbackOptions): Promise<Callback> {
  let settle!: { ok: (code: string) => void; fail: (err: Error) => void };
  const code = new Promise<string>((ok, fail) => (settle = { ok, fail }));
  code.catch(() => undefined);
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method !== 'GET' || url.pathname !== PATH) return void answer(res, 404, 'There is nothing here.');
    // Another page or program guessing the address: refused, and the real answer may still come.
    if (!same(url.searchParams.get('state') ?? '', opts.state)) return void answer(res, 400, 'This isn’t the sign-in Beluga is waiting for. Start it again from Beluga.');
    const given = url.searchParams.get('code');
    if (given) {
      answer(res, 200, 'Signed in. You can close this page and go back to Beluga.');
      settle.ok(given);
      return;
    }
    answer(res, 200, 'You aren’t signed in. You can close this page and try again from Beluga.');
    settle.fail(new Error(url.searchParams.get('error') === 'access_denied' ? 'You didn’t allow it.' : `The server refused the sign-in (${(url.searchParams.get('error_description') ?? url.searchParams.get('error') ?? 'no reason given').slice(0, 200)}).`));
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', (err: NodeJS.ErrnoException) => reject(err.code === 'EADDRINUSE' ? new Error(`Port ${opts.port} is in use, and this server’s settings ask for it. Close what uses it, then try again.`) : err));
    server.listen(opts.port ?? 0, '127.0.0.1', resolve);
  });
  return {
    redirectUrl: `http://${opts.host}:${(server.address() as AddressInfo).port}${PATH}`,
    code,
    close: () => {
      server.close();
      // The page just answered gets to the browser first.
      setTimeout(() => server.closeAllConnections(), 500).unref();
    },
  };
}

function answer(res: http.ServerResponse, status: number, words: string): void {
  const page = `<!doctype html><meta charset="utf-8"><title>Beluga</title><meta name="viewport" content="width=device-width"><body style="font:16px system-ui;display:grid;place-items:center;min-height:90vh;margin:0;padding:0 24px;color-scheme:light dark"><p>${words}</p>`;
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'", connection: 'close' }).end(page);
}

function same(a: string, b: string): boolean {
  const [x, y] = [Buffer.from(a), Buffer.from(b)];
  return x.length === y.length && timingSafeEqual(x, y);
}
