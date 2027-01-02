import type { Stream } from './streams.js';

/** One request on a stream of its own, as a browser would make it to the web port (HTTP/1.1): the server there is the same one. */

export interface Ask {
  readonly method: string;
  /** Path and query. */
  readonly path: string;
  readonly headers: readonly (readonly [string, string])[];
  readonly body?: Blob;
}
export interface Answer {
  readonly status: number;
  readonly headers: [string, string][];
  readonly body: ReadableStream<Uint8Array<ArrayBuffer>>;
}

const say = new TextEncoder();
const read = new TextDecoder('latin1');
type Bytes = Uint8Array<ArrayBuffer>;

/** Ours to say, whatever the page's request had. */
const OWN = /^(host|origin|connection|content-length|accept-encoding|x-forwarded-.*|cookie|user-agent|sec-fetch-.*|transfer-encoding|upgrade)$/i;

export function headOf(ask: Ask, extra: readonly (readonly [string, string])[] = []): Bytes {
  const clean = (v: string): string => v.replace(/[\r\n]+/g, ' ');
  const lines: (readonly [string, string])[] = [
    ['Host', location.host],
    ['Origin', location.origin],
    ['User-Agent', navigator.userAgent],
    // Encrypted from end to end, whatever this page's address once was.
    ['X-Forwarded-Proto', 'https'],
    ['Sec-Fetch-Site', 'same-origin'],
    ...ask.headers.filter(([k]) => !OWN.test(k)),
    ...extra,
  ];
  return say.encode(`${ask.method} ${ask.path} HTTP/1.1\r\n${lines.map(([k, v]) => `${k}: ${clean(v)}\r\n`).join('')}\r\n`);
}

function join(a: Bytes, b: Bytes): Bytes {
  if (!a.length) return b;
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}

/** Read up to and with the blank line: what's before it, and the bytes after. */
export async function readHead(stream: Stream): Promise<{ status: number; headers: [string, string][]; rest: Bytes }> {
  let got: Bytes = new Uint8Array(0);
  for (;;) {
    const chunk = await stream.read();
    if (!chunk) throw new TypeError('The connection to your computer ended');
    got = join(got, chunk);
    const text = read.decode(got);
    const end = text.indexOf('\r\n\r\n');
    if (end < 0) {
      if (got.length > 256 * 1024) throw new TypeError('That wasn’t an answer');
      continue;
    }
    const [first = '', ...lines] = text.slice(0, end).split('\r\n');
    const headers = lines.map((l): [string, string] => [l.slice(0, l.indexOf(':')).trim().toLowerCase(), l.slice(l.indexOf(':') + 1).trim()]);
    return { status: Number(first.split(' ')[1]), headers, rest: got.slice(end + 4) };
  }
}

const canUnzip = typeof DecompressionStream !== 'undefined';

export async function ask(stream: Stream, a: Ask): Promise<Answer> {
  const extra: [string, string][] = [['Connection', 'close'], ['Accept-Encoding', canUnzip ? 'gzip' : 'identity']];
  if (a.body || !/^(GET|HEAD)$/.test(a.method)) extra.push(['Content-Length', String(a.body?.size ?? 0)]);
  await stream.write(headOf(a, extra));
  const sending = a.body ? send(stream, a.body) : Promise.resolve();
  sending.catch(() => undefined);
  const { status, headers, rest } = await readHead(stream);
  const of = (name: string): string | undefined => headers.find(([k]) => k === name)?.[1];
  const none = a.method === 'HEAD' || status === 204 || status === 304;
  const length = of('content-length');
  const pull = none ? nothing : /chunked/i.test(of('transfer-encoding') ?? '') ? chunked(stream, rest) : plain(stream, rest, length === undefined ? undefined : Number(length));
  let body = new ReadableStream<Bytes>({
    async pull(out) {
      try {
        const next = await pull();
        if (next) return out.enqueue(next);
        out.close();
      } catch (err) {
        out.error(err);
      }
      stream.close();
    },
    cancel: () => stream.close(),
  });
  if (none) stream.close();
  const zipped = !none && of('content-encoding') === 'gzip';
  if (zipped) body = body.pipeThrough(new DecompressionStream('gzip')) as ReadableStream<Bytes>;
  return { status, headers: headers.filter(([k]) => !/^(connection|transfer-encoding|keep-alive|set-cookie)$/.test(k) && !(zipped && /^content-(encoding|length)$/.test(k))), body };
}

async function send(stream: Stream, body: Blob): Promise<void> {
  const reader = (body.stream() as ReadableStream<Bytes>).getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    await stream.write(value);
  }
}

type Pull = () => Promise<Bytes | undefined>;
const nothing: Pull = () => Promise.resolve(undefined);

function plain(stream: Stream, first: Bytes, length: number | undefined): Pull {
  let left = length ?? Infinity;
  let waiting: Bytes | undefined = first.length ? first : undefined;
  return async () => {
    if (left <= 0) return undefined;
    const chunk = waiting ?? (await stream.read());
    waiting = undefined;
    if (!chunk) {
      if (length !== undefined) throw new TypeError('The connection to your computer ended');
      return undefined;
    }
    const mine = chunk.length > left ? chunk.subarray(0, left) : chunk;
    left -= mine.length;
    return mine;
  };
}

function chunked(stream: Stream, first: Bytes): Pull {
  let buf = first;
  const more = async (): Promise<void> => {
    const chunk = await stream.read();
    if (!chunk) throw new TypeError('The connection to your computer ended');
    buf = join(buf, chunk);
  };
  let left = 0;
  let ended = false;
  return async () => {
    if (ended) return undefined;
    while (left === 0) {
      let at: number;
      while ((at = buf.indexOf(10)) < 0) await more();
      const line = read.decode(buf.subarray(0, at)).trim();
      buf = buf.slice(at + 1);
      // The line that ends the chunk before.
      if (line === '') continue;
      left = parseInt(line, 16);
      if (!Number.isFinite(left)) throw new TypeError('That wasn’t an answer');
      if (left === 0) return void (ended = true);
    }
    if (!buf.length) await more();
    const out = buf.slice(0, left);
    buf = buf.slice(out.length);
    left -= out.length;
    return out;
  };
}
