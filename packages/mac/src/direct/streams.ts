/**
 * The page's end of the streams on one connection (the computer's is src/direct/line.ts and companion/full-door.ts): text
 * says what happens to them, bytes are `[u32 id][data]`. Each side sends no further ahead of what was taken than a window.
 */

/** As the computer's (companion/protocol.ts WEB_WINDOW). */
const WINDOW = 1024 * 1024;
const PIECE = 32 * 1024;
/** Requests at once: the computer takes 32 streams of a phone (MAX_WEB_STREAMS), and its sockets need some. */
const ROOM = 22;
/** Taken from a stream is said at every so many bytes. */
const ACK_EVERY = 128 * 1024;

export interface Wire {
  send(data: string | Uint8Array<ArrayBuffer>): void;
  close(): void;
  readonly way: 'direct' | 'around';
}

export class Stream {
  private ahead = 0;
  private owed = 0;
  private ended = false;
  private room?: () => void;
  /** What came before anyone read it. */
  private got: Uint8Array<ArrayBuffer>[] = [];
  private reader?: (chunk: Uint8Array<ArrayBuffer> | undefined) => void;

  constructor(
    private readonly id: number,
    private readonly wire: Wire,
    private readonly gone: () => void,
  ) {}

  /** The next bytes, or undefined at the end. */
  read(): Promise<Uint8Array<ArrayBuffer> | undefined> {
    const next = this.got.shift();
    if (next) return Promise.resolve(this.took(next));
    if (this.ended) return Promise.resolve(undefined);
    return new Promise((resolve) => (this.reader = (chunk) => resolve(chunk && this.took(chunk))));
  }

  async write(data: Uint8Array<ArrayBuffer>): Promise<void> {
    for (let at = 0; at < data.length; at += PIECE) {
      while (this.ahead >= WINDOW && !this.ended) await new Promise<void>((resolve) => (this.room = resolve));
      if (this.ended) throw new TypeError('The connection to your computer ended');
      const piece = data.subarray(at, at + PIECE);
      const out = new Uint8Array(piece.length + 4);
      new DataView(out.buffer).setUint32(0, this.id);
      out.set(piece, 4);
      this.ahead += piece.length;
      this.wire.send(out);
    }
  }

  close(): void {
    if (!this.ended) this.wire.send(JSON.stringify({ t: 'web_close', id: this.id }));
    this.end();
  }

  // ---- from the connection

  hear(data: Uint8Array<ArrayBuffer>): void {
    if (this.reader) {
      const r = this.reader;
      this.reader = undefined;
      r(data);
    } else this.got.push(data);
  }
  acked(n: number): void {
    this.ahead = Math.max(0, this.ahead - n);
    this.room?.();
  }
  end(): void {
    if (this.ended) return;
    this.ended = true;
    this.room?.();
    this.reader?.(undefined);
    this.reader = undefined;
    this.gone();
  }

  private took(chunk: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> {
    this.owed += chunk.length;
    if (this.owed >= ACK_EVERY && !this.ended) {
      this.wire.send(JSON.stringify({ t: 'web_ack', id: this.id, n: this.owed }));
      this.owed = 0;
    }
    return chunk;
  }
}

export class Streams {
  private readonly all = new Map<number, Stream>();
  private next = 1;
  private pong?: () => void;
  private asking = 0;
  private readonly queue: (() => void)[] = [];

  constructor(
    readonly wire: Wire,
    private readonly onGone: () => void,
  ) {}

  /** A stream for a request, once there is room for one more. */
  async ask(): Promise<Stream> {
    while (this.asking >= ROOM) await new Promise<void>((resolve) => this.queue.push(resolve));
    this.asking++;
    return this.open(() => {
      this.asking--;
      this.queue.shift()?.();
    });
  }

  open(over: () => void = () => undefined): Stream {
    const id = this.next++;
    const s = new Stream(id, this.wire, () => {
      this.all.delete(id);
      over();
    });
    this.all.set(id, s);
    this.wire.send(JSON.stringify({ t: 'web_open', id }));
    return s;
  }

  hear(data: string | ArrayBuffer | Uint8Array<ArrayBuffer>): void {
    if (typeof data !== 'string') {
      const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
      const id = new DataView(bytes.buffer, bytes.byteOffset).getUint32(0);
      return this.all.get(id)?.hear(bytes.subarray(4));
    }
    const m = JSON.parse(data) as { t: string; id?: number; n?: number };
    if (m.t === 'pong') return this.pong?.();
    if (m.t === 'gone') return this.onGone();
    const s = this.all.get(m.id ?? 0);
    if (m.t === 'web_ack') s?.acked(m.n ?? 0);
    if (m.t === 'web_close') s?.end();
  }

  /** Does the computer still answer? */
  alive(ms: number): Promise<boolean> {
    return new Promise((resolve) => {
      const late = setTimeout(() => resolve(false), ms);
      this.pong = () => (clearTimeout(late), resolve(true));
      this.wire.send(JSON.stringify({ t: 'ping' }));
    });
  }

  end(): void {
    for (const s of [...this.all.values()]) s.end();
    for (const go of this.queue.splice(0)) go();
  }
}
