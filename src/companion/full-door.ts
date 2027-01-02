import { Duplex } from 'node:stream';
import { MAX_WEB_STREAMS, type MacFrame, WEB_PIECE, WEB_WINDOW } from './protocol.js';

/**
 * The computer's end of Full Beluga (BLG-2000): each stream a phone opens on its link becomes a connection of the web
 * port's server (daemon/web.ts `take`), known to be that phone's. A phone that isn't allowed gets none, and one that
 * no longer is loses those it has at once. What the page may do is the web port's business, as for a browser.
 */

export interface FullDoorPort {
  /** May this phone open Full Beluga now (Settings › Devices › Phone)? */
  allowed(deviceId: string): boolean;
  /** Serve this connection as the web port does. */
  serve(stream: Duplex, deviceId: string, frames: boolean): void;
}

/** What it needs of a linked phone (host.ts PhoneLink). */
export interface FullPhone {
  readonly deviceId: string;
  send(frame: MacFrame): void;
  sendBytes(id: number, data: Uint8Array): void;
}

class PhoneStream extends Duplex {
  private ahead = 0;
  private held?: { data: Buffer; done: (err?: Error | null) => void };
  private taken = 0;

  constructor(
    private readonly id: number,
    private readonly phone: FullPhone,
    private readonly gone: () => void,
  ) {
    super({ allowHalfOpen: false, readableHighWaterMark: WEB_WINDOW, writableHighWaterMark: 256 * 1024 });
  }

  /** Bytes from the phone. Acked as the server reads them (`_read`). */
  hear(data: Buffer): void {
    this.taken += data.length;
    // More than it was let: a phone that doesn't wait for the acks.
    if (this.taken > WEB_WINDOW * 2) return void this.destroy();
    if (this.push(data)) this.ack();
  }

  override _read(): void {
    this.ack();
  }

  private ack(): void {
    for (let n = this.taken; n > 0; n -= WEB_WINDOW) this.phone.send({ t: 'web_ack', id: this.id, n: Math.min(n, WEB_WINDOW) });
    this.taken = 0;
  }

  acked(n: number): void {
    this.ahead = Math.max(0, this.ahead - n);
    const held = this.held;
    if (!held || this.ahead >= WEB_WINDOW) return;
    this.held = undefined;
    this.out(held.data, held.done);
  }

  override _write(data: Buffer, _enc: BufferEncoding, done: (err?: Error | null) => void): void {
    this.out(data, done);
  }

  /** As much as the window lets; the rest waits for the phone's acks. */
  private out(data: Buffer, done: (err?: Error | null) => void): void {
    let off = 0;
    while (off < data.length && this.ahead < WEB_WINDOW) {
      const piece = data.subarray(off, off + WEB_PIECE);
      this.phone.sendBytes(this.id, piece);
      this.ahead += piece.length;
      off += piece.length;
    }
    if (off >= data.length) return done();
    this.held = { data: data.subarray(off), done };
  }

  /** The server said its last (an answer that closes its connection): the phone hears that it ended. */
  override _final(done: (err?: Error | null) => void): void {
    done();
    setImmediate(() => this.destroy());
  }

  override _destroy(err: Error | null, done: (err?: Error | null) => void): void {
    this.gone();
    const held = this.held;
    this.held = undefined;
    held?.done(new Error('The phone is gone'));
    done(err);
  }
}

/** The streams of one linked phone. */
export class FullDoor {
  private readonly streams = new Map<number, PhoneStream>();

  constructor(
    private readonly phone: FullPhone,
    private readonly port: FullDoorPort | undefined,
  ) {}

  /** `frames`: for plugins' parts alone, whatever is asked on it. */
  open(id: number, frames = false): void {
    if (!this.port?.allowed(this.phone.deviceId)) return this.phone.send({ t: 'web_close', id, why: 'off' });
    if (this.streams.has(id) || this.streams.size >= MAX_WEB_STREAMS) return this.phone.send({ t: 'web_close', id });
    const stream = new PhoneStream(id, this.phone, () => {
      if (this.streams.delete(id)) this.phone.send({ t: 'web_close', id });
    });
    stream.on('error', () => undefined);
    this.streams.set(id, stream);
    this.port.serve(stream, this.phone.deviceId, frames);
  }

  data(id: number, data: Buffer): void {
    this.streams.get(id)?.hear(data);
  }

  acked(id: number, n: number): void {
    this.streams.get(id)?.acked(n);
  }

  close(id: number): void {
    const stream = this.streams.get(id);
    this.streams.delete(id);
    stream?.destroy();
  }

  /** It isn't allowed any more (`why`), or its link closed. */
  closeAll(why?: string): void {
    for (const [id, stream] of [...this.streams]) {
      this.streams.delete(id);
      if (why) this.phone.send({ t: 'web_close', id, why });
      stream.destroy();
    }
  }
}
