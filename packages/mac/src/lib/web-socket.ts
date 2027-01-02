import type { SocketLike } from '@beluga/ipc/socket-client.js';

/**
 * A served browser's socket to the daemon (docs/web.md, "How it opens fast"). Big messages (the first one is
 * Beluga's whole state) come gzipped as binary ones: read here, in the order they came. The first socket is the one
 * public/web-start.js opened while this code was still loading.
 */

interface EarlySocket {
  readonly ws: WebSocket;
  /** What came before this code was here. */
  readonly got: readonly unknown[];
  readonly caps: readonly string[];
}

/** The early one, once: a page that reconnects opens its own. */
function takeEarly(): EarlySocket | undefined {
  const holder = globalThis as { belugaEarlySocket?: EarlySocket };
  const early = holder.belugaEarlySocket;
  delete holder.belugaEarlySocket;
  return early && early.ws.readyState <= WebSocket.OPEN ? early : undefined;
}

async function unzip(data: ArrayBuffer): Promise<string> {
  return new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
}

const sameNames = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((n) => b.includes(n));

/** Whether this browser can read gzipped messages (Safari 16.4, Chrome 80, Firefox 113 and later). */
export const canUnzip = (): boolean => typeof DecompressionStream !== 'undefined';

/** The socket for SocketClient.connect: gzipped where the browser can read it, and the early one when it's there. `caps`: what the hello will say. */
export function webSocket(url: string, caps: readonly string[]): SocketLike {
  const found = takeEarly();
  const early = found && canUnzip() && sameNames(found.caps, caps) ? found : undefined;
  if (found && !early) found.ws.close();
  const ws = early?.ws ?? new WebSocket(canUnzip() ? `${url}?gz=1` : url);
  ws.binaryType = 'arraybuffer';

  let line: Promise<void> = Promise.resolve();
  let waiting = 0;
  const like: { -readonly [K in keyof SocketLike]: SocketLike[K] } = {
    get readyState() {
      return ws.readyState;
    },
    send: (data) => ws.send(data),
    close: (code, reason) => ws.close(code, reason),
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
  };
  const inOrder = (work: () => void | Promise<void>): void => {
    waiting++;
    line = line
      .then(work)
      .catch(() => ws.close(4000, 'A message could not be read'))
      .finally(() => void waiting--);
  };
  const queue = (data: unknown): void => inOrder(async () => like.onmessage?.({ data: data instanceof ArrayBuffer ? await unzip(data) : data }));
  ws.onmessage = ({ data }) => (waiting || data instanceof ArrayBuffer ? queue(data) : like.onmessage?.({ data }));
  ws.onclose = (e) => inOrder(() => like.onclose?.({ code: e.code, reason: e.reason }));
  ws.onerror = (e) => like.onerror?.(e);
  // The early one says hello by itself (web-start.js): only what it heard meanwhile is left to hand on.
  if (early) early.got.forEach(queue);
  else ws.onopen = (e) => like.onopen?.(e);
  return like;
}
