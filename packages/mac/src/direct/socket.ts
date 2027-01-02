import { headOf, readHead } from './http.js';
import type { Stream } from './streams.js';

/**
 * A WebSocket over a stream, for code that only knows `new WebSocket(url)`: Beluga's own socket, Companion's. The server
 * at the other end is the web port's own (RFC 6455, the browser's side: what goes out is masked).
 */
type Bytes = Uint8Array<ArrayBuffer>;
const TEXT = 1;
const BINARY = 2;
const CLOSE = 8;
const PING = 9;
const PONG = 10;
const MAX = 64 * 1024 * 1024;

export class LinkSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;
  readyState = 0;
  binaryType: BinaryType = 'blob';
  bufferedAmount = 0;
  readonly extensions = '';
  readonly protocol = '';
  onopen: ((ev: Event) => unknown) | null = null;
  onmessage: ((ev: MessageEvent) => unknown) | null = null;
  onclose: ((ev: CloseEvent) => unknown) | null = null;
  onerror: ((ev: Event) => unknown) | null = null;
  private stream?: Stream;
  private out = Promise.resolve();

  constructor(
    readonly url: string,
    open: () => Promise<Stream>,
  ) {
    super();
    void this.start(open).catch(() => this.ended(1006, ''));
  }

  send(data: string | ArrayBuffer | ArrayBufferView | Blob): void {
    if (this.readyState === 0) throw new DOMException('Still connecting', 'InvalidStateError');
    if (this.readyState !== 1) return;
    if (data instanceof Blob) return void data.arrayBuffer().then((b) => this.send(b));
    if (typeof data === 'string') return this.frame(TEXT, new TextEncoder().encode(data));
    this.frame(BINARY, data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer as ArrayBuffer, data.byteOffset, data.byteLength));
  }

  close(code = 1000, reason = ''): void {
    if (this.readyState >= 2) return;
    const was = this.readyState;
    this.readyState = 2;
    if (was === 0) return void this.stream?.close();
    const why = new TextEncoder().encode(reason).slice(0, 120);
    const body = new Uint8Array(why.length + 2);
    new DataView(body.buffer).setUint16(0, code);
    body.set(why, 2);
    this.frame(CLOSE, body);
    // A server that doesn't say goodbye isn't waited for.
    setTimeout(() => this.ended(code, reason), 1_500);
  }

  private async start(open: () => Promise<Stream>): Promise<void> {
    const stream = (this.stream = await open());
    const { pathname, search } = new URL(this.url);
    const key = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));
    await stream.write(headOf({ method: 'GET', path: pathname + search, headers: [] }, [['Connection', 'Upgrade'], ['Upgrade', 'websocket'], ['Sec-WebSocket-Version', '13'], ['Sec-WebSocket-Key', key]]));
    const { status, rest } = await readHead(stream);
    if (status !== 101 || this.readyState !== 0) return stream.close(), this.ended(1006, '');
    this.readyState = 1;
    this.tell(new Event('open'));
    await this.listen(stream, rest);
  }

  private async listen(stream: Stream, first: Bytes): Promise<void> {
    let buf = first;
    const need = async (n: number): Promise<boolean> => {
      if (buf.length >= n) return true;
      const parts: Bytes[] = [buf];
      let have = buf.length;
      while (have < n) {
        const chunk = await stream.read();
        if (!chunk) return false;
        parts.push(chunk);
        have += chunk.length;
      }
      buf = new Uint8Array(have);
      let at = 0;
      for (const p of parts) buf.set(p, at), (at += p.length);
      return true;
    };
    let kind = 0;
    let pieces: Bytes[] = [];
    while (await need(2)) {
      const fin = (buf[0]! & 0x80) !== 0;
      const op = buf[0]! & 0x0f;
      let length = buf[1]! & 0x7f;
      let at = 2;
      if (length === 126) {
        if (!(await need(4))) break;
        length = new DataView(buf.buffer, buf.byteOffset).getUint16(2);
        at = 4;
      } else if (length === 127) {
        if (!(await need(10))) break;
        length = Number(new DataView(buf.buffer, buf.byteOffset).getBigUint64(2));
        at = 10;
      }
      if (length > MAX || !(await need(at + length))) break;
      const body = buf.slice(at, at + length);
      buf = buf.subarray(at + length);
      if (op === PING) this.frame(PONG, body);
      else if (op === CLOSE) {
        const code = body.length >= 2 ? new DataView(body.buffer).getUint16(0) : 1005;
        return stream.close(), this.ended(code, new TextDecoder().decode(body.subarray(2)));
      } else if (op <= BINARY) {
        if (op) kind = op;
        pieces.push(body);
        if (!fin) continue;
        const whole = pieces.length === 1 ? pieces[0]! : new Uint8Array(await new Blob(pieces).arrayBuffer());
        pieces = [];
        const data = kind === TEXT ? new TextDecoder().decode(whole) : this.binaryType === 'arraybuffer' ? whole.buffer.slice(whole.byteOffset, whole.byteOffset + whole.length) : new Blob([whole]);
        if (this.readyState === 1) this.tell(new MessageEvent('message', { data, origin: location.origin }));
      }
    }
    this.ended(1006, '');
  }

  private frame(op: number, data: Bytes): void {
    const long = data.length > 0xffff ? 8 : data.length > 125 ? 2 : 0;
    const out = new Uint8Array(2 + long + 4 + data.length);
    const view = new DataView(out.buffer);
    out[0] = 0x80 | op;
    out[1] = 0x80 | (long === 8 ? 127 : long === 2 ? 126 : data.length);
    if (long === 8) view.setBigUint64(2, BigInt(data.length));
    else if (long === 2) view.setUint16(2, data.length);
    const mask = crypto.getRandomValues(new Uint8Array(4));
    out.set(mask, 2 + long);
    const at = 6 + long;
    for (let i = 0; i < data.length; i++) out[at + i] = data[i]! ^ mask[i & 3]!;
    this.bufferedAmount += data.length;
    this.out = this.out.then(() => this.stream!.write(out)).then(
      () => void (this.bufferedAmount -= data.length),
      () => undefined,
    );
  }

  private ended(code: number, reason: string): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.stream?.close();
    if (code === 1006) this.tell(new Event('error'));
    this.tell(new CloseEvent('close', { code, reason, wasClean: code !== 1006 }));
  }

  private tell(ev: Event): void {
    const on = this[`on${ev.type}` as 'onopen'] as ((ev: Event) => unknown) | null;
    try {
      on?.call(this, ev);
    } finally {
      this.dispatchEvent(ev);
    }
  }
}
