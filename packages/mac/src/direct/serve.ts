import type { Answer, Ask } from './http.js';
import type { Link } from './link.js';
import { LinkSocket } from './socket.js';

/** The page's side of a connection to the computer: the worker's requests and the page's own sockets go over it. Shared by /link.js here and the start page's (packages/start). */

export type Over = (a: Ask) => Promise<Answer>;

interface Asked extends Ask {
  readonly t: 'ask';
  /** Only the page that has this computer answers (packages/start/src/sw.ts). */
  readonly of?: string;
}
/** What the worker can't get from what it keeps it asks this page, which has the connection. */
export function serveWorker(over: Over, on: () => boolean, computer?: string): void {
  const workers = navigator.serviceWorker as ServiceWorkerContainer | undefined;
  workers?.addEventListener('message', (e: MessageEvent<Asked | undefined>) => {
    const port = e.ports[0];
    if (e.data?.t !== 'ask' || !port) return;
    if (e.data.of !== undefined && e.data.of !== computer) return port.postMessage({ other: true });
    void answerWorker(e.data, port, over, on, computer);
  });
  workers?.startMessages();
}
async function answerWorker(a: Asked, port: MessagePort, over: Over, on: () => boolean, computer: string | undefined): Promise<void> {
  // Heard at once: the worker knows someone is at it, and whether the connection is there.
  port.postMessage({ on: on(), ...(computer ? { computer } : {}) });
  try {
    const { status, headers, body } = await over(a);
    port.postMessage({ status, headers });
    const reader = body.getReader();
    // The worker takes each piece before the next goes: what it's for may be slow (a video).
    let taken: (() => void) | undefined;
    let stop = false;
    port.onmessage = ({ data }) => {
      if (data === 'stop') stop = true;
      taken?.();
    };
    for (let ahead = 0; ; ) {
      const { done, value } = await reader.read();
      if (done || stop) break;
      const chunk = value.byteLength === value.buffer.byteLength ? value : value.slice();
      port.postMessage({ chunk }, [chunk.buffer]);
      if (++ahead >= 8) {
        await new Promise<void>((r) => (taken = r));
        taken = undefined;
        ahead = 0;
      }
    }
    if (stop) await reader.cancel();
    port.postMessage({ end: true });
  } catch (err) {
    port.postMessage({ error: err instanceof Error ? err.message : String(err) });
  }
}

/** `new WebSocket` to this page's own address opens over the connection. */
export function takeSockets(theLink: () => Promise<Link>): void {
  const Native = globalThis.WebSocket;
  const mine = (url: string | URL): boolean => new URL(url, location.href).host === location.host;
  globalThis.WebSocket = new Proxy(Native, {
    construct: (target, args: [string | URL, (string | string[])?]) => (mine(args[0]) ? (new LinkSocket(String(args[0]), async () => (await (await theLink()).open()).open()) as unknown as WebSocket) : new target(...args)),
  });
}
