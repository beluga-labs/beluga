import type { IncomingMessage } from 'node:http';
import type { WebSocket } from 'ws';
import { FullDoor } from '../companion/full-door.js';
import type { MacFrame } from '../companion/protocol.js';
import type { Duplex } from 'node:stream';
import { Lane } from './seal.js';

/**
 * A connection between a phone's page and this computer, whichever way it came: straight (WebRTC, whose own encryption
 * is tied to the two by their signed offer and answer) or around (a tunnel, with each message sealed: seal.ts `Lane`).
 * On it go streams as on the phone app's link (companion/full-door.ts), each a connection of the web port's server.
 */

/** What either way is, to what goes over it. */
export interface Pipe {
  /** Text is a word about the streams; bytes are `[u32 stream id][data]`. */
  send(data: string | Uint8Array): void;
  close(): void;
  onMessage(hear: (data: string | Buffer) => void): void;
  onClose(hear: () => void): void;
  /** Bytes it hasn't sent yet. */
  readonly waiting: number;
}

/** No sign of the phone for this long: it's gone (a page that sleeps sends nothing, and dials again when it wakes). */
const QUIET_MS = 45_000;
const IDLE_LOOK_MS = 10_000;
/** Every browser takes a message this long. */
const PIECE = 32 * 1024;
/** A page may not make this computer hold more than this for it. */
const MAX_WAITING = 32 * 1024 * 1024;

export class Line {
  private readonly door: FullDoor;
  private heardAt = Date.now();
  private readonly timer: NodeJS.Timeout;
  private ended = false;

  constructor(
    readonly way: 'direct' | 'around',
    private readonly pipe: Pipe,
    /** Whose it is. One that came by a code becomes a browser of yours on it (direct.ts `adopt`): what it asks from then on is that one's. */
    public session: string,
    serve: (stream: Duplex, session: string) => void,
    private readonly onEnd: (line: Line) => void,
  ) {
    const whose = (): string => this.session;
    this.door = new FullDoor(
      {
        get deviceId() {
          return whose();
        },
        send: (frame: MacFrame) => this.say(JSON.stringify(frame)),
        sendBytes: (id, data) => {
          for (let at = 0; at < data.length; at += PIECE) {
            const piece = data.subarray(at, at + PIECE);
            const out = Buffer.allocUnsafe(piece.length + 4);
            out.writeUInt32BE(id);
            out.set(piece, 4);
            this.say(out);
          }
        },
      },
      { allowed: () => !this.ended, serve },
    );
    pipe.onMessage((data) => this.hear(data));
    pipe.onClose(() => this.end());
    this.timer = setInterval(() => void (Date.now() - this.heardAt > QUIET_MS && this.end()), IDLE_LOOK_MS);
    this.timer.unref();
  }

  end(): void {
    if (this.ended) return;
    this.ended = true;
    clearInterval(this.timer);
    this.door.closeAll();
    this.pipe.close();
    this.onEnd(this);
  }

  /** A word of its own, not a stream's. */
  tell(t: string): void {
    this.say(JSON.stringify({ t }));
  }

  private say(data: string | Uint8Array): void {
    if (this.ended) return;
    if (this.pipe.waiting > MAX_WAITING) return this.end();
    this.pipe.send(data);
  }

  private hear(data: string | Buffer): void {
    if (this.ended) return;
    this.heardAt = Date.now();
    if (typeof data !== 'string') return void (data.length > 4 && this.door.data(data.readUInt32BE(0), data.subarray(4)));
    let m: { t?: unknown; id?: unknown; n?: unknown };
    try {
      m = JSON.parse(data) as typeof m;
    } catch {
      return this.end();
    }
    if (m.t === 'ping') return this.tell('pong');
    if (typeof m.id !== 'number' || !Number.isInteger(m.id) || m.id < 1 || m.id > 0xffffffff) return;
    if (m.t === 'web_open') this.door.open(m.id);
    else if (m.t === 'web_ack' && typeof m.n === 'number' && m.n > 0) this.door.acked(m.id, m.n);
    else if (m.t === 'web_close') this.door.close(m.id);
  }
}

/** The way around: a WebSocket through the tunnel, every message sealed in order. */
export function aroundPipe(ws: WebSocket, lanes: { readonly out: Lane; readonly in: Lane }): Pipe {
  let hear: (data: string | Buffer) => void = () => undefined;
  let closed: () => void = () => undefined;
  let out = Promise.resolve();
  let into = Promise.resolve();
  let sealing = 0;
  ws.on('message', (data: Buffer, binary) => {
    if (!binary) return ws.close(1003);
    into = into
      .then(async () => {
        const plain = await lanes.in.open(new Uint8Array(data));
        hear(plain[0] === 1 ? Buffer.from(plain.subarray(1)).toString('utf8') : Buffer.from(plain.buffer, 1));
      })
      // Changed, repeated or someone else's: nothing more is believed on it.
      .catch(() => ws.terminate());
  });
  ws.on('close', () => closed());
  ws.on('error', () => undefined);
  return {
    send: (data) => {
      const body = typeof data === 'string' ? Buffer.from(data) : data;
      const plain = new Uint8Array(body.length + 1);
      plain[0] = typeof data === 'string' ? 1 : 2;
      plain.set(body, 1);
      sealing += plain.length;
      out = out.then(async () => {
        const sealed = await lanes.out.close(plain);
        sealing -= plain.length;
        if (ws.readyState === ws.OPEN) ws.send(sealed);
      });
    },
    close: () => ws.close(1000),
    onMessage: (h) => void (hear = h),
    onClose: (h) => void (closed = h),
    get waiting() {
      return ws.bufferedAmount + sealing;
    },
  };
}

/** Where the way around comes in: `/around/<the number both signed>`. */
export const AROUND = '/around/';
export const aroundOf = (req: IncomingMessage): string | undefined => /^\/around\/([0-9a-f]{32})$/.exec((req.url ?? '').split('?')[0]!)?.[1];
